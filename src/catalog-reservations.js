// Failed batches and the optional targeted retry each use a day slot.
// The cap stays at 24 starts (USD 0.48), even on the 25-hour autumn day.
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
    ALTER TABLE catalog_reservations
      ADD COLUMN IF NOT EXISTS is_retry BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS superseded BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS run_id TEXT,
      ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS finished BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE UNIQUE INDEX IF NOT EXISTS catalog_daily_retry
      ON catalog_reservations (local_day) WHERE is_retry;
  END $catalog$`;

const reserveSql = `
  WITH clock AS (
    SELECT date_trunc('hour', statement_timestamp(), 'UTC') AS bucket,
           (statement_timestamp() AT TIME ZONE 'Asia/Famagusta')::date AS today
  ), prune AS (
    DELETE FROM catalog_reservations USING clock WHERE local_day < today - 1
  ), expire AS (
    UPDATE catalog_reservations SET pages = NULL FROM clock
    WHERE date_trunc('hour', hour_utc, 'UTC') < bucket AND local_day >= today - 1 AND pages IS NOT NULL
  ), original AS (
    SELECT id FROM catalog_reservations, clock
    WHERE hour_utc = bucket AND NOT is_retry AND NOT superseded AND pages IS NULL
      AND $1::text = to_char(bucket AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24')
    FOR UPDATE OF catalog_reservations
  ), booked AS (
    INSERT INTO catalog_reservations (hour_utc, local_day, day_slot, is_retry, started_at)
    -- Preserve the existing unique key: :00 is primary, :01 is the retry.
    SELECT CASE WHEN $1::text IS NULL THEN bucket ELSE bucket + INTERVAL '1 minute' END,
           today, slot, $1::text IS NOT NULL, statement_timestamp()
    FROM clock CROSS JOIN generate_series(1,24) AS slots(slot)
    WHERE ($1::text IS NULL OR EXISTS (SELECT 1 FROM original)) AND NOT EXISTS (
      SELECT 1 FROM catalog_reservations WHERE local_day = today AND day_slot = slot
    )
    ORDER BY slot LIMIT 1
    ON CONFLICT DO NOTHING
    RETURNING id, is_retry
  ), retire AS (
    UPDATE catalog_reservations SET superseded = TRUE
    WHERE id IN (SELECT id FROM original) AND EXISTS (SELECT 1 FROM booked WHERE is_retry)
  )
  SELECT id::text FROM booked`;

export function createCatalogStore(pool) {
  let ready;
  function ensureSchema() {
    return ready ??= pool.query(schema).catch(error => {
      ready = undefined;
      throw error;
    });
  }

  return {
    async reserve({retryHour} = {}) {
      await ensureSchema();
      if (retryHour !== undefined && typeof retryHour !== 'string') return null;
      const {rows} = await pool.query(reserveSql, [retryHour ?? null]);
      return rows[0]?.id ?? null;
    },

    async current() {
      await ensureSchema();
      const {rows}=await pool.query(`
        SELECT id::text, run_id AS "runId", started_at AS "startedAt", is_retry AS retry,
               finished OR pages IS NOT NULL AS finished
        FROM catalog_reservations
        WHERE NOT superseded AND date_trunc('hour',hour_utc,'UTC')=date_trunc('hour',statement_timestamp(),'UTC')`);
      return rows[0]??null;
    },

    async attach(id, runId) {
      if(!id||!(/^[A-Za-z0-9]{5,64}$/.test(runId||'')))return false;
      await ensureSchema();
      const {rows}=await pool.query(`
        UPDATE catalog_reservations SET run_id=$2
        WHERE id=$1 AND NOT superseded AND NOT finished AND pages IS NULL
          AND (run_id IS NULL OR run_id=$2) AND started_at IS NOT NULL
          AND date_trunc('hour',hour_utc,'UTC')=date_trunc('hour',statement_timestamp(),'UTC')
        RETURNING id`,[id,runId]);
      return rows.length===1;
    },

    async finish(id, runId) {
      await ensureSchema();
      await pool.query(`
        UPDATE catalog_reservations SET finished=TRUE
        WHERE id=$1 AND run_id=$2 AND NOT superseded AND pages IS NULL`,[id,runId]);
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
        WHERE id = $1 AND pages IS NULL AND NOT superseded AND NOT finished
          AND date_trunc('hour', hour_utc, 'UTC') = date_trunc('hour', statement_timestamp(), 'UTC')
          AND NOT EXISTS (
            SELECT 1 FROM jsonb_each($2::jsonb) AS p
            WHERE date_trunc('hour', (p.value->>'observed_at')::timestamptz, 'UTC')
                  IS DISTINCT FROM date_trunc('hour', hour_utc, 'UTC')
          )
        RETURNING id`, [id, JSON.stringify(pages), usage]);
      return rows.length === 1;
    },

    async read(slug) {
      await ensureSchema();
      const {rows} = await pool.query(`
        SELECT pages -> $1::text AS page FROM catalog_reservations
        WHERE date_trunc('hour', hour_utc, 'UTC') = date_trunc('hour', statement_timestamp(), 'UTC')
          AND NOT superseded`, [slug]);
      return rows[0]?.page ?? null;
    }
  };
}
