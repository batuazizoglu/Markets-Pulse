// A failed cloud batch still consumes its full reservation. The unique hour
// prevents duplicate starts across processes. The day slots also cap the
// 25-hour autumn day at 24 starts (USD 0.48).
const schema = `
  DO $catalog$
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('catalog_reservations'));
    CREATE TABLE IF NOT EXISTS catalog_reservations (
      id BIGSERIAL PRIMARY KEY,
      hour_utc TIMESTAMPTZ NOT NULL UNIQUE,
      local_day DATE NOT NULL,
      day_slot SMALLINT NOT NULL CHECK (day_slot BETWEEN 1 AND 24),
      reserved_usd NUMERIC NOT NULL DEFAULT 0.02 CHECK (reserved_usd = 0.02),
      usage_usd NUMERIC CHECK (usage_usd >= 0),
      pages JSONB,
      UNIQUE (local_day, day_slot)
    );
  END $catalog$`;

const reserveSql = `
  WITH clock AS (
    SELECT date_trunc('hour', statement_timestamp(), 'UTC') AS bucket,
           (statement_timestamp() AT TIME ZONE 'Asia/Famagusta')::date AS today
  ), prune AS (
    DELETE FROM catalog_reservations USING clock WHERE local_day < today - 1
  ), expire AS (
    UPDATE catalog_reservations SET pages = NULL FROM clock
    WHERE hour_utc < bucket AND local_day >= today - 1 AND pages IS NOT NULL
  )
  INSERT INTO catalog_reservations (hour_utc, local_day, day_slot)
  SELECT bucket, today, slot FROM clock CROSS JOIN generate_series(1,24) AS slots(slot)
  WHERE NOT EXISTS (
    SELECT 1 FROM catalog_reservations WHERE local_day = today AND day_slot = slot
  )
  ORDER BY slot LIMIT 1
  ON CONFLICT DO NOTHING
  RETURNING id::text`;

export function createCatalogStore(pool) {
  let ready;
  function ensureSchema() {
    return ready ??= pool.query(schema).catch(error => {
      ready = undefined;
      throw error;
    });
  }

  return {
    async reserve() {
      await ensureSchema();
      const {rows} = await pool.query(reserveSql);
      return rows[0]?.id ?? null;
    },

    async save(id, pages, usageUsd) {
      if (!id || !pages || typeof pages !== 'object' || Array.isArray(pages)) return false;
      const entries = Object.values(pages);
      if (!entries.length || entries.some(p => p?.ok === false || typeof p?.observed_at !== 'string'
          || !Number.isFinite(Date.parse(p.observed_at)))) return false;
      const usage = Number.isFinite(usageUsd) && usageUsd >= 0 ? usageUsd : null;
      await ensureSchema();
      // Both the observation and the write must belong to the reserved hour.
      const {rows} = await pool.query(`
        UPDATE catalog_reservations SET pages = $2::jsonb, usage_usd = $3
        WHERE id = $1 AND pages IS NULL
          AND hour_utc = date_trunc('hour', statement_timestamp(), 'UTC')
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_each($2::jsonb) AS p
            WHERE date_trunc('hour', (p.value->>'observed_at')::timestamptz, 'UTC') IS DISTINCT FROM hour_utc
          )
        RETURNING id`, [id, JSON.stringify(pages), usage]);
      return rows.length === 1;
    },

    async read(slug) {
      await ensureSchema();
      const {rows} = await pool.query(`
        SELECT pages -> $1::text AS page FROM catalog_reservations
        WHERE hour_utc = date_trunc('hour', statement_timestamp(), 'UTC')`, [slug]);
      return rows[0]?.page ?? null;
    }
  };
}
