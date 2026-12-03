# Claude Threads: an IntelliJ plugin for Claude Code

A graphical front end for the `claude` CLI inside IntelliJ-based IDEs (2024.2+).

## Features
- **Graphical chat** with rendered Markdown (headings, lists, tables, code blocks) in a scrollable view that
  follows new output while you're at the bottom and stays put while you read further up.
- **Parallel threads.** Each thread runs its own Claude Code process. The thread list shows a live spinner, the
  elapsed time and what each thread is doing right now (e.g. `Bash: npm test`), plus cost and the time of the
  last reply. If you send a message while the current thread is busy, it starts a new parallel thread.
- **Cancel** any thread: the ⏹ icon on its row, the *Stop* button, or *Stop All*. This kills the whole process
  tree, including any running shell commands.
- **Edit any earlier message** with the ✎ button on a message, then *Save & Resend*. That message's
  response and every later turn are discarded, and Claude re-runs from the exact session state before that
  message. Each turn forks the Claude session (`--resume <parent> --fork-session`), so earlier states are never
  overwritten.
- **Tool calls** appear as collapsible cards showing input and output, with *Open* (jump to the file) and *Diff*
  (IDE diff viewer for `Edit` calls).
- Model and permission mode can be set per thread (`default`, `acceptEdits`, `plan`, `bypassPermissions`).
- Threads are saved in the project workspace and survive IDE restarts.
- Editor right-click → **Ask Claude About This** (`Ctrl+Alt+K`) inserts the selected code with its file and line
  references into the message box.
- Unsaved editor changes are saved before each request, and the project files are refreshed afterwards so
  Claude's edits appear right away.

## Install
```
./gradlew buildPlugin
```
Then go to *Settings → Plugins → ⚙ → Install Plugin from Disk…* and choose the zip in `build/distributions/`.
The tool window is **Claude Threads** on the right. Settings are under *Settings → Tools → Claude Threads*.

Requires the `claude` CLI to be installed and logged in. Its path is auto-detected from PATH, `~/.local/bin`, and npm.

## Build notes
The version is `<versionBase>.<git commit count>` (e.g. `0.1.12`), so every commit gets a new version automatically. Change `versionBase` in `gradle.properties` to start a new major/minor line.

`gradle.properties` points at a locally installed IDE and its bundled JBR so the build doesn't download a whole
IDE. Remove `localIdePath` to download IntelliJ IDEA Community instead.

`./gradlew runIde` starts a sandbox IDE with the plugin installed.

`./gradlew test -PliveClaude` runs an end-to-end test against the real CLI using the haiku model, which costs about
$0.02. It covers parallel threads, cancel, tool calls and edit-and-resend, and writes screenshots to `build/screenshots`.

## Limitations
- Headless `claude -p` can't show interactive permission prompts. A tool call that needs approval is denied, and
  the thread tells you so. Choose a more permissive mode for the thread, then edit and resend the message.
- Slash commands that only work in the interactive terminal are not supported.
