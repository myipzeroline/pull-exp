// The source's `flag` names → [ISO 3166 code of the flag-icons SVG, Thai name].
// SVGs come from flag-icons (MIT, see flags-LICENSE.txt); refresh them with `npm run flags`.
export const FLAGS = {
  thailand: ['th', 'ไทย'],
  laos: ['la', 'ลาว'],
  vietnam: ['vn', 'เวียดนาม'],
  'hong-kong': ['hk', 'ฮ่องกง'],
  japan: ['jp', 'ญี่ปุ่น'],
  china: ['cn', 'จีน'],
  taiwan: ['tw', 'ไต้หวัน'],
  'south-korea': ['kr', 'เกาหลีใต้'],
  singapore: ['sg', 'สิงคโปร์'],
  malaysia: ['my', 'มาเลเซีย'],
  india: ['in', 'อินเดีย'],
  macau: ['mo', 'มาเก๊า'],
  australia: ['au', 'ออสเตรเลีย'],
  'united-states': ['us', 'สหรัฐอเมริกา'],
  'united-kingdom': ['gb', 'สหราชอาณาจักร'],
  germany: ['de', 'เยอรมนี'],
  russia: ['ru', 'รัสเซีย'],
  egypt: ['eg', 'อียิปต์'],
  'euro-union': ['eu', 'สหภาพยุโรป'],
  roman: ['it', 'อิตาลี'], // "หุ้นโรมัน": the source names no country; Italy is the market it refers to
};

/** File name of a flag's SVG in the console assets, or null for a flag we have no drawing of. */
export const flagFile = (flag) => (FLAGS[flag] ? `flag-${FLAGS[flag][0]}.svg` : null);

/** Thai country name of a flag, or null. */
export const flagName = (flag) => FLAGS[flag]?.[1] ?? null;
