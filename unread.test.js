const test = require('node:test');
const assert = require('node:assert/strict');
const { displaySession, markRead } = require('./unread');
const { attentionBadge } = require('./unread');

test('activity badge counts green sessions, excludes hidden and acknowledged sessions, and clears at zero', () => {
  const rows = [
    { state: 'Unread result' },
    { state: 'Waiting for input' },
    { state: 'Waiting for approval', acknowledged: true },
    { state: 'Draft ready', hidden: true },
    { state: 'Running' },
    { state: 'Idle' }
  ];
  assert.deepEqual(attentionBadge(rows), { value: 2, tooltip: '2 sessions need attention' });
  rows[0].state = 'Idle';
  assert.equal(attentionBadge(rows).value, 1);
  rows[1].acknowledged = true;
  assert.equal(attentionBadge(rows), undefined);
});

test('new completion stays unread across reload until opened, then next completion is unread again', () => {
  let marks = {};
  const row = { agent: 'Codex', id: 'one', state: 'Idle', completion: 'first' };
  assert.equal(displaySession(row, marks).state, 'Idle');
  row.state = 'Running';
  assert.equal(displaySession(row, marks).state, 'Running');
  row.state = 'Idle';
  row.completion = 'second';
  assert.equal(displaySession(row, marks).state, 'Unread result');
  marks = JSON.parse(JSON.stringify(marks));
  assert.equal(displaySession(row, marks).state, 'Unread result');
  markRead(row, marks);
  assert.equal(displaySession(row, marks).state, 'Idle');
  row.completion = 'third';
  assert.equal(displaySession(row, marks).state, 'Unread result');
});

test('a session initially running becomes unread after its first completion', () => {
  const marks = {};
  const row = { agent: 'Claude', id: 'two', state: 'Running' };
  displaySession(row, marks);
  assert.equal(displaySession({ ...row, state: 'Idle', completion: 'done' }, marks).state, 'Unread result');
});

test('click acknowledges a pending request and a handoff draft while keeping their status', () => {
  const marks = {};
  for (const row of [
    { agent: 'Claude', id: 'question', state: 'Waiting for input', requestId: 'request-one' },
    { agent: 'Claude', id: 'draft', state: 'Draft ready', managedId: 'handoff-one' }
  ]) {
    assert.equal(displaySession(row, marks).acknowledged, false);
    markRead(row, marks);
    assert.equal(displaySession(row, marks).acknowledged, true);
    assert.equal(displaySession(row, marks).state, row.state);
  }
  assert.equal(displaySession({ agent: 'Claude', id: 'question', state: 'Waiting for input', requestId: 'request-two' }, marks).acknowledged, false);
});

test('read state survives a workspace switch and is shared without overwriting other sessions', async t => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { restoreMarks, saveRead } = require('./unread');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-read-marks-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const first = { agent: 'Codex', id: 'one', state: 'Idle', completion: 'initial' };
  const second = { agent: 'Claude', id: 'two', state: 'Idle', completion: 'initial' };
  const windowOne = {};
  const windowTwo = {};
  await restoreMarks(directory, [first, second], windowOne);
  first.completion = 'new-result';
  await restoreMarks(directory, [first, second], windowTwo);
  assert.equal(displaySession(first, windowTwo).state, 'Unread result');
  await Promise.all([saveRead(directory, first, windowOne), saveRead(directory, second, windowTwo)]);
  const reloadedWindow = {};
  await restoreMarks(directory, [first, second], reloadedWindow);
  assert.equal(displaySession(first, reloadedWindow).state, 'Idle');
  assert.equal(displaySession(second, reloadedWindow).state, 'Idle');
  first.completion = 'next-result';
  assert.equal(displaySession(first, reloadedWindow).state, 'Unread result');
});
