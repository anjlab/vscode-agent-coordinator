const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const pendingKey = 'pendingClaudeSession';

async function newSession(vscode, agent) {
  if (!['Claude', 'Codex'].includes(agent)) throw new Error('Unknown agent.');
  const extensionId = agent === 'Claude' ? 'Anthropic.claude-code' : 'openai.chatgpt';
  const extension = vscode.extensions.getExtension(extensionId);
  if (!extension) throw new Error('Install ' + (agent === 'Claude' ? 'Claude Code' : 'Codex') + ' in this VS Code window to create a session.');
  await extension.activate();
  if (agent === 'Claude') {
    await vscode.commands.executeCommand('claude-vscode.sidebar.open');
    await vscode.commands.executeCommand('claude-vscode.editor.open', undefined, '',
      undefined, undefined, undefined, { programmatic: 'honor-preferred-location' });
  } else {
    await vscode.commands.executeCommand('chatgpt.newChat');
  }
}

async function sameFolder(first, second) {
  if (!first || !second) return false;
  const resolved = await Promise.all([first, second].map(folder => fs.realpath(folder).catch(() => path.resolve(folder))));
  return resolved[0] === resolved[1];
}

async function enterFolder(vscode, context, cwd, key, request) {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (await sameFolder(folder, cwd)) return false;
  if (!cwd) throw new Error('The session project is unavailable.');
  const directory = path.join(context.globalStorageUri.fsPath, 'workspaces');
  await fs.mkdir(directory, { recursive: true });
  const workspacePath = path.join(directory, randomUUID() + '.code-workspace');
  await fs.writeFile(workspacePath, JSON.stringify({ folders: [{ path: cwd }] }));
  await context.globalState.update(key, { ...request, at: Date.now(), workspacePath });
  try {
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(workspacePath), { forceReuseWindow: true });
  } catch (error) {
    await context.globalState.update(key, undefined);
    throw error;
  }
  return true;
}

async function openSession(vscode, session, context) {
  const extensionId = session.agent === 'Claude' ? 'Anthropic.claude-code' : 'openai.chatgpt';
  const extension = vscode.extensions.getExtension(extensionId);
  if (!extension) throw new Error('Install ' + (session.agent === 'Claude' ? 'Claude Code' : 'Codex') + ' in this VS Code window to open the session.');
  if (!session.cwd && !session.title) {
    throw new Error('This session has a runtime lock, but its saved conversation is unavailable. Try again after the agent saves the conversation.');
  }
  if (session.agent === 'Claude') {
    if (await enterFolder(vscode, context, session.cwd, pendingKey, { session })) return;
    await extension.activate();
    await vscode.commands.executeCommand('claude-vscode.sidebar.open');
    await vscode.commands.executeCommand(
      'claude-vscode.editor.open', session.id,
      undefined, undefined, undefined, undefined,
      { programmatic: 'honor-preferred-location' }
    );
  } else {
    await extension.activate();
    const uri = vscode.Uri.parse(vscode.env.uriScheme + '://openai.chatgpt/local/' + encodeURIComponent(session.id));
    if (!await vscode.env.openExternal(uri)) throw new Error('VS Code could not open the Codex session link.');
  }
}

async function resumePendingSession(vscode, context) {
  const pending = context.globalState.get(pendingKey);
  if (!pending) return;
  if (vscode.workspace.workspaceFile?.fsPath !== pending.workspacePath) return;
  if (Date.now() - pending.at > 60000) {
    await context.globalState.update(pendingKey, undefined);
    return;
  }
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!await sameFolder(folder, pending.session.cwd)) return;
  await context.globalState.update(pendingKey, undefined);
  await openSession(vscode, pending.session, context);
}

module.exports = { openSession, resumePendingSession, enterFolder, newSession };
