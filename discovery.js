const fs = require('node:fs/promises');
const { homedir } = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const home = homedir();
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function claudeProbe(cwd) {
  return /(?:^|[\\/])CodexBar[\\/]ClaudeProbe(?:[\\/]|$)/i.test(cwd || '');
}

function live(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

async function claude(hours = 12) {
  const cutoff = Date.now() - hours * 3600000;
  const root = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const dir = path.join(root, 'sessions');
  let files;
  try { files = await fs.readdir(dir); }
  catch (error) { if (error.code === 'ENOENT') files = []; else throw error; }
  const found = new Map();
  for (const file of files.filter(name => name.endsWith('.json'))) {
    let entry;
    try { entry = JSON.parse(await fs.readFile(path.join(dir, file), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!uuid.test(entry.sessionId) || !live(entry.pid) || claudeProbe(entry.cwd)) continue;
    if ((found.get(entry.sessionId)?.updatedAt ?? -1) > (entry.updatedAt ?? 0)) continue;
    const state = { busy: 'Running', idle: 'Idle' }[entry.status] || 'Unknown';
    found.set(entry.sessionId, { agent: 'Claude', id: entry.sessionId, title: entry.name, cwd: entry.cwd, state, updatedAt: entry.updatedAt || 0 });
  }
  const projects = path.join(root, 'projects');
  const entries = await fs.readdir(projects, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const folders = entries.filter(entry => entry.isDirectory() && !/(?:^|-)CodexBar-ClaudeProbe(?:-|$)/i.test(entry.name)).map(entry => entry.name);
  for (const row of found.values()) {
    const preferred = row.cwd?.replace(/[^a-zA-Z0-9]/g, '-');
    const candidates = [...new Set([preferred, ...folders].filter(Boolean))];
    for (const folder of candidates) {
      try {
        const info = await rolloutState(path.join(projects, folder, row.id + '.jsonl'));
        row.transcriptPath = path.join(projects, folder, row.id + '.jsonl');
        row.title ||= info.title;
        row.handoffId = info.handoffId;
        row.model = info.model;
        row.completion = info.completion;
        row.cwd = info.projectCwd || row.cwd;
        row.updatedAt = info.updatedAt || row.updatedAt;
        Object.assign(row, pendingState(info));
        break;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  if (hours > 0) for (const folder of folders) {
    const directory = path.join(projects, folder);
    for (const file of await fs.readdir(directory)) {
      const id = file.replace(/\.jsonl$/, '');
      if (!file.endsWith('.jsonl') || !uuid.test(id) || found.has(id)) continue;
      const transcript = path.join(directory, file);
      try {
        if ((await fs.stat(transcript)).mtimeMs < cutoff) continue;
        const info = await rolloutState(transcript);
        if (info.internal || claudeProbe(info.cwd) || claudeProbe(info.projectCwd) || !info.updatedAt || info.updatedAt < cutoff) continue;
        found.set(id, { agent: 'Claude', id, title: info.title, cwd: info.projectCwd || info.cwd, model: info.model, state: 'Idle', updatedAt: info.updatedAt, completion: info.completion, transcriptPath: transcript, handoffId: info.handoffId });
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  return [...found.values()].filter(row => !claudeProbe(row.cwd));
}

function runtimeFiles(output, root) {
  const found = new Map();
  for (const line of output.split('\n')) {
    if (!line.startsWith('n')) continue;
    const file = line.slice(1);
    const lock = path.dirname(file) === path.join(root, 'thread-writer-locks') && file.endsWith('.lock');
    const rollout = file.startsWith(path.join(root, 'sessions') + '/') && file.endsWith('.jsonl') && path.basename(file).startsWith('rollout-');
    if (!lock && !rollout) continue;
    const id = lock ? path.basename(file, '.lock') : path.basename(file, '.jsonl').slice(-36);
    if (uuid.test(id)) found.set(id, rollout ? file : found.get(id));
  }
  return found;
}

function agentOutput(content) {
  const text = typeof content === 'string' ? content : Array.isArray(content)
    ? content.map(part => typeof part === 'string' ? part : part.text || '').join('\n') : '';
  // Codex emits this placeholder even when review failed before any model work.
  return Boolean(text.trim() && text.trim() !== 'Review was interrupted. Please re-run /review and wait for it to complete.');
}

function readEvents(text, session) {
  for (const line of text.split('\n')) {
    if (!line) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const p = event.payload;
    if (event.type === 'assistant' && event.message?.model && !event.message.model.startsWith('<')) session.model = event.message.model;
    if (event.type === 'assistant' && ['end_turn', 'stop_sequence'].includes(event.message?.stop_reason)) {
      session.completion = event.timestamp || event.uuid || event.message.id;
    }
    if (event.type === 'turn_context' && p?.model) session.model = p.model;
    if (event.cwd) {
      session.cwd = event.cwd;
      if (event.cwd.replace(/[^a-zA-Z0-9]/g, '-') === session.projectFolder) session.projectCwd = event.cwd;
    }
    if (event.isSidechain) session.internal = true;
    if (event.type === 'custom-title' && event.customTitle) session.title = event.customTitle;
    if (event.type === 'summary' && event.summary) session.title = event.summary;
    if (['user', 'assistant', 'event_msg', 'response_item'].includes(event.type)) {
      const timestamp = Date.parse(event.timestamp);
      if (Number.isFinite(timestamp)) session.updatedAt = Math.max(session.updatedAt || 0, timestamp);
    }
    session.requests ||= {};
    if (['user', 'assistant'].includes(event.type)) {
      const content = event.message?.content;
      if (event.type === 'user') {
        const text = typeof content === 'string' ? content : Array.isArray(content) ? content.find(item => item.type === 'text')?.text : undefined;
        const handoffId = text?.match(/^\[Agent Coordinator handoff ([a-f0-9-]+)\]/)?.[1];
        if (handoffId) session.handoffId = handoffId;
      }
      if (event.type === 'user' && typeof content === 'string') session.title ||= content.trim().slice(0, 120);
      if (event.type === 'user' && Array.isArray(content)) session.title ||= content.find(item => item.type === 'text')?.text?.trim().slice(0, 120);
      if (Array.isArray(content)) for (const item of content) {
        if (item.type === 'tool_use' && ['AskUserQuestion', 'ExitPlanMode'].includes(item.name)) {
          session.requests[item.id] = item.name === 'ExitPlanMode' ? 'Waiting for approval' : 'Waiting for input';
        }
        if (item.type === 'tool_result') delete session.requests[item.tool_use_id];
      }
    }
    if (event.type === 'session_meta' && p) {
      session.internal = typeof p.source === 'object' && p.source?.subagent != null;
      session.cwd = p.cwd;
    }
    if (event.type === 'response_item' && p) {
      if (p.type === 'message' ? p.role === 'assistant' && agentOutput(p.content)
        : p.type !== undefined) session.hasWork = true;
      if (p.type === 'function_call' && p.name === 'request_user_input') session.requests[p.call_id] = 'Waiting for input';
      if (p.type === 'function_call_output') delete session.requests[p.call_id];
    }
    if (event.type !== 'event_msg' || !p) continue;
    if (p.type === 'agent_message' && agentOutput(p.message)) session.hasWork = true;
    if (p.type === 'agent_reasoning' && p.text) session.hasWork = true;
    if (p.type === 'item_completed' && p.item) {
      const item = p.item;
      if (item.type === 'AgentMessage' ? agentOutput(item.content)
        : item.type && !['UserMessage', 'EnteredReviewMode', 'ExitedReviewMode'].includes(item.type)) session.hasWork = true;
    }
    if (p.type === 'user_message') session.title ||= p.message?.trim().slice(0, 120);
    if (p.type === 'task_started') { session.state = 'Running'; session.requests = {}; session.failedWithoutWork = false; }
    if (p.type === 'turn_aborted' || p.type === 'task_complete') { session.state = 'Idle'; session.requests = {}; }
    if (p.type === 'task_complete') {
      session.completion = event.timestamp || p.turn_id;
      session.failedWithoutWork = Boolean(p.error && !session.hasWork);
    }
  }
  return session;
}

function pendingState(info) {
  const request = Object.entries(info.requests || {}).at(-1);
  return request ? { state: request[1], requestId: request[0] } : {};
}

const cache = new Map();
async function rolloutState(file) {
  const handle = await fs.open(file);
  try {
    const stat = await handle.stat();
    const previous = cache.get(file);
    const row = previous && stat.ino === previous.ino && stat.size >= previous.offset ? previous : {
      ino: stat.ino, offset: 0, state: 'Unknown', projectFolder: path.basename(path.dirname(file))
    };
    if (stat.size > row.offset) {
      const stream = handle.createReadStream({ start: row.offset, end: stat.size - 1, autoClose: false });
      let tail = Buffer.alloc(0);
      for await (const chunk of stream) {
        const bytes = tail.length ? Buffer.concat([tail, chunk]) : chunk;
        const end = bytes.lastIndexOf(10) + 1;
        if (end) readEvents(bytes.toString('utf8', 0, end), row);
        row.offset += end;
        tail = bytes.subarray(end);
      }
    }
    cache.set(file, row);
    return row;
  } finally { await handle.close(); }
}

async function codex(hours = 12) {
  const cutoff = Date.now() - hours * 3600000;
  const root = process.env.CODEX_HOME || path.join(home, '.codex');
  let output;
  try { output = (await run('/usr/sbin/lsof', ['-nP', '-c', 'codex', '-Fn'], { maxBuffer: 16 * 1024 * 1024 })).stdout; }
  catch (error) { if (error.code === 1 && !error.stderr && !error.stdout) output = ''; else throw error; }
  const files = runtimeFiles(output, root);
  const liveIds = new Set(files.keys());
  const metadata = new Map();
  const database = path.join(root, 'state_5.sqlite');
  if (await fs.stat(database).catch(e => { if (e.code !== 'ENOENT') throw e; })) {
    const ids = [...files.keys()].map(id => "'" + id + "'").join(',');
    const recent = hours > 0 ? ' OR (archived = 0 AND updated_at >= ' + Math.floor(cutoff / 1000) + ')' : '';
    const query = 'SELECT id, title, cwd, source, model, rollout_path, updated_at, substr(first_user_message, 1, 100) AS handoff_tag FROM threads WHERE id IN (' + ids + ')' + recent;
    const result = await run('/usr/bin/sqlite3', ['-readonly', '-json', database, query]);
    for (const row of JSON.parse(result.stdout || '[]')) {
      metadata.set(row.id, row);
      if (!files.has(row.id)) files.set(row.id, row.rollout_path);
    }
  }
  const sessions = [];
  const used = new Set();
  for (const [id, openFile] of files) {
    const meta = metadata.get(id);
    if (!meta && !openFile) continue;
    if (meta?.source?.includes('"subagent"')) continue;
    const file = openFile || meta?.rollout_path;
    let info = {};
    if (file) {
      used.add(file);
      try { info = await rolloutState(file); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const active = liveIds.has(id);
    const updatedAt = info.updatedAt || (meta?.updated_at || 0) * 1000;
    if (!active && updatedAt < cutoff) continue;
    if (!info.internal && !info.failedWithoutWork) sessions.push({
      agent: 'Codex', id, title: meta?.title || info.title, cwd: info.cwd || meta?.cwd,
      model: info.model || meta?.model,
      transcriptPath: file, handoffId: meta?.handoff_tag?.match(/^\[Agent Coordinator handoff ([a-f0-9-]+)\]/)?.[1],
      state: active ? info.state || 'Unknown' : 'Idle', updatedAt, completion: info.completion, ...(active ? pendingState(info) : {})
    });
  }
  for (const file of cache.keys()) if (file.startsWith(path.join(root, 'sessions') + path.sep) && !used.has(file)) cache.delete(file);
  return sessions;
}

module.exports = { claude, codex, readEvents, runtimeFiles, pendingState, rolloutState };
if (require.main === module) {
  Promise.all([claude(), codex()]).then(groups => {
    for (const row of groups.flat()) console.log(row.agent, row.id, row.state, path.basename(row.cwd || ''));
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
