const test = require('node:test');
const assert = require('node:assert/strict');
const { runtimeFiles, readEvents } = require('./discovery');
const { pendingState, rolloutState } = require('./discovery');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const id = '11111111-2222-3333-4444-555555555555';
test('merge open writer and rollout descriptors by ID', () => {
  const file = '/home/sessions/2026/rollout-time-' + id + '.jsonl';
  const lines = ['n' + file, 'n/home/thread-writer-locks/' + id + '.lock', 'n/elsewhere/' + id + '.lock'];
  assert.deepEqual([...runtimeFiles(lines.join('\n'), '/home')], [[id, file]]);
});
test('Codex excludes lock-only entries but retains sessions backed by metadata or a transcript', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-lock-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ids = ['11111111-2222-3333-4444-555555555551', '11111111-2222-3333-4444-555555555552', '11111111-2222-3333-4444-555555555553'];
  const transcript = path.join(dir, 'sessions', 'rollout-time-' + ids[2] + '.jsonl');
  await fs.mkdir(path.dirname(transcript));
  await fs.writeFile(transcript, JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(), payload: { type: 'task_started' } }) + '\n');
  const child = require('node:child_process');
  const execute = require('node:util').promisify(child.execFile);
  await execute('/usr/bin/sqlite3', [path.join(dir, 'state_5.sqlite'), `
    CREATE TABLE threads (id TEXT, title TEXT, cwd TEXT, source TEXT, model TEXT, rollout_path TEXT, updated_at INTEGER, first_user_message TEXT, archived INTEGER);
    INSERT INTO threads VALUES ('${ids[1]}', 'Saved chat', '/project', 'vscode', 'model', NULL, 0, '', 0);
  `]);
  const output = [...ids.map(id => 'n' + path.join(dir, 'thread-writer-locks', id + '.lock')), 'n' + transcript].join('\n');
  const module = { exports: {} };
  require('node:vm').runInNewContext(require('node:fs').readFileSync(path.join(__dirname, 'discovery.js'), 'utf8'), {
    module, Buffer, console, process: { env: { CODEX_HOME: dir } },
    require: name => name === 'node:child_process' ? {
      execFile: (file, args, ...rest) => {
        const callback = rest.pop();
        if (file === '/usr/sbin/lsof') return callback(null, { stdout: output, stderr: '' });
        return child.execFile(file, args, rest[0] || {}, (error, stdout, stderr) => callback(error, { stdout, stderr }));
      }
    } : require(name)
  });
  const rows = await module.exports.codex(0);
  assert.equal(rows.length, 2);
  assert.equal(rows.some(row => row.id === ids[0]), false);
  assert.equal(rows.find(row => row.id === ids[1]).title, 'Saved chat');
  assert.equal(rows.find(row => row.id === ids[2]).state, 'Running');
  await fs.appendFile(transcript, JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', error: { message: 'Model unavailable' } } }) + '\n');
  assert.equal((await module.exports.codex(0)).some(row => row.id === ids[2]), false);
  await fs.appendFile(transcript, JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }) + '\n');
  assert.equal((await module.exports.codex(0)).find(row => row.id === ids[2]).state, 'Running');
});
test('failed startup ignores synthetic review output but preserves sessions with actual work', () => {
  const event = payload => JSON.stringify({ type: 'event_msg', payload });
  const failedReview = readEvents([
    event({ type: 'task_started' }),
    event({ type: 'item_completed', item: { type: 'EnteredReviewMode' } }),
    event({ type: 'item_completed', item: { type: 'UserMessage', content: [] } }),
    event({ type: 'item_completed', item: { type: 'ExitedReviewMode' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Review was interrupted. Please re-run /review and wait for it to complete.' }] } }),
    event({ type: 'task_complete', error: { message: 'Model unavailable' } })
  ].join('\n'), {});
  assert.equal(failedReview.failedWithoutWork, true);
  for (const work of [
    event({ type: 'item_completed', item: { type: 'CommandExecution' } }),
    event({ type: 'item_completed', item: { type: 'Reasoning' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'exec_command' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'I found an issue.' }] } })
  ]) {
    const row = readEvents([event({ type: 'task_started' }), work, event({ type: 'task_complete', error: { message: 'Later failure' } })].join('\n'), {});
    assert.equal(row.failedWithoutWork, false);
    readEvents([event({ type: 'task_started' }), event({ type: 'task_complete', error: { message: 'Retry failure' } })].join('\n'), row);
    assert.equal(row.failedWithoutWork, false);
  }
  assert.equal(readEvents(event({ type: 'task_complete' }), {}).failedWithoutWork, false);
});
test('a later turn can start after completion and then be aborted', () => {
  const row = {};
  for (const [type, status] of [['task_started','Running'], ['task_complete','Idle'], ['task_started','Running'], ['turn_aborted','Idle']]) {
    readEvents(JSON.stringify({ type: 'event_msg', payload: { type } }), row);
    assert.equal(row.state, status);
  }
});
test('identify internal subagents from session metadata', () => {
  assert.equal(readEvents(JSON.stringify({type:'session_meta', payload:{source:{subagent:'review'}}}), {}).internal, true);
});

test('Claude question and plan requests clear only when their matching result arrives', () => {
  const row = {};
  const event = content => JSON.stringify({ type: 'assistant', message: { content } });
  readEvents(event([{ type: 'tool_use', id: 'question', name: 'AskUserQuestion' }]), row);
  assert.deepEqual(pendingState(row), { state: 'Waiting for input', requestId: 'question' });
  readEvents(event([{ type: 'tool_result', tool_use_id: 'other' }]), row);
  assert.equal(pendingState(row).requestId, 'question');
  readEvents(event([{ type: 'tool_result', tool_use_id: 'question' }]), row);
  assert.deepEqual(pendingState(row), {});
  readEvents(event([{ type: 'tool_use', id: 'plan', name: 'ExitPlanMode' }]), row);
  assert.equal(pendingState(row).state, 'Waiting for approval');
});

test('Codex structured input clears on tool result and ordinary completion stays idle', () => {
  const row = {};
  const event = payload => JSON.stringify({ type: 'response_item', payload });
  readEvents(event({ type: 'function_call', name: 'request_user_input', call_id: 'input' }), row);
  assert.equal(pendingState(row).state, 'Waiting for input');
  readEvents(event({ type: 'function_call_output', call_id: 'input' }), row);
  assert.deepEqual(pendingState(row), {});
  readEvents(JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }), row);
  assert.equal(row.state, 'Idle');
});

