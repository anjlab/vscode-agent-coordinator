const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { workspaceState, visibleClaudeSessions, acknowledgeVisible } = require('./visible-session');
const { restoreMarks, displaySession, attentionBadge } = require('./unread');

function state(id = 'shown') {
  return {
    'Anthropic.claude-code': JSON.stringify({ sidebarChatSession: id }),
    'memento/webviewView.claudeVSCodeSidebarSecondary': JSON.stringify({ webviewState: JSON.stringify({ sessionID: id }) }),
    'workbench.auxiliarybar.activepanelid': 'workbench.view.extension.claude-sidebar-secondary',
    'workbench.auxiliaryBar.hidden': 'false'
  };
}

test('only the confirmed chat in a visible sidebar of a focused window is viewed', () => {
  const current = state();
  assert.deepEqual([...visibleClaudeSessions(current, true)], ['shown']);
  assert.equal(visibleClaudeSessions(current, false).size, 0);
  assert.equal(visibleClaudeSessions({ ...current, 'workbench.auxiliaryBar.hidden': 'true' }, true).size, 0);
  assert.equal(visibleClaudeSessions({ ...current, 'workbench.auxiliarybar.activepanelid': 'codex' }, true).size, 0);
  assert.equal(visibleClaudeSessions({ ...current, 'Anthropic.claude-code': JSON.stringify({ sidebarChatSession: 'other' }) }, true).size, 0);
  assert.equal(visibleClaudeSessions({}, true).size, 0);
});

test('editor chats require an active tab and a unique confirmed native binding', () => {
  const current = { 'Anthropic.claude-code': JSON.stringify({ panelTabSessions: [{ sessionId: 'editor', title: 'Review' }] }) };
  const tab = { isActive: true, label: 'Review', input: { viewType: 'mainThreadWebview-claudeVSCodePanel' } };
  assert.deepEqual([...visibleClaudeSessions(current, true, [tab])], ['editor']);
  assert.equal(visibleClaudeSessions(current, true, [{ ...tab, isActive: false }]).size, 0);
  assert.equal(visibleClaudeSessions(current, true, [{ ...tab, input: { viewType: 'other' } }]).size, 0);
  current['Anthropic.claude-code'] = JSON.stringify({ panelTabSessions: [{ sessionId: 'one', title: 'Review' }, { sessionId: 'two', title: 'Review' }] });
  assert.equal(visibleClaudeSessions(current, true, [tab]).size, 0);
});

test('a result received while viewing a chat stays gray and out of the badge after leaving or reloading', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'viewed-session-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const rows = ['shown', 'background'].map(id => ({ agent: 'Claude', id, state: 'Running', completion: 'before' }));
  const marks = {};
  await restoreMarks(directory, rows, marks);
  rows.forEach(row => { row.state = 'Idle'; row.completion = 'after'; });
  await acknowledgeVisible(directory, rows, marks, visibleClaudeSessions(state(), true));
  assert.equal(displaySession(rows[0], marks).state, 'Idle');
  assert.equal(displaySession(rows[1], marks).state, 'Unread result');
  assert.equal(attentionBadge(rows.map(row => displaySession(row, marks))).value, 1);
  const reloaded = {};
  await restoreMarks(directory, rows, reloaded);
  assert.equal(displaySession(rows[0], reloaded).state, 'Idle');
  rows[0].completion = 'next';
  await acknowledgeVisible(directory, rows, reloaded, new Set());
  assert.equal(displaySession(rows[0], reloaded).state, 'Unread result');
  rows[0].state = 'Running';
  await acknowledgeVisible(directory, rows, reloaded, new Set(['shown']));
  assert.equal(displaySession(rows[0], reloaded).state, 'Running');
});

test('reads only the current workspace database without changing it', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'native-workspace-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const database = path.join(directory, 'state.vscdb');
  execFileSync('sqlite3', [database, "CREATE TABLE ItemTable (key TEXT, value TEXT); INSERT INTO ItemTable VALUES ('Anthropic.claude-code', '{\"sidebarChatSession\":\"local\"}');"]);
  const before = await fs.readFile(database);
  const stored = await workspaceState({ fsPath: path.join(directory, 'local-dev.vscode-agent-coordinator') });
  assert.equal(JSON.parse(stored['Anthropic.claude-code']).sidebarChatSession, 'local');
  assert.deepEqual(await fs.readFile(database), before);
  assert.deepEqual(await workspaceState(undefined), {});
});
