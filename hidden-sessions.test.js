const test = require('node:test');
const assert = require('node:assert/strict');
const { hiddenKey, revealActiveSessions } = require('./hidden-sessions');

test('hidden Claude and Codex sessions return when active and stay visible after completion', async () => {
  const rows = [
    { agent: 'Claude', id: 'one', state: 'Running' },
    { agent: 'Codex', id: 'two', state: 'Running' },
    { agent: 'Codex', id: 'native', managedId: 'handoff', state: 'Starting' },
    { agent: 'Claude', id: 'idle', state: 'Idle' },
    { agent: 'Codex', id: 'waiting', state: 'Waiting for input' }
  ];
  const values = new Map(rows.map(row => [hiddenKey(row), true]));
  const updates = [];
  const state = {
    get(key, fallback) { return values.has(key) ? values.get(key) : fallback; },
    async update(key, value) { updates.push(key); if (value === undefined) values.delete(key); else values.set(key, value); }
  };
  await revealActiveSessions(rows, state);
  assert.deepEqual(rows.map(row => state.get(hiddenKey(row), false)), [false, false, false, true, true]);
  assert.ok(updates.includes('hiddenSession/Codex/handoff'));
  await revealActiveSessions(rows, state);
  assert.equal(updates.length, 3);
  rows[0].state = 'Idle';
  await revealActiveSessions(rows, state);
  assert.equal(state.get(hiddenKey(rows[0]), false), false);
});
