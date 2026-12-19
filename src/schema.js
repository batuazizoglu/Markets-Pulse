import {PROVIDER_SCHEMA_SQL} from './ad-provider-schema.js';
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sources (
  id BIGSERIAL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scans (
  id BIGSERIAL PRIMARY KEY,
  source_id BIGINT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL,
  http_status INTEGER,
  response_ms INTEGER,
  page_hash TEXT,
  parsed_count INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_scans_source_time ON scans(source_id, started_at DESC);

CREATE TABLE IF NOT EXISTS products (
  id BIGSERIAL PRIMARY KEY,
  source_id BIGINT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  identity_base TEXT NOT NULL,
  current_name TEXT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  missing_count INTEGER NOT NULL DEFAULT 0,
  last_position INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_products_source_active ON products(source_id, active);
CREATE INDEX IF NOT EXISTS idx_products_identity ON products(source_id, identity_base);

-- Only populated for proven one-to-one supplier slots. Keep historical
-- versions, product identities and changes exactly as originally recorded.
CREATE TABLE IF NOT EXISTS tariff_slot_bindings (
  product_id BIGINT PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  source_id BIGINT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  identity_base TEXT NOT NULL,
  offer_id TEXT NOT NULL CHECK (offer_id ~ '^[1-9][0-9]*$'),
  proof_scan_id BIGINT NOT NULL REFERENCES scans(id),
  UNIQUE (source_id, offer_id)
);

CREATE TABLE IF NOT EXISTS product_versions (
  id BIGSERIAL PRIMARY KEY,
  product_id BIGINT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  scan_id BIGINT NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  captured_at TIMESTAMPTZ NOT NULL,
  name TEXT NOT NULL,
  card_position INTEGER,
  data_gb NUMERIC,
  bonus_data_gb NUMERIC,
  local_tr_minutes INTEGER,
  international_minutes INTEGER,
  sms INTEGER,
  validity_days INTEGER,
  red_passport_days INTEGER,
  price_try NUMERIC,
  extras_json JSONB,
  raw_text TEXT,
  product_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_versions_product_time ON product_versions(product_id, captured_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS changes (
  id BIGSERIAL PRIMARY KEY,
  source_id BIGINT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  product_id BIGINT REFERENCES products(id) ON DELETE SET NULL,
  detected_at TIMESTAMPTZ NOT NULL,
  change_type TEXT NOT NULL,
  field_name TEXT,
  old_value TEXT,
  new_value TEXT,
  severity TEXT NOT NULL,
  scan_id BIGINT NOT NULL REFERENCES scans(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_changes_time ON changes(detected_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_changes_scan_source ON changes(scan_id, source_id);
CREATE INDEX IF NOT EXISTS idx_changes_source_time ON changes(source_id, detected_at DESC);

CREATE TABLE IF NOT EXISTS snapshots (
  id BIGSERIAL PRIMARY KEY,
  source_id BIGINT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  scan_id BIGINT NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  captured_at TIMESTAMPTZ NOT NULL,
  kind TEXT NOT NULL,
  page_hash TEXT,
  html_gzip BYTEA,
  extracted_json JSONB,
  screenshot_png BYTEA,
  focused_screenshot_png BYTEA,
  screenshot_error TEXT,
  focused_screenshot_error TEXT,
  screenshot_meta JSONB
);
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS screenshot_png BYTEA;
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS focused_screenshot_png BYTEA;
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS screenshot_error TEXT;
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS focused_screenshot_error TEXT;
ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS screenshot_meta JSONB;
CREATE INDEX IF NOT EXISTS idx_snapshots_source_time ON snapshots(source_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_time ON snapshots(captured_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS competitive_position_history (
  id BIGSERIAL PRIMARY KEY,
  bucket_at TIMESTAMPTZ NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  segment TEXT NOT NULL,
  score INTEGER,
  level TEXT,
  confidence TEXT,
  match_count INTEGER NOT NULL DEFAULT 0,
  kktcell_advantage_count INTEGER NOT NULL DEFAULT 0,
  telsim_advantage_count INTEGER NOT NULL DEFAULT 0,
  parity_count INTEGER NOT NULL DEFAULT 0,
  avg_value_gap_pct NUMERIC,
  avg_match_score NUMERIC,
  rationale TEXT,
  details_json JSONB,
  UNIQUE(segment,bucket_at)
);
CREATE INDEX IF NOT EXISTS idx_comp_position_segment_time ON competitive_position_history(segment,bucket_at DESC);
CREATE INDEX IF NOT EXISTS idx_comp_position_time ON competitive_position_history(bucket_at DESC);

CREATE TABLE IF NOT EXISTS report_runs (
  id BIGSERIAL PRIMARY KEY,
  report_type TEXT NOT NULL,
  period_start TIMESTAMPTZ,
  period_end TIMESTAMPTZ,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  delivery_status TEXT NOT NULL DEFAULT 'generated',
  recipients TEXT[],
  sent_at TIMESTAMPTZ,
  file_name TEXT,
  file_size_bytes BIGINT,
  error TEXT,
  meta_json JSONB
);
CREATE INDEX IF NOT EXISTS idx_report_runs_type_time ON report_runs(report_type,generated_at DESC);
CREATE INDEX IF NOT EXISTS idx_report_runs_delivery ON report_runs(delivery_status,generated_at DESC);

-- A signed-off release can be published without scheduling mail. Separate
-- receipts let a restarted process resume only work it has never attempted.
CREATE TABLE IF NOT EXISTS release_reports (
  report_key TEXT PRIMARY KEY,
  source_eml TEXT NOT NULL,
  media_id TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by BIGINT NOT NULL,
  scheduled_at TIMESTAMPTZ,
  scheduled_by BIGINT,
  scope TEXT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS release_report_deliveries (
  report_key TEXT NOT NULL REFERENCES release_reports(report_key),
  user_id BIGINT NOT NULL,
  address_digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','sending','accepted','failed','unknown','skipped')),
  claimed_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  PRIMARY KEY(report_key,user_id),
  UNIQUE(report_key,address_digest)
);

CREATE TABLE IF NOT EXISTS gsm_change_notifications (
  batch_key TEXT PRIMARY KEY,
  scan_ids BIGINT[] NOT NULL,
  change_ids BIGINT[] NOT NULL,
  trigger_type TEXT NOT NULL DEFAULT 'scheduled',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  claimed_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  recipient_count INTEGER,
  subject TEXT,
  message_id TEXT,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_gsm_change_notifications_pending
  ON gsm_change_notifications(status,next_attempt_at,created_at);
ALTER TABLE gsm_change_notifications ADD COLUMN IF NOT EXISTS attachment_repair_applied BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS gsm_change_notification_state (
  id INTEGER PRIMARY KEY CHECK (id=1),
  reconcile_after TIMESTAMPTZ NOT NULL
);
INSERT INTO gsm_change_notification_state(id,reconcile_after) VALUES(1,NOW()) ON CONFLICT(id) DO NOTHING;
CREATE TABLE IF NOT EXISTS home_internet_scans (
  id BIGSERIAL PRIMARY KEY,
  source_slug TEXT NOT NULL,
  provider TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_url TEXT NOT NULL,
  technology TEXT,
  ownership_group TEXT,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL,
  http_status INTEGER,
  response_ms INTEGER,
  parsed_count INTEGER NOT NULL DEFAULT 0,
  payload_json JSONB,
  source_meta_json JSONB,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_home_internet_scans_source_time ON home_internet_scans(source_slug,captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_home_internet_scans_time ON home_internet_scans(captured_at DESC);

CREATE TABLE IF NOT EXISTS home_internet_changes (
  id BIGSERIAL PRIMARY KEY,
  source_slug TEXT NOT NULL,
  provider TEXT NOT NULL,
  product_key TEXT,
  product_name TEXT,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  change_type TEXT NOT NULL,
  field_name TEXT,
  old_value TEXT,
  new_value TEXT,
  severity TEXT NOT NULL DEFAULT 'medium',
  scan_id BIGINT REFERENCES home_internet_scans(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_home_internet_changes_time ON home_internet_changes(detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_home_internet_changes_source_time ON home_internet_changes(source_slug,detected_at DESC);

CREATE TABLE IF NOT EXISTS app_users (
  id BIGSERIAL PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT NOT NULL,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'standard' CHECK (role IN ('admin','standard')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
  invite_sent_at TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  failed_login_count INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  created_by BIGINT REFERENCES app_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_users_email_lower ON app_users((lower(email)));
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_users_username_lower ON app_users((lower(username)));
CREATE INDEX IF NOT EXISTS idx_app_users_active_role ON app_users(active,role);
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS bootstrap_email TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_users_bootstrap_email_lower ON app_users((lower(bootstrap_email))) WHERE bootstrap_email IS NOT NULL;

CREATE TABLE IF NOT EXISTS app_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip TEXT,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_app_sessions_user ON app_sessions(user_id,expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_sessions_expiry ON app_sessions(expires_at);

CREATE TABLE IF NOT EXISTS auth_audit (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES app_users(id) ON DELETE SET NULL,
  identity TEXT,
  event TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  meta_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auth_audit_time ON auth_audit(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auth_audit_user_time ON auth_audit(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS social_watch_observations (
  id BIGSERIAL PRIMARY KEY,
  brand TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ad','post','page')),
  source_url TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by BIGINT REFERENCES app_users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_social_watch_brand_time ON social_watch_observations(brand,created_at DESC);
CREATE TABLE IF NOT EXISTS ad_visual_evidence (
  sha256 TEXT PRIMARY KEY,
  jpeg BYTEA NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ad_report_image_assets (
  sha256 TEXT PRIMARY KEY CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  jpeg BYTEA NOT NULL CHECK(octet_length(jpeg) BETWEEN 1 AND 153600),
  width INTEGER NOT NULL CHECK(width BETWEEN 1 AND 960),
  height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 1280),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ad_lifecycle_policy (
  id INTEGER PRIMARY KEY CHECK(id=1),
  active_max_age_hours INTEGER NOT NULL DEFAULT 30 CHECK(active_max_age_hours BETWEEN 1 AND 168),
  daily_scan_hour INTEGER NOT NULL DEFAULT 6 CHECK(daily_scan_hour BETWEEN 0 AND 23),
  timezone TEXT NOT NULL DEFAULT 'Asia/Famagusta' CHECK(length(timezone) BETWEEN 3 AND 80),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO ad_lifecycle_policy(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS ad_live_status (
  page_id TEXT NOT NULL,
  ad_id TEXT NOT NULL,
  ad_status TEXT NOT NULL CHECK(ad_status IN ('active','inactive','unknown')),
  checked_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(page_id,ad_id)
);
CREATE TABLE IF NOT EXISTS ad_live_status_history (
  id BIGSERIAL PRIMARY KEY,
  page_id TEXT NOT NULL CHECK(page_id ~ '^[0-9]{5,30}$'),
  ad_id TEXT NOT NULL CHECK(ad_id ~ '^[0-9]{5,30}$'),
  ad_status TEXT NOT NULL CHECK(ad_status IN ('active','inactive','unknown')),
  checked_at TIMESTAMPTZ NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('observation','complete_scan','migration')),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(page_id,ad_id,ad_status,checked_at)
);
CREATE INDEX IF NOT EXISTS idx_ad_live_status_history_ad_time ON ad_live_status_history(page_id,ad_id,checked_at DESC);
CREATE TABLE IF NOT EXISTS ad_visual_items (
  ad_key TEXT PRIMARY KEY,
  brand TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('home','gsm','mnp','review')),
  first_seen_at TIMESTAMPTZ NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  meaning_hash TEXT NOT NULL,
  analysis_json JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS ad_visual_categories (
  category_key TEXT PRIMARY KEY CHECK(length(category_key)<=80 AND category_key ~ '^auto-[a-z0-9]+(-[a-z0-9]+)*$'),
  label TEXT NOT NULL CHECK(length(label) BETWEEN 2 AND 60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  first_ad_key TEXT NOT NULL
);
ALTER TABLE ad_visual_items DROP CONSTRAINT IF EXISTS ad_visual_items_category_check;
ALTER TABLE ad_visual_items ADD CONSTRAINT ad_visual_items_category_check CHECK(
  category IN ('home','gsm','mnp','review') OR (length(category)<=80 AND category ~ '^auto-[a-z0-9]+(-[a-z0-9]+)*$')
);
CREATE TABLE IF NOT EXISTS ad_visual_versions (
  id BIGSERIAL PRIMARY KEY,
  ad_key TEXT NOT NULL REFERENCES ad_visual_items(ad_key),
  observed_at TIMESTAMPTZ NOT NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('first_seen','changed')),
  analysis_json JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ad_visual_items_page ON ad_visual_items(observed_at DESC,ad_key);
CREATE INDEX IF NOT EXISTS idx_ad_visual_items_filter_page ON ad_visual_items(brand,category,observed_at DESC,ad_key);
CREATE INDEX IF NOT EXISTS idx_ad_visual_versions_time ON ad_visual_versions(observed_at DESC);
CREATE TABLE IF NOT EXISTS ad_visual_sync (
  id INTEGER PRIMARY KEY CHECK(id=1),
  run_id TEXT,
  checked_at TIMESTAMPTZ,
  imported_at TIMESTAMPTZ,
  status TEXT,
  coverage_json JSONB,
  schedule_json JSONB,
  last_error TEXT,
  last_attempt_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS ad_cloud_control (
  id INTEGER PRIMARY KEY CHECK(id=1),
  scheduled_day TEXT,
  manual_after TIMESTAMPTZ,
  lease_owner TEXT,
  lease_until TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  vision_day TEXT,
  vision_calls INTEGER NOT NULL DEFAULT 0
);
INSERT INTO ad_cloud_control(id) VALUES(1) ON CONFLICT DO NOTHING;
ALTER TABLE ad_cloud_control ADD COLUMN IF NOT EXISTS category_repair_after TEXT;
CREATE TABLE IF NOT EXISTS ad_cloud_jobs (
  id BIGSERIAL PRIMARY KEY,
  batch_key TEXT NOT NULL,
  brand TEXT NOT NULL,
  source_json JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  captured INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  UNIQUE(batch_key,brand)
);
CREATE INDEX IF NOT EXISTS idx_ad_cloud_jobs_queue ON ad_cloud_jobs(status,available_at);
ALTER TABLE ad_cloud_jobs ADD COLUMN IF NOT EXISTS proxy_key TEXT;
ALTER TABLE ad_cloud_jobs ADD COLUMN IF NOT EXISTS proxy_attempts INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS ad_scan_source_policy (
  page_id TEXT PRIMARY KEY,
  brand TEXT NOT NULL UNIQUE,
  scan_enabled BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO ad_scan_source_policy(page_id,brand,scan_enabled)
  VALUES('391015854865659','Xrealnet',FALSE) ON CONFLICT DO NOTHING;
CREATE OR REPLACE VIEW monitored_ad_cloud_jobs AS
  SELECT j.* FROM ad_cloud_jobs j WHERE NOT EXISTS (
    SELECT 1 FROM ad_scan_source_policy p WHERE NOT p.scan_enabled
      AND (p.page_id=j.source_json->>'page_id' OR p.brand=j.brand)
  );
CREATE TABLE IF NOT EXISTS ad_cloud_proxy_health (
  proxy_key TEXT PRIMARY KEY,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  cooldown_until TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_failure_at TIMESTAMPTZ,
  last_code TEXT
);
CREATE TABLE IF NOT EXISTS ad_cloud_candidates (
  ad_key TEXT PRIMARY KEY,
  job_id BIGINT NOT NULL REFERENCES ad_cloud_jobs(id),
  fingerprint TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  analysis_json JSONB,
  last_error TEXT,
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  observed_at TIMESTAMPTZ NOT NULL,
  analyzed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_ad_cloud_candidates_queue ON ad_cloud_candidates(status,available_at);
CREATE INDEX IF NOT EXISTS idx_ad_cloud_pending_archive ON ad_cloud_candidates(observed_at DESC,ad_key) WHERE status IN ('pending','retry','error');
-- Seed legacy source observations once. Later AI reanalysis never refreshes presence.
INSERT INTO ad_live_status(page_id,ad_id,ad_status,checked_at)
SELECT DISTINCT ON (page_id,ad_id) page_id,ad_id,
  CASE WHEN ad_status IN ('active','inactive') THEN ad_status ELSE 'unknown' END,checked_at
FROM (
  SELECT analysis_json->>'page_id' page_id,analysis_json->>'ad_id' ad_id,analysis_json->>'ad_status' ad_status,observed_at checked_at FROM ad_visual_items
  UNION ALL SELECT payload->>'page_id',payload->>'ad_id',payload->>'ad_status',observed_at FROM ad_cloud_candidates
) observations WHERE page_id ~ '^[0-9]{5,30}$' AND ad_id ~ '^[0-9]{5,30}$'
ORDER BY page_id,ad_id,checked_at DESC,ad_status DESC
ON CONFLICT(page_id,ad_id) DO NOTHING;
INSERT INTO ad_live_status_history(page_id,ad_id,ad_status,checked_at,source)
SELECT page_id,ad_id,ad_status,checked_at,'migration' FROM ad_live_status
ON CONFLICT(page_id,ad_id,ad_status,checked_at) DO NOTHING;
CREATE TABLE IF NOT EXISTS ad_cloud_capture_links (
  job_id BIGINT NOT NULL REFERENCES ad_cloud_jobs(id),
  ad_key TEXT NOT NULL,
  PRIMARY KEY(job_id,ad_key)
);
INSERT INTO ad_cloud_capture_links(job_id,ad_key) SELECT job_id,ad_key FROM ad_cloud_candidates ON CONFLICT DO NOTHING;
ALTER TABLE ad_cloud_candidates ADD COLUMN IF NOT EXISTS review_round INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ad_cloud_control ADD COLUMN IF NOT EXISTS analysis_manual_after TIMESTAMPTZ;
ALTER TABLE ad_cloud_control ADD COLUMN IF NOT EXISTS capture_after TIMESTAMPTZ;
${PROVIDER_SCHEMA_SQL}

-- Use the observation time, not the time an old dataset finished importing.
-- This also covers runs finished before this view was introduced.
CREATE OR REPLACE VIEW ad_latest_provider_check AS
SELECT j.source_json->>'page_id' AS page_id, MAX(r.created_at) AS checked_at
FROM ad_provider_runs r JOIN ad_cloud_jobs j ON j.id=r.job_id
WHERE r.state IN ('partial','complete','error','start_unknown') AND r.finished_at IS NOT NULL
GROUP BY j.source_json->>'page_id';
CREATE OR REPLACE VIEW ad_visual_lifecycle AS
SELECT a.ad_key,a.brand,a.category,a.first_seen_at,a.observed_at,a.meaning_hash,a.analysis_json,
  COALESCE(l.checked_at,a.observed_at) activity_checked_at,
  COALESCE(l.ad_status,NULLIF(a.analysis_json->>'ad_status',''),'unknown') activity_status,
  EXISTS(SELECT 1 FROM ad_cloud_candidates newer WHERE newer.ad_key=a.ad_key AND newer.observed_at>a.observed_at) superseded,
  policy.active_max_age_hours,
  COALESCE(COALESCE(l.checked_at,a.observed_at) < scan.checked_at,FALSE) AS missed_latest_check
FROM ad_visual_items a
CROSS JOIN ad_lifecycle_policy policy
LEFT JOIN ad_live_status l ON l.page_id=a.analysis_json->>'page_id' AND l.ad_id=a.analysis_json->>'ad_id'
LEFT JOIN ad_latest_provider_check scan ON scan.page_id=a.analysis_json->>'page_id';
CREATE OR REPLACE VIEW ad_source_live_counts AS
SELECT l.page_id,
  COUNT(*) FILTER(WHERE l.ad_status='active' AND (scan.checked_at IS NULL OR l.checked_at>=scan.checked_at) AND l.checked_at>=NOW()-make_interval(hours=>policy.active_max_age_hours) AND l.checked_at<=NOW()+INTERVAL '5 minutes')::int active_count,
  COUNT(*) FILTER(WHERE l.ad_status='inactive')::int inactive_count,
  MAX(l.checked_at) last_checked_at
FROM ad_live_status l
LEFT JOIN ad_latest_provider_check scan ON scan.page_id=l.page_id
CROSS JOIN ad_lifecycle_policy policy
GROUP BY l.page_id;
ALTER TABLE ad_visual_versions DROP CONSTRAINT IF EXISTS ad_visual_versions_event_type_check;
ALTER TABLE ad_visual_versions ADD CONSTRAINT ad_visual_versions_event_type_check CHECK(event_type IN ('first_seen','changed','analysis_updated','category_updated'));

`;
