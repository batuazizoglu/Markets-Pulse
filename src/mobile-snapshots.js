// One latest observation per official mobile catalogue. Keep only the public
// card fields so a new process can validate them with the current parser.
export function createMobileSnapshotStore(pool){
  let ready;
  function ensureSchema(){
    return ready??=pool.query(`
      CREATE TABLE IF NOT EXISTS mobile_catalog_snapshots (
        slug TEXT PRIMARY KEY,
        observed_at TIMESTAMPTZ NOT NULL,
        parsed_count INTEGER NOT NULL CHECK (parsed_count BETWEEN 1 AND 250),
        core_count INTEGER NOT NULL CHECK (core_count BETWEEN 1 AND parsed_count),
        cards JSONB NOT NULL CHECK (jsonb_array_length(cards)=parsed_count)
      )`).catch(e=>{ready=undefined;throw e});
  }
  return {
    async read(slug){
      await ensureSchema();
      const {rows}=await pool.query(`
        SELECT observed_at,parsed_count,core_count,cards FROM mobile_catalog_snapshots
        WHERE slug=$1 AND observed_at BETWEEN now()-interval '24 hours' AND now()`,[slug]);
      return rows[0]??null;
    },
    async save(slug,{observed_at,parsed_count,core_count,cards},invalidAt=null){
      await ensureSchema();
      // Guard against overlapping deployments writing an older or truncated set.
      // Allow replacement of an unreadable observation only if the timestamp
      // still matches the record the current parser rejected.
      const {rows}=await pool.query(`
        INSERT INTO mobile_catalog_snapshots AS old (slug,observed_at,parsed_count,core_count,cards)
        SELECT $1,$2::timestamptz,$3,$4,$5::jsonb
        WHERE $2::timestamptz BETWEEN now()-interval '24 hours' AND now()
        ON CONFLICT (slug) DO UPDATE SET observed_at=excluded.observed_at,
          parsed_count=excluded.parsed_count,core_count=excluded.core_count,cards=excluded.cards
        WHERE old.observed_at NOT BETWEEN now()-interval '24 hours' AND now()
          OR old.observed_at=$6::timestamptz
          OR (old.observed_at<=excluded.observed_at AND old.core_count<=2*excluded.core_count
            AND old.parsed_count<=2*excluded.parsed_count)
        RETURNING slug`,[slug,observed_at,parsed_count,core_count,JSON.stringify(cards),invalidAt]);
      return rows.length===1;
    }
  };
}
