-- Result images read from a Telegram channel: one row per post, what was read and what happened to it.
CREATE TABLE IF NOT EXISTS telegram_posts (
  channel        VARCHAR(64)     NOT NULL,
  message_id     BIGINT UNSIGNED NOT NULL,
  posted_at      DATETIME(3)     NOT NULL,
  status         VARCHAR(16)     NOT NULL COMMENT 'inserted | confirmed | read | mismatch | skipped',
  reason         VARCHAR(200)    NULL,
  title          VARCHAR(200)    NULL COMMENT 'lottery name as read from the image',
  lottery_slug   VARCHAR(64)     NULL,
  draw_date      DATE            NULL,
  top_number     VARCHAR(16)     NULL,
  bottom_number  VARCHAR(8)      NULL,
  stored_top     VARCHAR(16)     NULL COMMENT 'what we already had (mismatch)',
  stored_bottom  VARCHAR(8)      NULL,
  created_at     DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (channel, message_id),
  KEY ix_telegram_posts_posted (posted_at),
  KEY ix_telegram_posts_draw (lottery_slug, draw_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