test('incremental reading preserves incomplete UTF-8 lines and handles file truncation', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-coordinator-test-'));
  const file = path.join(dir, 'session.jsonl');
  try {
    const bytes = Buffer.from(JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Привет' } }) + '\n');
    const split = bytes.indexOf(Buffer.from('Привет')) + 1;
    await fs.writeFile(file, bytes.subarray(0, split));
    assert.equal((await rolloutState(file)).title, undefined);
    await fs.appendFile(file, bytes.subarray(split));
    assert.equal((await rolloutState(file)).title, 'Привет');
    assert.equal((await rolloutState(file)).title, 'Привет');
    await fs.writeFile(file, JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }) + '\n');
    assert.equal((await rolloutState(file)).state, 'Running');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Claude history works without a live registry and excludes old and internal sessions', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-history-test-'));
  const project = path.join(dir, 'projects', '-project');
  const execute = require('node:util').promisify(require('node:child_process').execFile);
  try {
    await fs.mkdir(project, { recursive: true });
    await fs.writeFile(path.join(dir, 'projects', '.DS_Store'), '');
    const ids = ['11111111-2222-3333-4444-555555555551', '11111111-2222-3333-4444-555555555552', '11111111-2222-3333-4444-555555555553'];
    for (let index = 0; index < ids.length; index++) {
      await fs.writeFile(path.join(project, ids[index] + '.jsonl'), JSON.stringify({
        type: 'user', cwd: '/project', isSidechain: index === 2,
        timestamp: new Date(Date.now() - (index === 1 ? 13 : 1) * 3600000).toISOString(),
        message: { content: 'History title' }
      }) + '\n');
    }
    const script = "require('./discovery').claude(Number(process.argv[1])).then(rows => process.stdout.write(JSON.stringify(rows)))";
    const options = { cwd: __dirname, env: { ...process.env, CLAUDE_CONFIG_DIR: dir } };
    const recent = JSON.parse((await execute(process.execPath, ['-e', script, '12'], options)).stdout);
    assert.deepEqual(recent.map(row => row.id), [ids[0]]);
    assert.equal(recent[0].state, 'Idle');
    assert.equal(recent[0].cwd, '/project');
    const extended = JSON.parse((await execute(process.execPath, ['-e', script, '24'], options)).stdout);
    assert.equal(extended.length, 2);
    const disabled = JSON.parse((await execute(process.execPath, ['-e', script, '0'], options)).stdout);
    assert.deepEqual(disabled, []);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Claude excludes CodexBar probes from live discovery and history without hiding projects named ClaudeProbe', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-probe-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const ids = ['11111111-2222-3333-4444-555555555551', '11111111-2222-3333-4444-555555555552', '11111111-2222-3333-4444-555555555553'];
  const probeCwd = '/Users/test/Library/Application Support/CodexBar/ClaudeProbe';
  await fs.mkdir(path.join(dir, 'sessions'), { recursive: true });
  await fs.writeFile(path.join(dir, 'sessions', ids[0] + '.json'), JSON.stringify({
    sessionId: ids[0], pid: process.pid, cwd: probeCwd, name: 'ClaudeProbe', status: 'busy'
  }));
  for (const [index, cwd] of [probeCwd, probeCwd + '/nested', '/Users/test/Work/ClaudeProbe'].entries()) {
    const project = path.join(dir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    await fs.mkdir(project, { recursive: true });
    await fs.writeFile(path.join(project, ids[index] + '.jsonl'), JSON.stringify({
      type: 'user', cwd, timestamp: new Date().toISOString(), message: { content: index === 2 ? 'My project' : '/usage' }
    }) + '\n');
  }
  const execute = require('node:util').promisify(require('node:child_process').execFile);
  const script = "require('./discovery').claude(Number(process.argv[1])).then(rows => process.stdout.write(JSON.stringify(rows)))";
  const options = { cwd: __dirname, env: { ...process.env, CLAUDE_CONFIG_DIR: dir } };
  const liveOnly = JSON.parse((await execute(process.execPath, ['-e', script, '0'], options)).stdout);
  assert.deepEqual(liveOnly, []);
  const history = JSON.parse((await execute(process.execPath, ['-e', script, '48'], options)).stdout);
  assert.deepEqual(history.map(row => row.id), [ids[2]]);
});

