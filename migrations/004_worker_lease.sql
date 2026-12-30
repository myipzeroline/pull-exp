-- One scraper per database: only the worker holding this lease fetches from the source
-- (e.g. a laptop and a server pointed at the same database never double the traffic).
CREATE TABLE IF NOT EXISTS worker_leases (
  name        VARCHAR(64)  NOT NULL,
  holder      VARCHAR(191) NOT NULL,
  expires_at  DATETIME(3)  NOT NULL,
  state       TEXT         NULL COMMENT 'JSON: what the holder is doing (shown in the console)',
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
