// Regression tests for the package-lock.json changes in this PR:
// an `npm audit fix` bump of the transitive `body-parser` dependency
// from 2.2.2 -> 2.3.0 (low severity DoS advisory GHSA-v422-hmwv-36x6),
// which also pulled a pinned `content-type@2.0.0` in as body-parser's
// own nested dependency.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const lockPath = path.join(__dirname, '..', 'package-lock.json');

function loadLockfile() {
  return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
}

test('package-lock.json is valid, parseable JSON', () => {
  assert.doesNotThrow(() => loadLockfile());
});

// Compare dotted versions numerically: atLeast('2.4.0', '2.3.0') === true.
function atLeast(version, minimum) {
  const a = version.split('.').map(Number);
  const b = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

// Assert the security floor, not an exact pin, so routine patch updates
// (e.g. body-parser 2.4.x) keep passing while a downgrade still fails.
test('body-parser is at least 2.3.0 to resolve GHSA-v422-hmwv-36x6', () => {
  const lock = loadLockfile();
  const bodyParser = lock.packages['node_modules/body-parser'];
  assert.ok(bodyParser, 'expected node_modules/body-parser entry in the lockfile');
  assert.ok(atLeast(bodyParser.version, '2.3.0'), `body-parser ${bodyParser.version} is below the patched 2.3.0`);
  assert.match(bodyParser.resolved, /^https:\/\/registry\.npmjs\.org\/body-parser\/-\/body-parser-/);
});

test('body-parser transitive dependencies are at or above their patched ranges', () => {
  const lock = loadLockfile();
  const floors = { 'http-errors': '2.0.1', 'iconv-lite': '0.7.2', qs: '6.15.2', 'raw-body': '3.0.2', 'type-is': '2.1.0' };
  for (const [name, floor] of Object.entries(floors)) {
    const entry = lock.packages[`node_modules/body-parser/node_modules/${name}`] || lock.packages[`node_modules/${name}`];
    assert.ok(entry, `expected ${name} in the lockfile`);
    assert.ok(atLeast(entry.version, floor), `${name} ${entry.version} is below ${floor}`);
  }
});

test('body-parser resolves a content-type 2.x (nested or hoisted)', () => {
  const lock = loadLockfile();
  const ct = lock.packages['node_modules/body-parser/node_modules/content-type'] || lock.packages['node_modules/content-type'];
  assert.ok(ct, 'expected a content-type entry reachable from body-parser');
  assert.ok(atLeast(ct.version, '2.0.0'), `content-type ${ct.version} is below 2.0.0`);
});

test('lockfile root project metadata matches package.json', () => {
  const lock = loadLockfile();
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.version, pkg.version);
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies);
});
