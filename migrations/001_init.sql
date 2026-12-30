-- 001_init: core schema for lt-api (MariaDB 10.5+ / MySQL 5.7+).
-- Every statement is idempotent (IF NOT EXISTS) because DDL is not transactional:
-- a run interrupted halfway can simply be re-run.

CREATE TABLE IF NOT EXISTS lotteries (
  slug              VARCHAR(64)       NOT NULL COMMENT 'source URL slug (exphuay "en"), also draws.lottery_slug',
  source_id         INT UNSIGNED      NULL     COMMENT 'source lottery id',
  code              VARCHAR(64)       NULL     COMMENT 'source "fn" code',
  name_th           VARCHAR(128)      NOT NULL,
  type              VARCHAR(32)       NOT NULL COMMENT 'official|stock|vip|special|visa|laos|hanoi|other',
  flag              VARCHAR(64)       NULL,
  draw_time         CHAR(5)           NULL     COMMENT 'HH:MM Asia/Bangkok',
  source_url        VARCHAR(512)      NULL,
  is_active         TINYINT(1)        NOT NULL DEFAULT 1,
  sort_order        SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  history_synced_at DATETIME(3)       NULL     COMMENT 'set once the full history has been walked',
  created_at        DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (slug),
  KEY ix_lotteries_type_order (type, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS draws (
  id                BIGINT UNSIGNED   NOT NULL AUTO_INCREMENT,
  lottery_slug      VARCHAR(64)       NOT NULL,
  draw_date         DATE              NOT NULL COMMENT 'Asia/Bangkok calendar date',
  draw_time         CHAR(5)           NULL,
  top_number        VARCHAR(16)       NOT NULL COMMENT 'full prize number (lottosNumber)',
  bottom_number     VARCHAR(8)        NOT NULL COMMENT '2-digit bottom (lottosUnder)',
  source_id         BIGINT UNSIGNED   NULL,
  source_updated_at DATETIME(3)       NULL,
  created_at        DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3)       NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_draws_lottery_date (lottery_slug, draw_date),
  KEY ix_draws_date (draw_date),
  CONSTRAINT fk_draws_lottery FOREIGN KEY (lottery_slug) REFERENCES lotteries (slug) ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS api_keys (
  id                 INT UNSIGNED     NOT NULL AUTO_INCREMENT,
  name               VARCHAR(128)     NOT NULL,
  key_prefix         VARCHAR(16)      NOT NULL COMMENT 'first chars of the key, safe to display',
  key_hash           CHAR(64)         NOT NULL COMMENT 'sha256 hex of the full key',
  allowed_origins    TEXT             NULL     COMMENT 'newline-separated origins; NULL = any',
  rate_limit_per_min INT UNSIGNED     NULL     COMMENT 'NULL = server default',
  is_active          TINYINT(1)       NOT NULL DEFAULT 1,
  request_count      BIGINT UNSIGNED  NOT NULL DEFAULT 0,
  last_used_at       DATETIME(3)      NULL,
  revoked_at         DATETIME(3)      NULL,
  created_at         DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_api_keys_hash (key_hash),
  KEY ix_api_keys_prefix (key_prefix)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS job_status (
  job              VARCHAR(64)   NOT NULL,
  last_started_at  DATETIME(3)   NULL,
  last_finished_at DATETIME(3)   NULL,
  last_success_at  DATETIME(3)   NULL,
  last_error_at    DATETIME(3)   NULL,
  last_error       VARCHAR(1000) NULL,
  last_stats       TEXT          NULL COMMENT 'JSON of the last run stats',
  updated_at       DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (job)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
