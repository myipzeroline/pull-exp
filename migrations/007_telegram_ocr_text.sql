-- The text OCR read from a skipped post, so a skip can be understood without the image.
ALTER TABLE telegram_posts ADD COLUMN ocr_text TEXT NULL;
