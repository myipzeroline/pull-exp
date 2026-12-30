/** Thai display names for lottery types (as grouped on the source site). */
export const TYPE_LABELS = Object.freeze({
  official: 'หวยทางการ',
  stock: 'หวยหุ้นปกติ',
  vip: 'หวยหุ้นวีไอพี',
  special: 'หวยหุ้นพิเศษ',
  visa: 'หวยหุ้นวีซ่า',
  laos: 'หวยลาว',
  hanoi: 'หวยฮานอย',
  other: 'หวยอื่นๆ',
});

export const typeName = (type) => TYPE_LABELS[type] ?? type;

const iso = (value) => (value instanceof Date ? value.toISOString() : value ?? null);

export function lotteryToJson(l) {
  return {
    slug: l.slug,
    name: l.nameTh,
    type: l.type,
    typeName: typeName(l.type),
    flag: l.flag ?? null,
    drawTime: l.drawTime ?? null,
    sourceUrl: l.sourceUrl ?? null,
    isActive: Boolean(l.isActive),
  };
}

/** One draw. `top3`/`top2` are the last digits of the prize number (3 ตัวบน / 2 ตัวบน); `bottom2` is 2 ตัวล่าง. */
export function drawToJson(d) {
  return {
    drawDate: d.drawDate,
    drawTime: d.drawTime ?? null,
    number: d.topNumber,
    top3: d.topNumber.slice(-3),
    top2: d.topNumber.slice(-2),
    bottom2: d.bottomNumber,
    // 1 = as first published; >1 = the numbers were corrected afterwards (correctedAt = when)
    revision: Number(d.revision ?? 1),
    correctedAt: iso(d.correctedAt ?? null),
    updatedAt: iso(d.updatedAt),
  };
}

/** A draw together with its lottery's identity (used by list endpoints). */
export function resultToJson(r) {
  return {
    slug: r.slug,
    name: r.nameTh,
    type: r.type,
    typeName: typeName(r.type),
    flag: r.flag ?? null,
    ...drawToJson(r),
  };
}
