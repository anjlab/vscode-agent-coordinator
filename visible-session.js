const path = require('node:path');
const { execFile } = require('node:child_process');
const run = require('node:util').promisify(execFile);
const { displaySession, sessionColor, saveRead } = require('./unread');

function parse(value, fallback = {}) {
  try { return JSON.parse(value); } catch { return fallback; }
}

// VS Code does not expose another extension's sidebar visibility through its API.
// Read only this window's persisted state; never infer visibility from a running process.
async function workspaceState(storageUri) {
  if (!storageUri?.fsPath) return {};
  const database = path.join(path.dirname(storageUri.fsPath), 'state.vscdb');
  const query = `SELECT key, value FROM ItemTable WHERE key IN (
    'Anthropic.claude-code', 'memento/webviewView.claudeVSCodeSidebarSecondary',
    'workbench.auxiliarybar.activepanelid', 'workbench.sidebar.activeviewletid',
    'workbench.auxiliaryBar.hidden', 'workbench.sideBar.hidden',
    'workbench.panelpart.activepanelid', 'workbench.panel.hidden'
  )`;
  try {
    const { stdout } = await run('sqlite3', ['-readonly', '-json', database, query], { timeout: 1500, maxBuffer: 1024 * 1024 });
    return Object.fromEntries(JSON.parse(stdout || '[]').map(entry => [entry.key, entry.value]));
  } catch { return {}; }
}

function visibleClaudeSessions(state, focused, tabs = []) {
  if (!focused) return new Set();
  const native = parse(state['Anthropic.claude-code']);
  const visible = new Set();
  const container = 'workbench.view.extension.claude-sidebar-secondary';
  const sidebarVisible = [
    ['workbench.auxiliarybar.activepanelid', 'workbench.auxiliaryBar.hidden'],
    ['workbench.sidebar.activeviewletid', 'workbench.sideBar.hidden'],
    ['workbench.panelpart.activepanelid', 'workbench.panel.hidden']
  ].some(([active, hidden]) => state[active] === container && state[hidden] === 'false');
  const webview = parse(parse(state['memento/webviewView.claudeVSCodeSidebarSecondary']).webviewState);
  // Both records must agree, so restoring or switching a chat cannot acknowledge
  // an unrelated remembered sidebar session.
  if (sidebarVisible && native.sidebarChatSession && native.sidebarChatSession === webview.sessionID) {
    visible.add(native.sidebarChatSession);
  }
  for (const tab of tabs) {
    if (!tab.isActive || !tab.input?.viewType?.includes('claudeVSCodePanel')) continue;
    const matches = (native.panelTabSessions || []).filter(record => !record.inferred && record.title === tab.label);
    if (matches.length === 1) visible.add(matches[0].sessionId);
  }
  return visible;
}

async function acknowledgeVisible(directory, rows, marks, visible) {
  let changed = false;
  for (const row of rows) {
    if (row.agent !== 'Claude' || !visible.has(row.id)) continue;
    if (sessionColor(displaySession(row, marks)) !== 'review') continue;
    await saveRead(directory, row, marks);
    changed = true;
  }
  return changed;
}

module.exports = { workspaceState, visibleClaudeSessions, acknowledgeVisible };
