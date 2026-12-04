# Agent Coordinator

One VS Code sidebar for Claude Code and Codex sessions. See which agents are working, which results need your attention, and pass a task to another agent when you want a different role or run out of usage on the current model.

## Features

- Discover live sessions and recent saved conversations from local Claude Code and Codex data.
- Open an existing conversation by clicking its row.
- Start a new Claude or Codex chat with the **+** button beside its name; the native sidebar opens and receives focus. Provider badges show the number of sessions currently listed.
- See the session title, status, project, and model when available.
- Track sessions with colored provider icons and an attention badge.
- Hide individual sessions and restore them through **Show Hidden Sessions**.
- Choose a history period of **1, 4, 12, 24, or 48 hours** from the panel's **… → History Period** menu. The default is **12 hours**.
- Prepare a handoff in a separate editor panel with the task, recent conversation, Git changes, and recent tool results.
- Choose **Continue**, **Reviewer**, **Coder**, or **Deployer**, then open the handoff in a native agent panel or launch it through a CLI terminal.

## Requirements

- **VS Code 1.96 or later.**
- **macOS** is the currently supported and tested platform. Session discovery uses local `lsof` and `sqlite3` tools; Windows and remote SSH/WSL/container workspaces are not supported by the current implementation.
- Install and sign in to [Claude Code](https://marketplace.visualstudio.com/items?itemName=Anthropic.claude-code), [Codex](https://marketplace.visualstudio.com/items?itemName=openai.chatgpt), or both. The corresponding extension is needed to open a conversation in its native panel.
- For automatic terminal handoffs, install and authenticate the corresponding `claude` or `codex` CLI. Git must be available to include repository changes in a handoff.

## Install from a VSIX

Agent Coordinator is distributed as a `.vsix` package through [GitHub Releases](https://github.com/anjlab/vscode-agent-coordinator/releases/latest). You do not need Node.js or the source code to install it.

1. Open the [latest release](https://github.com/anjlab/vscode-agent-coordinator/releases/latest) and download the `agent-coordinator-<version>.vsix` file under **Assets**. If no release has been published yet, get a locally built VSIX from the maintainer.
2. Open **Extensions** in VS Code: **⇧⌘X** on macOS.
3. Open the **…** menu at the top of Extensions and choose **Install from VSIX…**.
4. Select the file. If prompted to trust the publisher, proceed only if you trust the source of the package.
5. Open the Command Palette with **⇧⌘P** and run **Developer: Reload Window**.
6. Click the **Agent Coordinator** icon in the Activity Bar to open **Sessions**.

Alternatively, if the `code` shell command is installed:

```sh
code --install-extension ./agent-coordinator-0.1.9.vsix --force
```

To update, install the newer VSIX the same way, then run **Developer: Reload Window**.

## Read session status

| Icon color | Meaning |
| --- | --- |
| Yellow | The agent is running or starting. |
| Green | A new result, input request, approval request, prepared draft, or launch error needs attention. |
| Gray | The session is idle, already acknowledged, or has an unknown status. |

The Activity Bar badge counts green sessions. Hidden sessions are excluded, even when **Show Hidden Sessions** is enabled. There are no popup notifications.

Clicking a session marks its current result or request as read. For Claude Code, a result received while its conversation is visible in the focused VS Code window is also marked as read automatically. Automatic view detection currently relies on Claude's saved sidebar/editor state and can lag briefly. Reading a conversation directly in the native Codex panel is not yet detected automatically; click it in Agent Coordinator to acknowledge it.

Sessions are grouped by status, with attention states first, then running sessions, then idle/unknown sessions. Within each status, the most recently active sessions appear first. Discovery refreshes approximately every five seconds; changing the history period requests an immediate refresh.

To hide a conversation, use its eye-slash button. Hidden sessions automatically return to the list when they are detected running or starting, and remain visible after completion. To restore it, enable **… → Show Hidden Sessions** and click the eye button on its row.

## Hand off a task

1. Click **⇄** beside the source session. A separate handoff panel opens.
2. Choose the destination agent and a role. The other provider is selected by default.
3. Review or edit the instructions and choose which context to include. Expand **Context preview** to inspect the prepared material.
4. Choose how to open the destination:
   - **Native extension panel**: Claude receives a prepared prompt for you to review and send. Codex receives a context attachment, and a short instruction is copied to your clipboard for you to paste and send. Choose the model in the native panel before sending.
   - **VS Code terminal · automatic launch**: the corresponding CLI starts immediately with the prepared prompt. The working folder is inherited from the source session.

A handoff creates a new conversation with a bounded excerpt of the source history and selected local context. It does not transfer the original model's internal state or reset provider usage limits. Preparing context does not require another model call, so it can still work when the source model's usage is exhausted.

Role instructions guide the destination agent. They do not grant deployment credentials or change your provider's account permissions.

## Settings

Open VS Code Settings and search for **Agent Coordinator**, or edit your settings JSON:

```json
{
  "agentCoordinator.historyHours": 12,
  "agentCoordinator.showHiddenSessions": false,
  "agentCoordinator.claudePath": "claude",
  "agentCoordinator.codexPath": "codex"
}
```

| Setting | Default | Description |
| --- | --- | --- |
| `agentCoordinator.historyHours` | `12` | Include unloaded sessions active within this many hours. Set to `0` for live sessions only. |
| `agentCoordinator.showHiddenSessions` | `false` | Include hidden rows so they can be restored. |
| `agentCoordinator.claudePath` | `claude` | CLI executable name or absolute path for terminal handoffs. |
| `agentCoordinator.codexPath` | `codex` | CLI executable name or absolute path for terminal handoffs. |
| `agentCoordinator.claudeModels` | `["opus", "sonnet", "haiku"]` | Model identifiers used for automatic terminal handoff selection. |
| `agentCoordinator.codexModels` | `[]` | Model identifiers for terminal handoffs; an empty list uses the local Codex model cache. |

Native panel handoffs use the destination extension's model controls. The handoff panel does not expose a separate model or working-folder selector.

## Local data and limitations

Session discovery reads Claude data from `~/.claude` and Codex data from `~/.codex`, with `CLAUDE_CONFIG_DIR` and `CODEX_HOME` overrides where applicable. Agent Coordinator stores read markers and prepared handoff files in VS Code's extension storage. Hiding a session does not delete its conversation.

Discovery and context preparation run locally. Sending a handoff through a native extension or CLI passes the selected context to that provider. Review the context preview before sending sensitive project material.

The extension depends on local transcript formats, native extension commands, and some saved VS Code UI state. Provider or VS Code updates can affect discovery, conversation opening, and automatic read detection. An unknown status means there is not enough saved information to determine the session's state. CodexBar `ClaudeProbe` usage-check sessions, internal Codex subagents, Claude sidechain transcripts, and Codex lock-only entries without saved conversation data are excluded from the list and session counts. Codex attempts that end with an error before any actual agent work are also excluded; attempts that already produced output or executed tools remain visible.

## Troubleshooting

- **No sessions appear:** open a conversation in Claude Code or Codex, allow it to save local history, and wait for the next refresh. Check that the corresponding data directory exists.
- **An older session is missing:** increase **… → History Period** and enable **Show Hidden Sessions** if necessary. The period uses the last recorded activity, not the conversation's creation date.
- **The sidebar icon is missing:** right-click the Activity Bar and enable **Agent Coordinator**. Reload the window after installation or an update.
- **A session does not open:** install the corresponding native extension in the same VS Code instance. Claude conversations in another project may require reopening the current window with that project's folder.
- **A terminal handoff cannot find the CLI:** set `claudePath` or `codexPath` to its absolute executable path and check that the CLI is authenticated.
- **A viewed result remains green:** click the row to acknowledge it. Automatic detection currently covers supported Claude views in the focused window; it does not cover native Codex views.

## Develop and package

The extension uses JavaScript without a build step or runtime npm dependencies. For development, install Node.js and open this project in VS Code.

```sh
npm test
```

Use **Run → Start Debugging** (F5) and choose the project folder whose sessions you want to test. VS Code opens an **Extension Development Host** window with Agent Coordinator loaded.

Build a distributable VSIX with the VS Code extension packager:

```sh
mkdir -p dist
npx --yes --package @vscode/vsce@4.1.1 vsce package \
  --allow-missing-repository --skip-license \
  --out dist/agent-coordinator-0.1.9.vsix
```

The resulting file can be shared and installed using **Install from VSIX…**.

## CI and releases

GitHub Actions runs tests on macOS with Node.js 24 for pushes to `main` and pull requests. Pushing a version tag runs the tests again, builds the VSIX, and publishes it with a `SHA256SUMS` checksum file in GitHub Releases. Prerelease versions are marked as prereleases.

To publish a release after the changes have been reviewed and committed:

1. Set the intended version in `package.json` and update any version-specific README examples.
2. Push the release commit to GitHub.
3. Create and push a matching tag, for example:

   ```sh
   git tag v0.1.9
   git push origin v0.1.9
   ```

4. Wait for **Release VSIX** in the repository's **Actions** tab, then check the release assets.

The tag must exactly match `v` plus the version in `package.json`; a mismatch stops the workflow before packaging. The workflow uses GitHub's built-in `GITHUB_TOKEN` with `contents: write`; no personal access token or Marketplace publishing token is needed. Repository or organization policies must allow Actions and release creation.

The repository must be hosted on GitHub with the workflow files included in the tagged commit. Generated `dist/` files remain ignored by Git; the downloadable packages live in Releases. Rerunning a workflow for an already published release does not overwrite that release's assets.
