// Read the text on a result card image: clean the picture up, then OCR it (Thai + English, sparse text).
import sharp from 'sharp';
import { createWorker, PSM } from 'tesseract.js';

const MIN_WIDTH = 800; // small images are enlarged first: Tesseract reads digits best at 40+ px tall

const LIGHT_MEAN = 150; // average grey above this: a pale card with dark text (dark cards with light text sit far below)
const LIGHT_WIDTH = 1300; // pale cards arrive small: Tesseract needs the digits bigger

/** Is this a pale card with dark text (rather than light text on a dark card)? */
async function isLight(buffer) {
  const { channels } = await sharp(buffer).greyscale().stats();
  return channels[0].mean > LIGHT_MEAN;
}

/**
 * Make the text black on white for Tesseract. Dark cards (bright text): stretch, threshold, negate; the card colours and a
 * faint watermark fall below the threshold. Pale cards (dark text): enlarge, normalise the contrast, threshold, no negate.
 * @param {Buffer} buffer any image sharp can read (JPEG/PNG/WebP)
 */
export async function preprocess(buffer, light = null) {
  const img = sharp(buffer);
  const { width = MIN_WIDTH } = await img.metadata();
  if (light ?? await isLight(buffer)) {
    return img.resize({ width: Math.max(width, LIGHT_WIDTH) }).greyscale().normalise().threshold(170).png().toBuffer();
  }
  return img
    .resize({ width: Math.max(width, MIN_WIDTH), withoutEnlargement: false })
    .greyscale()
    .linear(1.6, -60)
    .threshold(150)
    .negate()
    .png()
    .toBuffer();
}

// where the title sits on a result card (fractions of the image), read again on its own as one enlarged line
const TITLE_BAND = { top: 0.12, bottom: 0.27, left: 0.12, right: 0.88 };

async function titleBand(buffer, light) {
  const img = sharp(buffer);
  const { width, height } = await img.metadata();
  const region = {
    left: Math.round(width * TITLE_BAND.left), top: Math.round(height * TITLE_BAND.top),
    width: Math.round(width * (TITLE_BAND.right - TITLE_BAND.left)), height: Math.round(height * (TITLE_BAND.bottom - TITLE_BAND.top)),
  };
  const band = sharp(buffer).extract(region).resize({ width: region.width * 2 }).greyscale();
  return (light ? band.normalise().threshold(170) : band.linear(1.6, -60).threshold(150).negate()).png().toBuffer();
}

/** One OCR worker, started on first use; `read` calls are queued so a burst of posts is handled in order. */
export function createCardReader({ cachePath = 'data/tessdata' } = {}) {
  let worker = null;
  let queue = Promise.resolve();
  const ready = async () => {
    if (!worker) {
      worker = await createWorker(['tha', 'eng'], 1, { cachePath });
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: '1' });
    }
    return worker;
  };
  return {
    /** @returns {Promise<{ text: string, title: string|null, confidence: number }>} the whole card, and its title band alone */
    read(buffer) {
      const run = queue.then(async () => {
        const w = await ready();
        const light = await isLight(buffer);
        const { data } = await w.recognize(await preprocess(buffer, light));
        let title = null;
        try {
          await w.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
          title = (await w.recognize(await titleBand(buffer, light))).data.text.trim() || null;
        } finally {
          await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
        }
        return { text: data.text, title, confidence: data.confidence };
      });
      queue = run.catch(() => {});
      return run;
    },
    async close() {
      await queue;
      await worker?.terminate();
      worker = null;
    },
  };
}
