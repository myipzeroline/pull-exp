-- Where each stored result came from: the main source, a Telegram reading, or an admin. Shown in the console only.
ALTER TABLE draws ADD COLUMN origin VARCHAR(16) NOT NULL DEFAULT 'source' COMMENT 'source | telegram | manual';
