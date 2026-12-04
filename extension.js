const vscode = require('vscode');
const { sessionHtml, viewData } = require('./view');
const { roles, buildContext, selectHandoffTarget } = require('./handoff-context');
const { HandoffManager } = require('./handoff-runner');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const providers = require('./discovery');
const { openSession, resumePendingSession, newSession } = require('./open-session');
const { displaySession, restoreMarks, saveRead, attentionBadge } = require('./unread');
const { workspaceState, visibleClaudeSessions, acknowledgeVisible } = require('./visible-session');
const { hiddenKey, revealActiveSessions } = require('./hidden-sessions');

function activate(context) {
  let view;
  let message = '';
  let lastData;
  const drafts = new Map();
  const creatingSessions = new Set();
  const handoffPanels = new Map();
  let rows = [];
  let stopped = false;
  const legacyMarks = context.globalState.get('readCompletions', {});
  const marks = {};
  const readDirectory = path.join(context.globalStorageUri.fsPath, 'read-marks');
  const order = ['Waiting for approval', 'Waiting for input', 'Unread result', 'Draft ready', 'Launch failed', 'Running', 'Starting', 'Idle', 'Unknown'];
  const handoffs = new HandoffManager(vscode, context, render);
  const panel = vscode.window.registerWebviewViewProvider('agentCoordinator.sessions', {
    resolveWebviewView(resolved) {
      view = resolved;
      lastData = undefined;
      view.webview.options = {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'icons')]
      };
      const messages = view.webview.onDidReceiveMessage(data => handleMessage(resolved, data));
      resolved.webview.html = sessionHtml(resolved.webview);
      resolved.onDidDispose(() => { messages.dispose(); view = undefined; });
      render();
    }
  }, { webviewOptions: { retainContextWhenHidden: true } });
  async function handleMessage(resolved, data) {
    if (!data || typeof data.type !== 'string') return;
    const binding = handoffPanels.get(resolved);
    const row = binding ? binding.source : rows.find(row => row.agent + '/' + row.id === data.key);
    if (data.type === 'ready') {
      if (binding) await sendHandoffDefaults(resolved, binding.source);
      else { lastData = undefined; render(); }
      return;
    }
    try {
      if (data.type === 'newSession' && !binding && ['Claude', 'Codex'].includes(data.agent)) {
        if (creatingSessions.has(data.agent)) return;
        creatingSessions.add(data.agent);
        try {
          await newSession(vscode, data.agent);
          void refresh();
        } finally {
          creatingSessions.delete(data.agent);
          await resolved.webview.postMessage({ type: 'sessionCreated', agent: data.agent });
        }
        return;
      }
      if (data.type === 'open' && row) await vscode.commands.executeCommand('agentCoordinator.openSession', row);
      if (data.type === 'source' && row?.source) await openSession(vscode, row.source, context);
      if (data.type === 'stop' && row?.managedId) handoffs.stop(row.managedId);
      if (data.type === 'copyHandoff' && row?.managedId) await handoffs.copyPrompt(row.managedId);
      if (data.type === 'toggleHidden' && row && !binding) {
        await context.globalState.update(hiddenKey(row), !row.hidden);
        render();
      }
      if (data.type === 'openHandoff' && row && !binding) openHandoff(row);
      if (data.type === 'closeHandoff' && binding) resolved.dispose();
      if (data.type === 'prepareHandoff' && row && binding) {
        const cwd = data.cwd || row.cwd;
        if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error('Choose an absolute working folder path.');
        const draftId = randomUUID();
        const packet = await buildContext(row, cwd);
        drafts.set(draftId, { source: row, cwd, context: packet, owner: resolved.webview });
        if (drafts.size > 20) drafts.delete(drafts.keys().next().value);
        await resolved.webview.postMessage({ type: 'handoffContext', requestId: data.requestId, draftId, context: packet });
      }
      if (data.type === 'startHandoff') {
        const draft = drafts.get(data.draftId);
        if (!draft || draft.started || draft.owner !== resolved.webview) throw new Error('Refresh the context before starting this handoff.');
        if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before launching agents.');
        draft.started = true;
        try {
          await handoffs.start(draft.source, { ...data, cwd: draft.cwd }, draft.context);
          const preferences = context.globalState.get('handoffPreferences', {});
          await context.globalState.update('handoffPreferences', { ...preferences, agent: data.agent, mode: data.mode, [data.agent]: data.model });
          drafts.delete(data.draftId);
        } catch (error) { draft.started = false; throw error; }
        await resolved.webview.postMessage({ type: 'handoffStarted', mode: data.mode, agent: data.agent });
        void refresh();
      }
    } catch (error) {
      if (data.type === 'prepareHandoff') await resolved.webview.postMessage({ type: 'handoffContext', requestId: data.requestId, error: error.message });
      else if (data.type === 'startHandoff') await resolved.webview.postMessage({ type: 'handoffStarted', error: error.message });
      else await vscode.window.showErrorMessage('Agent Coordinator. ' + error.message);
    }
  }
  async function sendHandoffDefaults(target, source) {
    const preferences = context.globalState.get('handoffPreferences', {});
    const models = await modelChoices();
    const { agent, model } = selectHandoffTarget(source, preferences, models);
    await target.webview.postMessage({
      type: 'handoffDefaults', key: source.agent + '/' + source.id, title: source.title || source.id,
      cwd: source.cwd, agent, mode: preferences.mode || 'native', model, roles,
      models, sourceModel: source.model,
      suggestions: Object.fromEntries(['Claude', 'Codex'].map(target => [target, selectHandoffTarget(source, preferences, models, target).model]))
    });
  }
  function openHandoff(source) {
    const key = source.agent + '/' + source.id;
    const existing = [...handoffPanels.entries()].find(([, binding]) => binding.key === key);
    if (existing) { existing[0].reveal(); return; }
    const editor = vscode.window.createWebviewPanel(
      'agentCoordinator.handoff', 'Handoff · ' + (source.title || source.id),
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] }
    );
    handoffPanels.set(editor, { key, source });
    const messages = editor.webview.onDidReceiveMessage(data => handleMessage(editor, data));
    editor.onDidDispose(() => { messages.dispose(); handoffPanels.delete(editor); });
    editor.webview.html = sessionHtml(editor.webview, true);
    context.subscriptions.push(editor);
  }
  const snapshots = [[], []];
  let timer;
  let refreshing = false;
  let refreshRequested = false;
  let checkingVisibility = false;
  let visibilityWork = Promise.resolve();
  function markVisibleSessions(currentRows = rows) {
    visibilityWork = visibilityWork.catch(() => {}).then(async () => {
      if (stopped || !vscode.window.state.focused) return false;
      const state = await workspaceState(context.storageUri);
      if (stopped) return false;
      const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs);
      return acknowledgeVisible(readDirectory, currentRows, marks,
        visibleClaudeSessions(state, vscode.window.state.focused, tabs));
    });
    return visibilityWork;
  }
  async function checkVisibility() {
    if (checkingVisibility || refreshing || stopped) return;
    checkingVisibility = true;
    try { if (await markVisibleSessions()) render(); }
    catch (error) { console.warn('Agent Coordinator could not update viewed sessions:', error.message); }
    finally { checkingVisibility = false; }
  }
  function render() {
    const hours = vscode.workspace.getConfiguration('agentCoordinator').get('historyHours', 12);
    rows = handoffs.rows(snapshots.flat(), hours).map(row => ({
      ...displaySession(row, marks), hidden: context.globalState.get(hiddenKey(row), false)
    })).sort((a, b) =>
      order.indexOf(a.state) - order.indexOf(b.state) ||
      (b.updatedAt || 0) - (a.updatedAt || 0) ||
      (a.title || a.id).localeCompare(b.title || b.id));
    if (view) {
      view.badge = attentionBadge(rows);
      const showHidden = vscode.workspace.getConfiguration('agentCoordinator').get('showHiddenSessions', false);
      const visibleRows = showHidden ? rows : rows.filter(row => !row.hidden);
      const unknown = visibleRows.filter(row => row.state === 'Unknown').length;
      const summary = [unknown ? unknown + ' sessions have unknown status.' : '', message].filter(Boolean).join('\n');
      const data = viewData(visibleRows, summary, view.webview, context.extensionUri);
      const serialized = JSON.stringify(data);
      if (serialized !== lastData) {
        void view.webview.postMessage(data);
        lastData = serialized;
      }
    }
  }
  async function refresh() {
    clearTimeout(timer);
    if (stopped) return;
    if (refreshing) { refreshRequested = true; return; }
    refreshing = true;
    try {
      const hours = vscode.workspace.getConfiguration('agentCoordinator').get('historyHours', 12);
      const results = await Promise.allSettled([providers.claude(hours), providers.codex(hours)]);
      if (stopped) return;
      if (hours !== vscode.workspace.getConfiguration('agentCoordinator').get('historyHours', 12)) {
        refreshRequested = true;
        return;
      }
      const issues = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') snapshots[index] = result.value;
        else issues.push((index ? 'Codex' : 'Claude') + ' refresh failed. ' + result.reason.message.split('\n')[0]);
      });
      const currentRows = handoffs.rows(snapshots.flat(), hours);
      await revealActiveSessions(currentRows, context.globalState);
      await restoreMarks(readDirectory, currentRows, marks, legacyMarks);
      await markVisibleSessions(currentRows);
      message = issues.join('\n');
      render();
    } finally {
      refreshing = false;
      if (!stopped) timer = setTimeout(refresh, refreshRequested ? 0 : 5000);
      refreshRequested = false;
    }
  }
  const openCommand = vscode.commands.registerCommand('agentCoordinator.openSession', async row => {
    const session = rows.find(candidate => candidate.agent === row?.agent && candidate.id === row?.id);
    if (!session) return;
    try {
      await saveRead(readDirectory, session, marks);
      render();
      if (!session.managedId || !await handoffs.open(session.managedId)) {
        await openSession(vscode, session, context);
      }
    }
    catch (error) { await vscode.window.showErrorMessage('Agent Coordinator. ' + error.message); }
  });
  async function modelChoices() {
    const config = vscode.workspace.getConfiguration('agentCoordinator');
    let codex = config.get('codexModels', []);
    if (!codex.length) {
      try {
        const cache = JSON.parse(await fs.readFile(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json'), 'utf8'));
        codex = (cache.models || []).map(model => model.slug).filter(Boolean);
      } catch { codex = []; }
    }
    return { Codex: codex, Claude: config.get('claudeModels', ['opus', 'sonnet', 'haiku']) };
  }
  function updateHistoryContext() {
    return vscode.commands.executeCommand('setContext', 'agentCoordinator.historyHours',
      String(vscode.workspace.getConfiguration('agentCoordinator').get('historyHours', 12)));
  }
  const historyCommands = [1, 4, 12, 24, 48].flatMap(hours => ['', '.selected'].map(suffix =>
    vscode.commands.registerCommand('agentCoordinator.historyHours' + hours + suffix, async () => {
      const config = vscode.workspace.getConfiguration('agentCoordinator');
      const target = config.inspect('historyHours')?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      try {
        await config.update('historyHours', hours, target);
        await updateHistoryContext();
      } catch (error) { await vscode.window.showErrorMessage('Agent Coordinator. ' + error.message); }
    })));
  const settingsChange = vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('agentCoordinator.historyHours')) {
      void updateHistoryContext();
      void refresh();
    }
    if (event.affectsConfiguration('agentCoordinator.showHiddenSessions')) render();
  });
  const visibilityCommands = ['', '.selected'].map(suffix =>
    vscode.commands.registerCommand('agentCoordinator.toggleHiddenSessions' + suffix, async () => {
      const config = vscode.workspace.getConfiguration('agentCoordinator');
      const target = config.inspect('showHiddenSessions')?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      try {
        await config.update('showHiddenSessions', !config.get('showHiddenSessions', false), target);
        render();
      } catch (error) { await vscode.window.showErrorMessage('Agent Coordinator. ' + error.message); }
    }));
  const visibilityTimer = setInterval(checkVisibility, 1000);
  const windowStateChange = vscode.window.onDidChangeWindowState(() => void checkVisibility());
  const tabChange = vscode.window.tabGroups.onDidChangeTabs(() => void checkVisibility());
  context.subscriptions.push(handoffs, openCommand, ...historyCommands, ...visibilityCommands, settingsChange, panel,
    windowStateChange, tabChange, { dispose() { stopped = true; clearTimeout(timer); clearInterval(visibilityTimer); } });
  void updateHistoryContext();
  void refresh();
  void resumePendingSession(vscode, context).catch(error => vscode.window.showErrorMessage('Agent Coordinator. ' + error.message));
  void handoffs.resumeNative().catch(error => vscode.window.showErrorMessage('Agent Coordinator. ' + error.message));
}
module.exports = { activate };
