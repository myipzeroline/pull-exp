-- Cards posted before the result ("รอผล") get their own status: the channel posts again once the result is out.
ALTER TABLE telegram_posts
  MODIFY COLUMN status VARCHAR(16) NOT NULL COMMENT 'inserted | confirmed | read | mismatch | pending | skipped';
UPDATE telegram_posts SET status = 'pending' WHERE status = 'skipped' AND reason LIKE 'ยังไม่ออกผล%';
