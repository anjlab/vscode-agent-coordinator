const test = require('node:test');
const assert = require('node:assert/strict');
const { openSession, resumePendingSession } = require('./open-session');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

function client(installed = true) {
  const calls = [];
  return {
    calls,
    workspace: { workspaceFolders: [{ uri: { fsPath: '/project' } }] },
    extensions: { getExtension: id => installed && { activate: async () => calls.push(['activate', id]) } },
    commands: { executeCommand: async (...args) => calls.push(args) },
    Uri: { parse: value => value, file: value => value },
    env: { sessionId: 'original-window', uriScheme: 'vscode', openExternal: async uri => { calls.push(['uri', uri]); return true; } }
  };
}
test('Claude selects sidebar before opening the requested session', async () => {
  const vscode = client();
  await openSession(vscode, { agent: 'Claude', id: 'session-one', cwd: '/project' });
  assert.deepEqual(vscode.calls, [
    ['activate', 'Anthropic.claude-code'],
    ['claude-vscode.sidebar.open'],
    ['claude-vscode.editor.open', 'session-one', undefined, undefined, undefined, undefined, { programmatic: 'honor-preferred-location' }]
  ]);
});
test('a different project opens its folder and resumes the same session after reload', async t => {
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-open-test-'));
  t.after(() => fs.rm(storage, { recursive: true, force: true }));
  const vscode = client();
  const state = new Map();
  const context = { globalStorageUri: { fsPath: storage }, globalState: {
    update: async (key, value) => state.set(key, value),
    get: key => state.get(key)
  } };
  await openSession(vscode, { agent: 'Claude', id: 'existing', cwd: '/another-project' }, context);
  const target = vscode.calls[0][1];
  assert.ok(target.startsWith(storage));
  assert.ok(target.endsWith('.code-workspace'));
  assert.deepEqual(JSON.parse(await fs.readFile(target, 'utf8')), { folders: [{ path: '/another-project' }] });
  assert.deepEqual(vscode.calls, [['vscode.openFolder', target, { forceReuseWindow: true }]]);
  await resumePendingSession(vscode, context);
  assert.equal(vscode.calls.length, 1);
  vscode.workspace.workspaceFolders[0].uri.fsPath = '/another-project';
  vscode.env.sessionId = 'different-window';
  await resumePendingSession(vscode, context);
  assert.equal(vscode.calls.length, 1);
  vscode.env.sessionId = 'original-window';
  vscode.workspace.workspaceFile = { fsPath: target };
  await resumePendingSession(vscode, context);
  assert.deepEqual(vscode.calls.at(-1), ['claude-vscode.editor.open', 'existing', undefined, undefined, undefined, undefined, { programmatic: 'honor-preferred-location' }]);
  const count = vscode.calls.length;
  await resumePendingSession(vscode, context);
  assert.equal(vscode.calls.length, count);
});
test('Codex opens the requested thread through its URI handler', async () => {
  const vscode = client();
  await openSession(vscode, { agent: 'Codex', id: 'session-two', cwd: '/project' });
  assert.equal(vscode.calls.at(-1)[1], 'vscode://openai.chatgpt/local/session-two');
});
test('missing extension and unavailable conversation show actionable errors', async () => {
  await assert.rejects(openSession(client(false), { agent: 'Codex' }), /Install Codex/);
  const vscode = client();
  await assert.rejects(openSession(vscode, { agent: 'Codex' }), /saved conversation is unavailable/);
  assert.deepEqual(vscode.calls, []);
});
