const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { composePrompt } = require('./handoff-context');
const { enterFolder } = require('./open-session');
const pendingNativeKey = 'pendingNativeHandoff';

async function executable(command, agent) {
  const candidates = path.isAbsolute(command) ? [command] : [
    ...(process.env.PATH || '').split(path.delimiter).map(folder => path.join(folder, command)),
    path.join(os.homedir(), '.local', 'bin', command),
    path.join('/opt/homebrew/bin', command), path.join('/usr/local/bin', command)
  ];
  for (const file of candidates) {
    try { await fs.access(file, fs.constants.X_OK); if ((await fs.stat(file)).isFile()) return file; }
    catch { /* Try the next installed location. */ }
  }
  throw new Error(agent + ' CLI was not found. Configure its executable path in Agent Coordinator settings.');
}

function launchArguments(agent, id, model, role, prompt) {
  const args = [];
  if (agent === 'Claude') {
    args.push('--session-id', id);
    if (role === 'Reviewer') args.push('--permission-mode', 'plan');
  } else {
    args.push('--sandbox', role === 'Reviewer' ? 'read-only' : 'workspace-write');
  }
  if (model) args.push('--model', model);
  args.push('--', prompt);
  return args;
}

class HandoffManager {
  constructor(vscode, context, changed) {
    this.vscode = vscode;
    this.context = context;
    this.changed = changed;
    this.records = context.globalState.get('handoffs', []);
    this.terminals = new Map();
    this.closing = vscode.window.onDidCloseTerminal(terminal => {
      const record = this.records.find(row => this.terminal(row) === terminal || row.terminalName === terminal.name);
      if (!record) return;
      this.terminals.delete(record.id);
      record.endedAt = Date.now();
      record.failed = !record.stopped && Boolean(terminal.exitStatus?.code);
      void this.save().then(changed);
    });
  }

  save() {
    return this.context.globalState.update('handoffs', this.records.map(record => ({ ...record })));
  }

  terminal(record) {
    return this.terminals.get(record.id) || this.vscode.window.terminals.find(terminal => terminal.name === record.terminalName);
  }

