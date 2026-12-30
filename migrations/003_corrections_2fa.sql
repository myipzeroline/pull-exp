-- 003_corrections_2fa: result corrections (revision history, admin lock) and 2FA recovery codes.

ALTER TABLE draws
  ADD COLUMN revision INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '1 = as first published; +1 per number change',
  ADD COLUMN corrected_at DATETIME(3) NULL COMMENT 'last time the numbers changed after first publication',
  ADD COLUMN locked TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'set by an admin: the scraper never changes the numbers',
  ADD COLUMN locked_at DATETIME(3) NULL,
  ADD COLUMN locked_by VARCHAR(200) NULL,
  ADD COLUMN locked_reason VARCHAR(500) NULL,
  ADD COLUMN source_top VARCHAR(16) NULL COMMENT 'the source value while it disagrees with a locked result',
  ADD COLUMN source_bottom VARCHAR(8) NULL;

CREATE TABLE IF NOT EXISTS draw_revisions (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  lottery_slug VARCHAR(64)     NOT NULL,
  draw_date    DATE            NOT NULL,
  old_top      VARCHAR(16)     NOT NULL,
  old_bottom   VARCHAR(8)      NOT NULL,
  new_top      VARCHAR(16)     NOT NULL,
  new_bottom   VARCHAR(8)      NOT NULL,
  origin       VARCHAR(16)     NOT NULL COMMENT 'source | manual | unlock',
  actor_label  VARCHAR(200)    NULL,
  reason       VARCHAR(500)    NULL,
  at           DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_draw_revisions_draw (lottery_slug, draw_date),
  KEY ix_draw_revisions_at (at),
  CONSTRAINT fk_draw_revisions_lottery FOREIGN KEY (lottery_slug) REFERENCES lotteries (slug) ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS console_recovery_codes (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id    INT UNSIGNED    NOT NULL,
  code_hash  CHAR(64)        NOT NULL COMMENT 'sha256 of the normalized code',
  used_at    DATETIME(3)     NULL,
  created_at DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_recovery_user (user_id),
  CONSTRAINT fk_recovery_user FOREIGN KEY (user_id) REFERENCES console_users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
