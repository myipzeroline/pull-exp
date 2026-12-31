// JSON Schemas for validation, fast serialization and the OpenAPI document.

export const SLUG_PATTERN = '^[a-z0-9][a-z0-9-]{0,63}$';
export const DATE_PATTERN = '^\\d{4}-\\d{2}-\\d{2}$';

const nullableString = { type: ['string', 'null'] };

export const lotterySchema = {
  type: 'object',
  properties: {
    slug: { type: 'string', example: 'goverment' },
    name: { type: 'string', example: 'รัฐบาลไทย' },
    type: { type: 'string', example: 'official' },
    typeName: { type: 'string', example: 'หวยทางการ' },
    flag: nullableString,
    drawTime: { ...nullableString, description: 'HH:MM, Asia/Bangkok' },
    sourceUrl: nullableString,
    isActive: { type: 'boolean', description: 'true while the lottery had a result in the last 35 days (updated hourly)' },
  },
};

const drawProperties = {
  drawDate: { type: 'string', format: 'date', description: 'Draw date (Asia/Bangkok)', example: '2026-12-17' },
  drawTime: { ...nullableString, example: '16:00' },
  number: { type: 'string', description: 'Full prize number (ผลรางวัล)', example: '605203' },
  top3: { type: 'string', description: '3 ตัวบน (last 3 digits of number)', example: '203' },
  top2: { type: 'string', description: '2 ตัวบน (last 2 digits of number)', example: '03' },
  bottom2: { type: 'string', description: '2 ตัวล่าง', example: '01' },
  revision: { type: 'integer', minimum: 1, description: '1 = as first published; higher = corrected afterwards', example: 1 },
  correctedAt: { ...nullableString, format: 'date-time', description: 'When the numbers were last corrected (null if never)' },
  updatedAt: { ...nullableString, format: 'date-time' },
};

export const drawSchema = { type: 'object', properties: drawProperties };

export const resultSchema = {
  type: 'object',
  properties: {
    slug: { type: 'string' },
    name: { type: 'string' },
    type: { type: 'string' },
    typeName: { type: 'string' },
    flag: nullableString,
    ...drawProperties,
  },
};

export const errorSchema = {
  type: 'object',
  properties: {
    ok: { type: 'boolean', const: false },
    error: {
      type: 'object',
      properties: { code: { type: 'string' }, message: { type: 'string' } },
    },
  },
};

const errorResponses = {
  400: { description: 'Invalid request (INVALID_REQUEST)', ...errorSchema },
  401: { description: 'Missing or invalid API key (API_KEY_REQUIRED, INVALID_API_KEY)', ...errorSchema },
  403: { description: 'Key not allowed from this website (ORIGIN_NOT_ALLOWED)', ...errorSchema },
  429: { description: 'Rate limit exceeded (RATE_LIMITED)', ...errorSchema },
  500: { description: 'Internal error (INTERNAL_ERROR)', ...errorSchema },
};

/** `{ ok: true, data, meta }` success envelope plus the standard error responses. */
export function envelope(dataSchema, metaSchema, extra = {}) {
  return {
    200: {
      type: 'object',
      properties: {
        ok: { type: 'boolean', const: true },
        data: dataSchema,
        ...(metaSchema ? { meta: metaSchema } : {}),
      },
    },
    ...errorResponses,
    ...extra,
  };
}

export const slugParams = {
  type: 'object',
  required: ['slug'],
  properties: { slug: { type: 'string', pattern: SLUG_PATTERN } },
};

export const typeQuery = { type: 'string', pattern: '^[a-z0-9_-]{1,32}$', description: 'Filter by lottery type, e.g. stock' };
