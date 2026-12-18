// Writes public/gt-map.json, the ground-truth registry the live site publishes for the backend's daily
// check (apps-script/src/GtCheck.js), from shared/gt-map.js. Run `npm run gt-map` after changing GT_MAP;
// shared/gt-map.test.mjs fails until the file matches.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gtMapJson, GT_MAP_VERSION } from '../shared/gt-map.js';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/gt-map.json');
fs.writeFileSync(out, gtMapJson());
console.log(`public/gt-map.json written (version ${GT_MAP_VERSION})`);
