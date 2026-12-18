'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
test('every renderer IPC action is exposed by the preload whitelist', () => {
  const root = path.join(__dirname, '..');
  const app = fs.readFileSync(path.join(root, 'src/ui/app.js'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'src/preload.cjs'), 'utf8');
  const list = preload.match(/const actions = new Set\(\[([^\]]+)\]\)/);
  assert.ok(list, 'preload action whitelist found');
  const allowed = new Set([...list[1].matchAll(/'([^']+)'/g)].map(m => m[1]));
  const called = new Set([...app.matchAll(/(?:^|[^.\w])call\('([^']+)'|assistant\.call\('([^']+)'/g)].map(m => m[1] || m[2]));
  const missing = [...called].filter(action => !allowed.has(action));
  assert.deepEqual(missing, []);
});
