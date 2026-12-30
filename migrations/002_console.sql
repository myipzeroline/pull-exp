-- 002_console: admin console accounts, sessions and the change log.
-- Idempotent (IF NOT EXISTS) because DDL is not transactional.

CREATE TABLE IF NOT EXISTS console_users (
  id                   INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  email                VARCHAR(200)  NOT NULL,
  name                 VARCHAR(150)  NOT NULL,
  role                 VARCHAR(16)   NOT NULL DEFAULT 'viewer' COMMENT 'admin | viewer',
  password_hash        VARCHAR(255)  NOT NULL,
  must_change_password TINYINT(1)    NOT NULL DEFAULT 1,
  totp_enabled         TINYINT(1)    NOT NULL DEFAULT 0,
  totp_secret_enc      VARCHAR(255)  NULL COMMENT 'AES-256-GCM (CONSOLE_SECRET)',
  totp_pending_enc     VARCHAR(255)  NULL COMMENT 'secret during setup, before it is confirmed',
  totp_last_step       BIGINT        NULL COMMENT 'last accepted TOTP step (no code is accepted twice)',
  failed_logins        INT UNSIGNED  NOT NULL DEFAULT 0,
  locked_until         DATETIME(3)   NULL,
  is_active            TINYINT(1)    NOT NULL DEFAULT 1,
  last_login_at        DATETIME(3)   NULL,
  created_at           DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_console_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS console_sessions (
  id           CHAR(64)      NOT NULL COMMENT 'sha256 hex of the cookie token (the token itself is never stored)',
  user_id      INT UNSIGNED  NOT NULL,
  csrf         VARCHAR(64)   NOT NULL,
  mfa_ok       TINYINT(1)    NOT NULL DEFAULT 0,
  ip           VARCHAR(64)   NULL,
  user_agent   VARCHAR(300)  NULL,
  created_at   DATETIME(3)   NOT NULL,
  last_seen_at DATETIME(3)   NOT NULL,
  expires_at   DATETIME(3)   NOT NULL,
  PRIMARY KEY (id),
  KEY ix_console_sessions_user (user_id),
  CONSTRAINT fk_console_sessions_user FOREIGN KEY (user_id) REFERENCES console_users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  at          DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  actor_id    INT UNSIGNED    NULL,
  actor_label VARCHAR(200)    NULL COMMENT 'email at the time of the action',
  action      VARCHAR(64)     NOT NULL,
  target      VARCHAR(255)    NULL,
  details     TEXT            NULL COMMENT 'JSON',
  ip          VARCHAR(64)     NULL,
  PRIMARY KEY (id),
  KEY ix_audit_log_at (at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