test('Claude resolves history from its storage project even after the working directory changes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-project-test-'));
  const file = path.join(dir, '-project', id + '.jsonl');
  try {
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(file, [
      { type: 'user', cwd: '/project', message: { content: 'Start here' } },
      { type: 'assistant', cwd: '/project/backend', message: { content: [] } }
    ].map(event => JSON.stringify(event)).join('\n') + '\n');
    const info = await rolloutState(file);
    assert.equal(info.cwd, '/project/backend');
    assert.equal(info.projectCwd, '/project');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Claude completion is tied to the saved final reply and survives process metadata changes', () => {
  const row = {};
  readEvents(JSON.stringify({
    type: 'assistant', timestamp: '2026-12-03T10:00:00Z',
    message: { id: 'message-one', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] }
  }), row);
  assert.equal(row.completion, '2026-12-03T10:00:00Z');
  readEvents(JSON.stringify({ type: 'system', timestamp: '2026-12-03T11:00:00Z', status: 'idle' }), row);
  assert.equal(row.completion, '2026-12-03T10:00:00Z');
  readEvents(JSON.stringify({
    type: 'assistant', timestamp: '2026-12-03T12:00:00Z',
    message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'New result' }] }
  }), row);
  assert.equal(row.completion, '2026-12-03T12:00:00Z');
});