  async start(source, options, context) {
    const { agent, role, model, cwd, instruction, include, mode = 'native' } = options;
    if (!['Claude', 'Codex'].includes(agent)) throw new Error('Select Claude Code or Codex.');
    if (!['native', 'terminal'].includes(mode)) throw new Error('Choose a native panel or terminal launch.');
    if (typeof model !== 'string' || model.length > 160 || (model && !/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]*$/.test(model))) throw new Error('Invalid model identifier.');
    if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 12000) throw new Error('Enter instructions of up to 12,000 characters.');
    const config = this.vscode.workspace.getConfiguration('agentCoordinator');
    const binary = mode === 'terminal' ? await executable(config.get(agent === 'Claude' ? 'claudePath' : 'codexPath', agent === 'Claude' ? 'claude' : 'codex'), agent) : undefined;
    if (mode === 'native' && !this.vscode.extensions.getExtension(agent === 'Claude' ? 'Anthropic.claude-code' : 'openai.chatgpt')) {
      throw new Error('Install ' + (agent === 'Claude' ? 'Claude Code' : 'Codex') + ' in this VS Code window first.');
    }
    const id = randomUUID();
    const effectiveRole = role === 'Continue' ? source.role || 'Coder' : role;
    const prompt = composePrompt(id, role, instruction, cwd, context, include, source.role);
    const title = (source.title || source.id).replace(/[\x00-\x1f]/g, ' ').slice(0, 70);
    const record = { id, agent, model: mode === 'terminal' ? model : '', mode, role: effectiveRole, source: {
      agent: source.agent, id: source.id, title: source.title, cwd: source.cwd, transcriptPath: source.transcriptPath
    }, title: effectiveRole + ' · ' + title, cwd, createdAt: Date.now(),
      terminalName: effectiveRole + ' · ' + agent + ' · ' + id.slice(0, 8),
      nativeId: mode === 'terminal' && agent === 'Claude' ? id : undefined };
    if (mode === 'native') {
      const directory = path.join(this.context.globalStorageUri.fsPath, 'handoffs');
      await fs.mkdir(directory, { recursive: true });
      record.promptFile = path.join(directory, id + '.md');
      await fs.writeFile(record.promptFile, prompt, { mode: 0o600 });
    }
    this.records.push(record);
    await this.save();
    try {
      if (mode === 'native') {
        record.draft = true;
        await this.save();
        if (!await enterFolder(this.vscode, this.context, cwd, pendingNativeKey, { recordId: id })) await this.prepareNative(record);
        return record;
      }
      const terminal = this.vscode.window.createTerminal({
        name: record.terminalName, cwd, shellPath: binary,
        shellArgs: launchArguments(agent, id, model, effectiveRole, prompt),
        env: { CLAUDECODE: null }
      });
      this.terminals.set(id, terminal);
      terminal.show();
    } catch (error) {
      record.endedAt = Date.now();
      record.failed = true;
      await this.save();
      throw error;
    } finally { this.changed(); }
    return record;
  }

  async prepareNative(record) {
    const extension = this.vscode.extensions.getExtension(record.agent === 'Claude' ? 'Anthropic.claude-code' : 'openai.chatgpt');
    if (!extension) throw new Error('The target agent extension is unavailable in this window.');
    await extension.activate();
    const prompt = await fs.readFile(record.promptFile, 'utf8');
    if (record.agent === 'Claude') {
      await this.vscode.env.clipboard.writeText(prompt);
      await this.vscode.commands.executeCommand('claude-vscode.sidebar.open');
      await this.vscode.commands.executeCommand('claude-vscode.editor.open', undefined, prompt,
        undefined, undefined, undefined, { programmatic: 'honor-preferred-location' });
    } else {
      await this.copyPrompt(record.id);
      await this.vscode.commands.executeCommand('chatgpt.newChat');
      await this.vscode.commands.executeCommand('chatgpt.addFileToThread', this.vscode.Uri.file(record.promptFile));
    }
  }

  async resumeNative() {
    const pending = this.context.globalState.get(pendingNativeKey);
    if (!pending || this.vscode.workspace.workspaceFile?.fsPath !== pending.workspacePath) return;
    await this.context.globalState.update(pendingNativeKey, undefined);
    if (Date.now() - pending.at > 60000) return;
    const record = this.records.find(row => row.id === pending.recordId);
    if (record) await this.prepareNative(record);
  }

  async copyPrompt(id) {
    const record = this.records.find(row => row.id === id);
    if (!record?.promptFile) throw new Error('This handoff has no saved prompt.');
    const text = record.agent === 'Codex'
      ? '[Agent Coordinator handoff ' + record.id + ']\nRead and follow the attached handoff document: ' + record.promptFile
      : await fs.readFile(record.promptFile, 'utf8');
    await this.vscode.env.clipboard.writeText(text);
  }

  rows(discovered, hours) {
    let dirty = false;
    const matched = new Set();
    const result = [];
    for (const record of this.records) {
      const native = discovered.find(row => row.agent === record.agent && (row.id === record.nativeId || row.handoffId === record.id));
      if (native) {
        matched.add(native);
        if (record.nativeId !== native.id) { record.nativeId = native.id; dirty = true; }
      }
      const terminal = this.terminal(record);
      const active = terminal && !record.endedAt;
      if (!native && !active && (hours === 0 || (record.endedAt || record.createdAt) < Date.now() - hours * 3600000)) continue;
      result.push({
        ...native, id: record.nativeId || record.id, managedId: record.id,
        agent: record.agent, role: record.role, model: native?.model || record.model,
        title: record.title, cwd: record.cwd, source: record.source,
        updatedAt: native?.updatedAt || record.endedAt || record.createdAt,
        state: record.failed ? 'Launch failed' : record.endedAt ? 'Idle' : native?.state || (record.draft && !record.nativeId ? 'Draft ready' : active ? 'Starting' : 'Idle'),
        canStop: Boolean(active),
        canCopy: Boolean(record.promptFile),
        completion: record.endedAt ? String(record.endedAt) : native?.completion
      });
    }
    if (dirty) void this.save();
    return [...discovered.filter(row => !matched.has(row)), ...result];
  }

  async open(id) {
    const record = this.records.find(row => row.id === id);
    const terminal = record && this.terminal(record);
    if (!terminal) {
      if (record?.mode === 'native' && !record.nativeId) {
        await this.vscode.commands.executeCommand(record.agent === 'Claude' ? 'claude-vscode.sidebar.open' : 'chatgpt.openSidebar');
        return true;
      }
      return false;
    }
    terminal.show();
    return true;
  }

  stop(id) {
    const record = this.records.find(row => row.id === id);
    const terminal = record && this.terminal(record);
    if (!terminal) throw new Error('This session has no running terminal in this window.');
    record.stopped = true;
    terminal.dispose();
  }

  dispose() {
    this.closing.dispose();
  }
}

module.exports = { HandoffManager, launchArguments, executable };
