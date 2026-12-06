# Threads for Claude Code: IntelliJ plugin and VS Code extension

*An independent, community-made project. It is not affiliated with or endorsed by Anthropic.*

A graphical front end for the `claude` CLI, from one codebase, for IntelliJ-based IDEs (2024.2+) and VS Code (1.85+).

## Features
- **Graphical chat** with rendered Markdown (headings, lists, tables, code blocks with a copy button) in a scrollable
  view that follows new output while you're at the bottom and stays put while you read further up.
- **Parallel threads.** Each thread runs its own Claude Code process. The thread list shows a live spinner, the
  elapsed time and what each thread is doing right now (e.g. `Bash: npm test`), plus the time of the last reply. If you send a message while the current thread is busy, it starts a new parallel thread.
- **Cancel** any thread: the ■ icon on its row, the *Stop* button, or *Stop all*. This kills the whole process
  tree, including any running shell commands.
- **Edit any earlier message** with the ✎ button on a message, then *Save & Resend*. That message's
  response and every later turn are discarded, and Claude re-runs from the exact session state before that
  message. Each turn forks the Claude session (`--resume <parent> --fork-session`), so earlier states are never
  overwritten.
- **Tool calls**: a run of consecutive calls collapses into one "Thinking…" / "Thought · N steps" row. Expand it to
  see each call as a card with its input and output, plus *Open* (jump to the file) and *Diff* (the IDE's diff viewer
  for `Edit` calls).
- Model and permission mode can be set per thread (`default`, `acceptEdits`, `plan`, `bypassPermissions`).
- Threads are saved with the project/workspace and survive restarts.
- Editor right-click → **Ask Claude About This** (`Ctrl+Alt+K`) inserts the selected code with its file and line
  references into the message box.
- Unsaved editor changes are saved before each request. In IntelliJ, project files are refreshed afterwards so
  Claude's edits appear right away.

## How the code is shared
```
webview/          The whole UI and all session logic, in TypeScript (no framework):
  src/protocol.ts   messages between the UI and its host. Start here.
  src/runner.ts     runs one turn: parses `claude -p --output-format stream-json` events
  src/store.ts      threads, send / edit-and-resend / cancel, persistence
  src/app.ts        the UI (thread list, conversation, composer); styles.css
src/main/java/    IntelliJ host: JCEF tool window (WebviewPanel), ProcessBridge, settings, editor action
vscode/           VS Code host: WebviewView provider, ProcessManager, settings, editor command
```
The web UI can't start processes, so each host does that, plus storage, settings, theme colors, and opening files and
diffs. The rest of the behaviour lives in `webview/`, so a fix there applies to both IDEs. Each host is a few hundred
lines. VS Code passes its theme through `--vscode-*` CSS variables. IntelliJ sends its theme colors to the page
(`Theme.java`), and resends them when you switch themes.

Thread history saved by earlier versions of the IntelliJ plugin still loads: the JSON format is unchanged.

## Build
Requires Node.js 18+ and JDK 21.

```
npm install                 # once
npm test                    # unit tests for the shared UI logic
npm run typecheck

./gradlew buildPlugin       # IntelliJ plugin → build/distributions/*.zip (builds webview/ first)
npm run build               # web UI + VS Code extension
npm run package:vscode      # VS Code extension → vscode/*.vsix
```
- **IntelliJ:** *Settings → Plugins → ⚙ → Install Plugin from Disk…*, then choose the zip. The tool window is
  **Claude Threads** on the right. `./gradlew runIde` starts a sandbox IDE with the plugin installed.
- **VS Code:** `code --install-extension vscode/claude-code-threads-<version>.vsix`, or open the `vscode/` folder in
  VS Code, press F5 and choose *VS Code Extension Development* to start an Extension Development Host. Open it from the **Claude Threads** activity bar icon.
- **UI development:** `npm run watch -w webview` rebuilds on change. In VS Code, reload the view. In IntelliJ, run
  `./gradlew runIde` again.

Both use the version `<versionBase>.<patch>`. Commits that add a feature bump the minor number of `versionBase` in
`gradle.properties`, which resets the patch to 0. Every other commit, such as a bug fix, raises the patch by one.

`gradle.properties` points at a locally installed IDE and its bundled JBR so the build doesn't download a whole
IDE. Remove `localIdePath` to download IntelliJ IDEA Community instead.

Requires the `claude` CLI to be installed and logged in. Its path is auto-detected from PATH, `~/.local/bin`, and npm.

## Limitations
- Headless `claude -p` can't show interactive permission prompts. A tool call that needs approval is denied, and
  the thread tells you so. Choose a more permissive mode for the thread, then edit and resend the message.
- Slash commands that only work in the interactive terminal are not supported.
- IntelliJ needs JCEF (the embedded browser). It ships with every standard JetBrains IDE, but some custom runtimes
  and remote-development setups leave it out. The tool window then says so.
- In VS Code, closing the Claude Threads view (not just hiding it) stops its running threads.

## Publishing
A GitHub Action builds both on every push and uploads the zip and the .vsix. On pushes to `master`, it publishes
to each marketplace whose secrets are configured.

### JetBrains Marketplace
Plugin ID `io.github.joshuabglickman.claude-code-threads`. One-time steps:
1. **Make the GitHub repo public.** The plugin page links to it, and reviewers need to be able to open it.
2. Sign in at <https://plugins.jetbrains.com>, accept the developer agreement, and set up your vendor profile.
3. **Upload the first version by hand:** run `./gradlew buildPlugin`, then choose *Upload plugin* and pick the zip from
   `build/distributions/`. Choose **MIT** as the license (see `LICENSE`) and pick a category. JetBrains reviews it
   by hand, which usually takes 1–2 business days.
4. **Create a signing certificate:**
   ```
   openssl genpkey -aes-256-cbc -algorithm RSA -out private_encrypted.pem -pkeyopt rsa_keygen_bits:4096
   openssl rsa -in private_encrypted.pem -out private.pem
   openssl req -key private.pem -new -x509 -days 3650 -out chain.crt
   ```
   Keep these files out of git.
5. **Add the GitHub repo secrets** (*Settings → Secrets and variables → Actions*):
   - `PUBLISH_TOKEN`: a Marketplace token (your profile → *My Tokens*)
   - `CERTIFICATE_CHAIN`: the contents of `chain.crt`
   - `PRIVATE_KEY`: the contents of `private.pem`
   - `PRIVATE_KEY_PASSWORD`: the password you chose in step 4

`./gradlew verifyPlugin` checks compatibility with IntelliJ IDEA 2024.2, 2025.3 and 2026.2.

### VS Code Marketplace
Extension ID `joshuabglickman.claude-code-threads`. One-time steps:
1. Create a publisher named `joshuabglickman` at <https://marketplace.visualstudio.com/manage>. If you use a
   different name, change `publisher` in `vscode/package.json`.
2. Create an Azure DevOps personal access token with the *Marketplace → Manage* scope.
3. Add it as the GitHub repo secret `VSCE_PAT`.

The Marketplace page uses `vscode/README.md`. Consider adding a 128×128 PNG icon (`"icon"` in `vscode/package.json`).

## License
MIT. See [LICENSE](LICENSE).
