// Run with node test/cache_test.mjs. Simulate a shared GitHub Pages origin.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const handlers = {}, removed = [], writes = [];
const base = 'https://example.org/dawg-studio/';
const self = {
  location: new URL('sw.js', base),
  addEventListener(type, fn) { handlers[type] = fn; },
  clients: { claim() {} }
};
const caches = {
  keys: async () => ['other-app', 'dawg-studio-0.2.0'],
  delete: async key => removed.push(key),
  open: async () => ({ put: key => writes.push(key) }),
  match: async () => undefined
};
let result;
const fetch = async request => ({ ok: request.ok, clone: () => ({}) });
vm.runInNewContext(readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), { self, location: self.location, caches, URL, fetch });
handlers.activate({ waitUntil(p) { result = p; } });
await result;
assert.deepEqual(removed, ['dawg-studio-0.2.0']);
for (const [path, ok] of [['other.html', true], ['index.html', false], ['?demo', true]]) {
  const request = { url: base + path, method: 'GET', mode: 'navigate', ok };
  handlers.fetch({ request, respondWith(p) { result = p; } });
  await result;
}
assert.equal(writes.filter(key => key === './index.html').length, 1);
console.log('Cache isolation and offline shell protection passed');
