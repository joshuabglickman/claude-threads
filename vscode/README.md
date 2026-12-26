# Threads for Claude Code

*An independent, community-made extension. It is not affiliated with, endorsed by, or sponsored by Anthropic.
Claude and Claude Code are trademarks of Anthropic, PBC.*

A graphical chat panel for the [Claude Code](https://docs.anthropic.com/en/docs/claude-code) CLI, built for running
several conversations at once.

- **Graphical, scrollable chat** with rendered Markdown and collapsible tool-call cards showing each call's input and output.
- **Parallel threads.** Each thread runs its own Claude Code process. The thread list shows live status, elapsed
  time and what each thread is doing right now.
- **Cancel** any running thread with one click, including the shell commands it started.
- **Edit an earlier message and re-run** the conversation from exactly that point.
- Runs of tool calls collapse into one "Thought · N steps" row; expand it to see each call.
- Per-thread model and permission mode, *Open* and *Diff* links for file edits.
- **Ask Claude About This** (`Ctrl+Alt+K`, or the editor context menu) adds the selected code to the message box.
- Threads are saved with the workspace.

Open it from the **Claude Threads** icon in the activity bar. You can drag the view to the secondary side bar or the
panel; when it's narrow, the thread list becomes a drawer (☰).

Requires the `claude` CLI to be installed and signed in. Settings are under *Settings → Extensions → Claude Threads*.

Headless `claude -p` can't show permission prompts, so a tool call that needs approval is denied and the thread tells
you so. Choose a more permissive mode for the thread, then edit and resend the message.

The same UI is also available as an IntelliJ plugin: *Threads for Claude Code* on the JetBrains Marketplace.
