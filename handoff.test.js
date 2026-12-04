const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { conversation, composePrompt, buildContext } = require('./handoff-context');
const { HandoffManager, launchArguments } = require('./handoff-runner');
const { selectHandoffTarget } = require('./handoff-context');

test('handoff defaults to the other agent and avoids the current model within the same agent', () => {
  const source = { agent: 'Claude', model: 'claude-opus-5-5' };
  const models = { Claude: ['opus', 'sonnet'], Codex: ['codex-model'] };
  const preferences = { agent: 'Claude', Claude: 'opus' };
  assert.deepEqual(selectHandoffTarget(source, preferences, models), { agent: 'Codex', model: 'codex-model' });
  assert.equal(selectHandoffTarget(source, preferences, models, 'Claude').model, 'sonnet');
  assert.equal(selectHandoffTarget({ agent: 'Codex', model: 'codex-model' }, {}, models, 'Codex').model, '');
});

test('handoff preserves the original task and bounded recent context from both agents', () => {
  const events = [
    { type: 'user', message: { content: 'Keep the original acceptance criteria' } },
    ...Array.from({ length: 20 }, (_, i) => ({ type: 'event_msg', payload: { type: 'agent_message', message: String(i) + 'x'.repeat(5000) } })),
    { type: 'response_item', payload: { type: 'function_call_output', output: 'Checks passed' } }
  ];
  const packet = conversation(events.map(event => JSON.stringify(event)).join('\n'));
  assert.ok(packet.task.includes('Keep the original acceptance criteria'));
  assert.ok(packet.task.length < 26000);
  assert.equal(packet.checks, 'Checks passed');
});

test('prompt includes only selected context and retains the source role on model change', () => {
  const prompt = composePrompt('handoff-id', 'Continue', 'Finish the review', '/repo',
    { task: 'TASK', changes: 'DIFF', checks: 'CHECKS' }, { task: true, checks: true }, 'Reviewer');
  assert.ok(prompt.startsWith('[Agent Coordinator handoff handoff-id]'));
  assert.ok(prompt.includes('Role\nReviewer'));
  assert.ok(prompt.includes('TASK'));
  assert.ok(prompt.includes('CHECKS'));
  assert.ok(!prompt.includes('DIFF'));
  assert.throws(() => composePrompt('id', 'unknown', '', '', {}, {}), /Unknown handoff role/);
});

test('context can be built from saved history without contacting the source model', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'handoff-context-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const transcript = path.join(dir, 'source.jsonl');
  await fs.writeFile(transcript, JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Continue the filter' } }) + '\n');
  const packet = await buildContext({ agent: 'Codex', id: 'source', transcriptPath: transcript }, dir);
  assert.ok(packet.task.includes('Continue the filter'));
  assert.ok(packet.changes.includes('Git context unavailable'));
});

test('CLI arguments keep prompt text separate from executable arguments', () => {
  const prompt = 'Review $(touch /tmp/should-not-exist)\n--model fake';
  const args = launchArguments('Claude', 'id', 'opus', 'Reviewer', prompt);
  assert.equal(args.at(-1), prompt);
  assert.equal(args.at(-2), '--');
  assert.ok(args.includes('plan'));
  assert.ok(launchArguments('Codex', 'id', '', 'Reviewer', prompt).includes('read-only'));
});

test('managed terminal sessions are linked, deduplicated and can be stopped', async () => {
  const values = new Map();
  let closed;
  let changed = 0;
  const vscode = {
    workspace: { getConfiguration: () => ({ get: () => process.execPath }) },
    window: {
      terminals: [],
      onDidCloseTerminal: callback => { closed = callback; return { dispose() {} }; },
      createTerminal(options) {
        const terminal = { name: options.name, show() {}, dispose() { closed(terminal); }, exitStatus: { code: 0 } };
        this.terminals.push(terminal);
        return terminal;
      }
    }
  };
  const context = { globalState: { get: (key, fallback) => values.get(key) || fallback, update: async (key, value) => values.set(key, value) } };
  const manager = new HandoffManager(vscode, context, () => changed++);
  const record = await manager.start({ agent: 'Claude', id: 'source', title: 'Source task' },
    { agent: 'Codex', mode: 'terminal', model: '', role: 'Reviewer', cwd: '/repo', instruction: 'Review', include: {} }, {});
  const native = { agent: 'Codex', id: 'native', handoffId: record.id, state: 'Running' };
  const rows = manager.rows([native], 12);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source.id, 'source');
  assert.equal(rows[0].managedId, record.id);
  assert.equal(await manager.open(record.id), true);
  manager.stop(record.id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(manager.rows([], 12)[0].state, 'Idle');
  assert.ok(changed);
  manager.dispose();
});

