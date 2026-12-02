-- APPNEST multi-platform catalog. Additive migration; existing Android records remain Android apps.
ALTER TABLE appnest_apps ADD COLUMN platforms_json TEXT NOT NULL DEFAULT '["android"]';
ALTER TABLE appnest_apps ADD COLUMN ios_url TEXT NOT NULL DEFAULT '';
ALTER TABLE appnest_apps ADD COLUMN ios_version TEXT NOT NULL DEFAULT '';
ALTER TABLE appnest_apps ADD COLUMN web_url TEXT NOT NULL DEFAULT '';
ALTER TABLE appnest_apps ADD COLUMN web_version TEXT NOT NULL DEFAULT '';
-- Empty apk_key/apk_sha256 are allowed by the legacy NOT NULL schema for iOS/Web-only listings.
-- Download endpoints must reject records without an Android APK.
CREATE INDEX IF NOT EXISTS idx_appnest_apps_platforms ON appnest_apps(status, platforms_json);
