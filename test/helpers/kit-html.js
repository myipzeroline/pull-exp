/** Wrap a raw `data:` literal (JS source text) in the script shape SvelteKit emits. */
export function kitHtmlFromSource(dataSource) {
  return `<!doctype html><html><body><div><script>
  {
    const element = document.currentScript.parentElement;
    Promise.all([import("./start.js"), import("./app.js")]).then(([kit, app]) => {
      kit.start(app, element, { node_ids: [0, 1], data: ${dataSource}, form: null, error: null });
    });
  }
</script></div></body></html>`;
}

/** Build a page whose kit.start data is [layoutData, pageData] (JSON is a valid JS literal). */
export function makeKitHtml(layoutData, pageData) {
  const node = (data) => ({ type: 'data', data, uses: {} });
  return kitHtmlFromSource(JSON.stringify([node(layoutData), node(pageData)]));
}

/** A complete source draw object (all fields the real site sends). */
export function rawDraw(overrides = {}) {
  return {
    id: 149855,
    lottosType: 'stock',
    lottosFlag: 'united-states',
    lottosName: 'dji',
    lottosTH: 'ดาวโจนส์',
    lottosDate: '2026-12-28T17:00:00.000Z',
    lottosTime: '03:30',
    lottosNumber: '594',
    lottosUnder: '98',
    logTime: '2026-12-29T21:40:30.032Z',
    createdAt: '2026-12-29T21:40:30.032Z',
    updatedAt: '2026-12-29T21:40:30.032Z',
    ...overrides,
  };
}

/** A complete source lottery-list entry. */
export function rawLottery(overrides = {}) {
  return {
    id: 71,
    type: 'stock',
    fn: 'dji',
    en: 'dji',
    th: 'ดาวโจนส์',
    flag: 'united-states',
    link: 'https://www.google.com/finance/quote/.DJI:INDEXDJX',
    time: '04:00',
    status: true,
    isVisible: true,
    ...overrides,
  };
}
