const vscode = require('vscode');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { sessionColor } = require('./unread');
const nonce = randomBytes(18).toString('base64');

function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function sessionItems(rows) {
  return rows.map(row => {
    const title = row.title?.replace(/\s+/g, ' ').trim() || (row.evidence ? 'Codex session · ' + row.id.slice(0, 8) : row.id);
    const details = [row.state, path.basename(row.cwd || ''), row.model, row.hidden ? 'Hidden' : ''].filter(Boolean).join(' · ');
    const key = row.agent + '/' + row.id;
    const source = row.source ? '<button class="source" data-action="source" data-key="' + escape(key) + '">From ' + escape(row.source.title || row.source.id) + '</button>' : '';
    return `<div class="session${row.hidden ? ' is-hidden' : ''}">
      <button class="session-open" data-action="open" data-key="${escape(key)}" title="${escape([row.agent, title, row.state, row.cwd, row.id, row.evidence].filter(Boolean).join('\n'))}">
        <img src="${escape(row.icon)}" alt="${escape(row.agent)}">
        <span class="text"><span class="title">${escape(title)}</span><span class="details">${escape(details)}</span></span>
      </button>
      <button class="handoff-button" data-action="handoff" data-key="${escape(key)}" aria-label="Hand off ${escape(title)}" title="Hand off to another agent">⇄</button>
      ${row.canCopy ? '<button class="handoff-button" data-action="copyHandoff" data-key="' + escape(key) + '" aria-label="Copy handoff prompt" title="Copy handoff prompt">⧉</button>' : ''}
      ${row.canStop ? '<button class="stop-button" data-action="stop" data-key="' + escape(key) + '" aria-label="Stop agent" title="Stop agent">■</button>' : ''}
      <button class="visibility-button" data-action="toggleHidden" data-key="${escape(key)}" aria-label="${row.hidden ? 'Unhide session' : 'Hide session'}" title="${row.hidden ? 'Unhide session' : 'Hide session'}">
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>${row.hidden ? '' : '<path d="m3 3 18 18"/>'}</svg>
      </button>
      ${source}
    </div>`;
  }).join('');
}

function viewData(rows, message, webview, extensionUri) {
  const withIcons = rows.map(row => {
    const color = sessionColor(row);
    return { ...row, icon: webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'icons', row.agent.toLowerCase() + '-' + color + '.svg')).toString() };
  });
  return { type: 'sessions', items: sessionItems(withIcons), agents: agentSummary(rows), message };
}

function agentSummary(rows) {
  return ['Claude', 'Codex'].map(agent => `<div class="agent-summary">
    <button class="new-session" data-action="newSession" data-agent="${agent}" aria-label="New ${agent} session" title="Create and focus a new ${agent} session"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg></button>
    <span>${agent}</span><span class="count-badge" aria-label="${agent} sessions">${rows.filter(row => row.agent === agent).length}</span>
  </div>`).join('');
}