test('webview script compiles and titles are escaped', () => {
  const vscode = { Uri: { joinPath: () => ({}) } };
  const module = { exports: {} };
  const sandbox = { module, require: name => name === 'vscode' ? vscode : require(name) };
  vm.runInNewContext(require('node:fs').readFileSync(path.join(__dirname, 'view.js'), 'utf8'), sandbox);
  for (const standalone of [false, true]) {
    const html = module.exports.sessionHtml({ cspSource: 'webview' }, standalone);
    const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    assert.doesNotThrow(() => new Function(script));
    if (standalone) assert.ok(html.includes('class="handoff-page"'));
  }
  const items = module.exports.sessionItems([{ agent: 'Codex', id: '1', title: '<script>bad</script>', state: 'Idle', icon: '' }]);
  assert.ok(!items.includes('<script>bad'));
  assert.ok(items.includes('&lt;script&gt;'));
  assert.ok(items.includes('aria-label="Hide session"'));
  const hidden = module.exports.sessionItems([{ agent: 'Codex', id: 'hidden', title: 'Hidden task', hidden: true, state: 'Idle', icon: '' }]);
  assert.ok(hidden.includes('class="session is-hidden"'));
  assert.ok(hidden.includes('aria-label="Unhide session"'));
  assert.ok(hidden.includes('data-action="toggleHidden"'));
  const agents = module.exports.agentSummary([{ agent: 'Claude' }, { agent: 'Claude' }, { agent: 'Codex' }]);
  assert.ok(agents.includes('aria-label="Claude sessions">2</span>'));
  assert.ok(agents.includes('aria-label="Codex sessions">1</span>'));
  assert.ok(agents.includes('data-action="newSession" data-agent="Claude"'));
  assert.ok(agents.includes('data-action="newSession" data-agent="Codex"'));
  assert.ok(module.exports.agentSummary([]).includes('aria-label="Codex sessions">0</span>'));
});

test('new session controls prevent repeat clicks during opening and recover after the host responds', () => {
  const module = { exports: {} };
  vm.runInNewContext(require('node:fs').readFileSync(path.join(__dirname, 'view.js'), 'utf8'), {
    module, require: name => name === 'vscode' ? {} : require(name)
  });
  const html = module.exports.sessionHtml({ cspSource: 'webview' });
  const handlers = {};
  const elements = new Map();
  const button = { dataset: { action: 'newSession', agent: 'Claude' }, disabled: false };
  const calls = [];
  vm.runInNewContext(html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1], {
    acquireVsCodeApi: () => ({ postMessage: message => calls.push(message) }),
    document: {
      addEventListener: (type, callback) => { handlers[type] = callback; },
      querySelectorAll: () => [button],
      getElementById: id => {
        if (!elements.has(id)) elements.set(id, { addEventListener() {} });
        return elements.get(id);
      }
    },
    window: { addEventListener: (type, callback) => { handlers[type] = callback; } }
  });
  const click = () => handlers.click({ target: { closest: () => button } });
  click(); click();
  assert.equal(calls.filter(call => call.type === 'newSession').length, 1);
  assert.equal(button.disabled, true);
  handlers.message({ data: { type: 'sessions', agents: 'updated counts', items: '', message: '' } });
  assert.equal(button.disabled, true);
  handlers.message({ data: { type: 'sessionCreated', agent: 'Claude' } });
  assert.equal(button.disabled, false);
  click();
  assert.equal(calls.filter(call => call.type === 'newSession').length, 2);
});

test('native handoffs prepare a Claude prompt and a Codex context attachment without starting CLI processes', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'handoff-native-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const saved = new Map();
  const calls = [];
  let clipboard;
  const vscode = {
    Uri: { file: file => file },
    extensions: { getExtension: () => ({ activate: async () => {} }) },
    commands: { executeCommand: async (...args) => calls.push(args) },
    workspace: { workspaceFolders: [{ uri: { fsPath: dir } }], getConfiguration: () => ({ get: (key, fallback) => fallback }) },
    env: { clipboard: { writeText: async text => { clipboard = text; } } },
    window: { terminals: [], onDidCloseTerminal: () => ({ dispose() {} }), createTerminal: () => { throw new Error('A native handoff must not launch a terminal'); } }
  };
  const context = {
    globalStorageUri: { fsPath: dir },
    globalState: { get: (key, fallback) => saved.get(key) || fallback, update: async (key, value) => saved.set(key, value) }
  };
  const manager = new HandoffManager(vscode, context, () => {});
  const source = { agent: 'Codex', id: 'source', title: 'Source task' };
  const options = { mode: 'native', model: '', role: 'Reviewer', cwd: dir, instruction: 'Review', include: { task: true } };
  const claude = await manager.start(source, { ...options, agent: 'Claude' }, { task: 'Original task' });
  assert.equal(claude.model, '');
  assert.equal(calls[0][0], 'claude-vscode.sidebar.open');
  assert.equal(calls[1][0], 'claude-vscode.editor.open');
  assert.ok(calls[1][2].includes('Original task'));
  assert.ok(clipboard.includes('[Agent Coordinator handoff ' + claude.id + ']'));
  assert.equal(manager.rows([], 12)[0].state, 'Draft ready');
  calls.length = 0;
  const codex = await manager.start(source, { ...options, agent: 'Codex' }, { task: 'Original task' });
  assert.deepEqual(calls, [['chatgpt.newChat'], ['chatgpt.addFileToThread', codex.promptFile]]);
  assert.ok((await fs.readFile(codex.promptFile, 'utf8')).includes('Original task'));
  assert.ok(clipboard.startsWith('[Agent Coordinator handoff ' + codex.id + ']'));
  const native = { agent: 'Codex', id: 'new-native-id', handoffId: codex.id, state: 'Running' };
  assert.equal(manager.rows([native], 12).filter(row => row.agent === 'Codex').length, 1);
  manager.dispose();
});
