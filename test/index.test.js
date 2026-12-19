import test from 'node:test';
import assert from 'node:assert/strict';

test('backend entrypoint initialises the Forge resolver and action handlers', async () => {
  const mod = await import('../src/index.js');

  assert.equal(typeof mod.handler, 'function');
  assert.equal(typeof mod.releaseStatus, 'function');
  assert.equal(typeof mod.releaseRisks, 'function');
  assert.equal(typeof mod.releaseSummary, 'function');
});