function sessionHtml(webview, standalone = false) {
  return String.raw`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><style nonce="${nonce}">
body { margin: 0; padding: 0; background: var(--vscode-sideBar-background); color: var(--vscode-sideBar-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
* { box-sizing: border-box; }
.summary { padding: 10px 12px; white-space: pre-line; color: var(--vscode-descriptionForeground); }
.summary:empty { display: none; }
.agents { display: flex; flex-wrap: wrap; gap: 8px 20px; padding: 10px 12px; color: var(--vscode-descriptionForeground); }
.agent-summary { display: flex; align-items: center; gap: 6px; }
.count-badge { min-width: 18px; padding: 2px 6px; border-radius: 10px; text-align: center; font-size: 11px; line-height: 14px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.new-session { display: flex; align-items: center; justify-content: center; width: 24px; height: 24px; border: 0; border-radius: 4px; background: transparent; padding: 4px; }
.new-session:hover { background: var(--vscode-toolbar-hoverBackground); }
.new-session svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; }
button, input, select, textarea { font: inherit; }
button { color: inherit; cursor: pointer; }
button:focus-visible, input:focus, select:focus, textarea:focus { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
button:disabled { opacity: .5; cursor: default; }
.session { display: flex; flex-wrap: wrap; align-items: flex-start; }
.session-open { display: flex; align-items: flex-start; flex: 1; min-width: 0; gap: 9px; padding: 8px 8px 8px 12px; border: 0; background: transparent; text-align: left; }
.session:hover { background: var(--vscode-list-hoverBackground); }
.session-open img { width: 20px; height: 20px; flex-shrink: 0; }
.text { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.title { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; line-height: 20px; }
.details, .source { color: var(--vscode-descriptionForeground); font-size: .9em; line-height: 18px; }
.handoff-button, .stop-button, .close { border: 0; background: transparent; padding: 8px; }
.visibility-button { border: 0; background: transparent; padding: 10px 8px; }
.visibility-button svg { display: block; width: 17px; height: 17px; }
.is-hidden .session-open { opacity: .55; }
.handoff-button { font-size: 19px; }
.source { display: block; width: 100%; text-align: left; border: 0; background: transparent; padding: 0 12px 8px 41px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.source:hover { color: var(--vscode-textLink-foreground); }
.drawer { padding: 14px 12px; border-top: 1px solid var(--vscode-panel-border); }
.drawer-header { display: flex; align-items: center; justify-content: space-between; font-weight: 500; }
.source-name { color: var(--vscode-descriptionForeground); margin: 0 0 16px; overflow-wrap: anywhere; }
.field { margin-bottom: 12px; }
label { display: block; margin-bottom: 5px; }
input, select, textarea { width: 100%; border: 1px solid var(--vscode-input-border, transparent); color: var(--vscode-input-foreground); background: var(--vscode-input-background); padding: 7px 8px; }
select { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); }
textarea { min-height: 120px; resize: vertical; line-height: 1.5; }
.check { display: flex; gap: 7px; align-items: center; margin: 8px 0; }
.check input { width: auto; }
.context { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; color: var(--vscode-descriptionForeground); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.primary, .secondary { width: auto; border: 0; padding: 7px 11px; }
.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
.error { color: var(--vscode-errorForeground); white-space: pre-wrap; margin: 10px 0; }
.notice { color: var(--vscode-descriptionForeground); margin: 10px 0; }
[hidden] { display: none; }
.handoff-page { background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); }
.handoff-page #summary, .handoff-page #sessions, .handoff-page #agents { display: none; }
.handoff-page .drawer { max-width: 760px; margin: 0 auto; padding: 24px; border: 0; }
</style></head><body class="${standalone ? 'handoff-page' : 'sessions-page'}">
<div class="agents" id="agents" aria-label="Agents">${standalone ? '' : agentSummary([])}</div><div class="summary" id="summary"></div><div id="sessions"></div>
<section class="drawer" id="drawer" ${standalone ? '' : 'hidden'} aria-label="Hand off session">
<div class="drawer-header">Hand off session<button class="close" id="close" aria-label="Close handoff">×</button></div>
<div class="source-name" id="source-name"></div>
<div class="field"><label for="role">Role</label><select id="role"><option value="Continue">Continue with another model</option><option>Reviewer</option><option>Coder</option><option>Deployer</option></select></div>
<div class="field"><label for="mode">Open in</label><select id="mode"><option value="native">Native extension panel</option><option value="terminal">VS Code terminal · automatic launch</option></select></div>
<div class="field"><label for="agent">Agent</label><select id="agent"><option value="Codex">Codex</option><option value="Claude">Claude Code</option></select></div>
<div class="field"><label for="instruction">Prompt</label><textarea id="instruction"></textarea></div>
<label>Include context</label>
<label class="check"><input type="checkbox" id="include-task" checked> Task and recent conversation</label>
<label class="check"><input type="checkbox" id="include-changes" checked> Git status and diff</label>
<label class="check"><input type="checkbox" id="include-checks" checked> Recent tool results</label>
<button class="secondary" id="refresh-context">Refresh context</button>
<div class="notice" id="notice"></div>
<details><summary>Context preview</summary><pre class="context" id="context"></pre></details>
<div class="error" id="error" role="alert"></div>
<div class="actions"><button class="primary" id="start" disabled>Continue task</button><button class="secondary" id="cancel">Cancel</button></div>
</section>
<script nonce="${nonce}">
const api = acquireVsCodeApi();
const standalone = ${standalone};
const get = id => document.getElementById(id);
const creatingSessions = new Set();
function updateNewSessionButtons() {
  document.querySelectorAll('button[data-action="newSession"]').forEach(button => {
    button.disabled = creatingSessions.has(button.dataset.agent);
  });
}
let sourceKey;
let draftId;
let requestId = 0;
let loading = false;
let starting = false;
let completed = false;
let context = {};
let rolePrompts = {};
let selectedModel = '';
let suggestions = {};
function included() {
  return { task: get('include-task').checked, changes: get('include-changes').checked, checks: get('include-checks').checked };
}
function preview() {
  const include = included();
  get('context').textContent = ['task', 'changes', 'checks'].filter(key => include[key]).map(key => context[key] || '').join('\n\n');
}
function status() {
  get('start').disabled = loading || starting || completed || !draftId;
  const native = get('mode').value === 'native';
  get('refresh-context').disabled = loading || starting;
  get('start').textContent = starting ? 'Opening…' : native ? 'Open in ' + (get('agent').value === 'Claude' ? 'Claude Code' : 'Codex') : get('role').value === 'Continue' ? 'Continue task' : 'Start ' + get('role').value;
}
function prepare() {
  if (!sourceKey || starting) return;
  loading = true;
  draftId = undefined;
  completed = false;
  get('error').textContent = '';
  get('notice').textContent = 'Reading saved conversation and Git changes…';
  status();
  api.postMessage({ type: 'prepareHandoff', key: sourceKey, requestId: ++requestId });
}
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  if (button.dataset.action === 'newSession') {
    const agent = button.dataset.agent;
    if (creatingSessions.has(agent)) return;
    creatingSessions.add(agent);
    updateNewSessionButtons();
    api.postMessage({ type: 'newSession', agent });
    return;
  }
  if (button.dataset.action === 'handoff') {
    if (starting) return;
    api.postMessage({ type: 'openHandoff', key: button.dataset.key });
  } else api.postMessage({ type: button.dataset.action, key: button.dataset.key });
});
window.addEventListener('message', event => {
  const data = event.data;
  if (data.type === 'sessions') { get('sessions').innerHTML = data.items; get('agents').innerHTML = data.agents; get('summary').textContent = data.message; updateNewSessionButtons(); }
  if (data.type === 'sessionCreated') { creatingSessions.delete(data.agent); updateNewSessionButtons(); }
  if (data.type === 'handoffDefaults' && standalone) {
    sourceKey = data.key;
    get('source-name').textContent = data.title + (data.sourceModel ? ' · ' + data.sourceModel : '');
    get('agent').value = data.agent;
    get('mode').value = data.mode || 'native';
    suggestions = data.suggestions || {};
    rolePrompts = data.roles;
    get('role').value = 'Continue';
    selectedModel = data.model || '';
    get('instruction').value = rolePrompts.Continue;
    prepare();
  }
  if (data.type === 'handoffContext' && data.requestId === requestId) {
    loading = false; draftId = data.draftId; context = data.context || {};
    get('error').textContent = data.error || '';
    get('notice').textContent = draftId ? (get('mode').value === 'native' ? 'The prepared handoff will open in the native agent panel.' : 'The agent starts immediately in its terminal.') : '';
    preview(); status();
  }
  if (data.type === 'handoffStarted') {
    starting = false;
    if (data.error) get('error').textContent = data.error;
    else if (data.mode === 'native') {
      completed = true;
      get('notice').textContent = data.agent === 'Claude'
        ? 'Claude Code opened with the prepared prompt. Send it there to begin.'
        : 'A new Codex chat opened with the handoff document attached. The instruction is copied. Paste it into the chat and send.';
    } else if (standalone) api.postMessage({ type: 'closeHandoff' });
    else get('drawer').hidden = true;
    status();
  }
});
get('role').addEventListener('change', () => { get('instruction').value = rolePrompts[get('role').value] || ''; status(); });
get('agent').addEventListener('change', () => { selectedModel = suggestions[get('agent').value] || ''; status(); });
get('mode').addEventListener('change', status);
['task', 'changes', 'checks'].forEach(key => get('include-' + key).addEventListener('change', preview));
get('refresh-context').addEventListener('click', prepare);
function close() { if (!starting) { if (standalone) api.postMessage({ type: 'closeHandoff' }); else get('drawer').hidden = true; sourceKey = undefined; requestId++; } }
get('close').addEventListener('click', close);
get('cancel').addEventListener('click', close);
get('start').addEventListener('click', () => {
  if (loading || starting || !draftId) return;
  starting = true; status(); get('error').textContent = '';
  api.postMessage({ type: 'startHandoff', draftId, role: get('role').value, mode: get('mode').value, agent: get('agent').value, model: selectedModel, instruction: get('instruction').value, include: included() });
});
api.postMessage({ type: 'ready' });
</script></body></html>`;
}

module.exports = { sessionHtml, viewData, sessionItems, agentSummary };
