// Copies the flags the console uses (src/console/public/flags.js) from flag-icons (MIT) into the console assets.
//   npm run flags
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { FLAGS } from '../src/console/public/flags.js';

const require = createRequire(import.meta.url);
const pkgDir = path.dirname(require.resolve('flag-icons/package.json'));
const { version } = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
const out = new URL('../src/console/public/', import.meta.url);

for (const [iso] of Object.values(FLAGS)) copyFileSync(path.join(pkgDir, 'flags', '4x3', `${iso}.svg`), new URL(`flag-${iso}.svg`, out));
writeFileSync(new URL('flags-LICENSE.txt', out),
  `flag-*.svg are copied unmodified from flag-icons ${version} (https://github.com/lipis/flag-icons):\n\n${readFileSync(path.join(pkgDir, 'LICENSE'), 'utf8')}`);
console.log(`copied ${Object.keys(FLAGS).length} flags from flag-icons ${version}`);
