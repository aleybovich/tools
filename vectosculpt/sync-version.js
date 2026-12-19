#!/usr/bin/env node
// Keeps the generated/derived release files in step with their sources. Run after
// editing version.js or CHANGELIST.md (`make sync`, or `node sync-version.js`):
//
//   CHANGELIST.md  ->  changelog.js   (window.CHANGELOG_MARKDOWN; loads from file:// too)
//   version.js     ->  index.html     (?v=<version> cache tokens on the local assets)
//
// `node sync-version.js --check` changes nothing and exits 1 if anything is stale.
// The e2e suite (tests/static.spec.js) fails when these drift, so CI catches a missed run.
const fs = require('fs');
const path = require('path');

const at = (f) => path.join(__dirname, f);
const check = process.argv.includes('--check');
let stale = false;

function write(file, next) {
  const cur = fs.existsSync(at(file)) ? fs.readFileSync(at(file), 'utf8') : null;
  if (cur === next) return;
  stale = true;
  if (check) console.error(`${file} is out of date - run: node sync-version.js`);
  else { fs.writeFileSync(at(file), next); console.log(`updated ${file}`); }
}

const m = /VS_VERSION\s*=\s*'v([\d.]+)'/.exec(fs.readFileSync(at('version.js'), 'utf8'));
if (!m) { console.error('could not read the version from version.js'); process.exit(1); }
const version = m[1];

const md = fs.readFileSync(at('CHANGELIST.md'), 'utf8');
write('changelog.js',
  '// GENERATED from CHANGELIST.md by sync-version.js - do not edit by hand.\n' +
  '// Rendered into the Changelog dialog with the "marked" library.\n' +
  'window.CHANGELOG_MARKDOWN = ' + JSON.stringify(md) + ';\n');

const html = fs.readFileSync(at('index.html'), 'utf8');
write('index.html', html.replace(
  /((?:src|href)=")(vs\.css|version\.js|help\.js|changelog\.js|vs\.js)(?:\?v=[^"]*)?(")/g,
  (_, a, file, z) => `${a}${file}?v=${version}${z}`));

const missingEntry = !md.includes(`## v${version}`);
if (missingEntry) console.error(`CHANGELIST.md has no "## v${version}" entry`);
process.exit(missingEntry || (check && stale) ? 1 : 0);
