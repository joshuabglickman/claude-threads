# Changelog

New features raise the middle number; bug fixes raise the last one. Newest first.

## 1.3.1

- **Panel garbling fixed for real in IntelliJ 2026.3.** Pieces of older content could still stay on screen, such as a dark block over a permission card or an old "Always allowed" line over its buttons. IntelliJ 2026.3 draws the panel in a separate process and sometimes loses part of an update. The panel now has itself redrawn completely right after anything changes, which clears any leftovers.

## 1.3.0

- **Yes and No buttons.** When Claude ends a reply with a yes/no question ("Does that match what you expected?"), **Yes** and **No** buttons appear under it.
- **"Go ahead" shows up more often.** It now also appears when a short note follows the question ("Should I deploy? It takes a few minutes."), and when Claude asks without a question mark ("Let me know if you want me to proceed."). A **No** button sits next to it. Claude is also asked to end with the question, so the buttons can appear.
- **No "Go ahead" for choices.** A question like "Should I use Postgres or MySQL?" no longer shows a "Go ahead" button, since that wouldn't answer it.

## 1.2.1

- **No more garbled panel in IntelliJ.** Since 1.1.0, parts of the panel could go black or show leftover pieces of older content, mostly on 4K screens where the panel is enlarged. IntelliJ now enlarges the panel with the browser's own zoom, which redraws properly.

## 1.2.0

- **Go back to IntelliJ's font in one click.** The panel uses IntelliJ's own font and size unless you pick others. Settings now shows which font that is, and a new **Reset to IntelliJ's Font** button undoes your choice.

## 1.1.0

- **Choose your font.** Pick a font and font size for the panel in Settings. Code keeps the editor's font and follows the size you pick.
- **Readable on 4K screens.** On a high-resolution screen at 100% display scale, the panel is now larger automatically.
- **Change the size yourself.** Use the new **A−** and **A+** buttons under the message box, or Ctrl+mouse wheel. In IntelliJ, Ctrl+Plus and Ctrl+Minus work too, and Ctrl+0 goes back to automatic. You can also set the zoom in Settings. It's remembered and applies to all projects.

## 1.0.0

The first stable release of Threads for Claude Code, for IntelliJ IDEA and VS Code.

- **Parallel threads.** Each thread runs its own Claude, so several tasks can run at once.
- **A clean chat.** Replies are formatted, and Claude's thinking and tool steps fold into one "Thinking…" row you can open.
- **Answer Claude with a click.** Permission prompts, multiple-choice questions and a **Go ahead** button.
- **Images.** Paste or drag screenshots and image files into a message.
- **Edit and resend** any earlier message to rerun the conversation from that point.
- **Remembers your setup.** Threads and the permission mode you picked are kept when you restart the IDE.
- Works in IntelliJ IDEA 2024.2 and later, including 2026.x.

## 0.11.1

- **Fixed a crash in IntelliJ 2026.2 and later.** The Claude Threads panel failed to open there because those versions moved the built-in web browser into a separate component. It opens normally again.

## 0.11.0

This version brings together the features added since 0.10.2:

- **Images.** Paste or drag images into a message.
- **Go ahead button.** It appears when Claude ends a reply by asking whether to go on.
- **Clickable choices.** Claude offers choices as options to click instead of a plain-text list.
- **Remembered permission mode.** New threads start with the mode you last picked in the project.

Version numbers now follow the usual meaning: new features raise the middle number, and bug fixes raise the last one.

## 0.10.7

- The permission mode you pick is now remembered for the project. New threads start with it, including after you restart the IDE, instead of going back to the default. Changing the default permission mode in Settings overrides it.

## 0.10.6

- Fixed (IntelliJ): a message could hang on "Starting Claude…" and never start, usually when files had unsaved changes. Saving them before Claude starts no longer fails, and if saving ever does fail, Claude still starts.

## 0.10.5

- When Claude's reply ends by asking whether to go on ("Should I go ahead?", "Want me to fix it?"), a **Go ahead** button appears under it. Click it to reply "Go ahead." without typing.

## 0.10.4

- You can now send images to Claude. Paste a screenshot or copied image into the message box, or drag image files onto the panel, including from the IDE's file tree. They appear as thumbnails above the box; click × to remove one. A message can be just an image.
- Large images are shrunk to the size Claude actually uses before they're sent.
- Dropping a file that isn't an image inserts its path into the message instead.
- Sent messages show their images as thumbnails. After restarting the IDE, only the thumbnails are kept: Claude still remembers the image in follow-ups, but if you edit and resend that message, attach the image again.

## 0.10.3

- When Claude offers you a choice, such as two ways to proceed, it now asks with clickable options instead of a plain-text list you had to answer by typing. If you set your own `--append-system-prompt` under Extra arguments, it is kept.

## 0.10.2

- The expandable "Thinking…" row is now the only progress indicator while Claude works. The separate "Thinking…" line under the reply is gone; that line now appears only when the reply is finished, for example "Done in 1:05".
- When Claude stops to ask for permission or to ask you a question, the row says so, for example "Waiting for permission: Bash · 0:42", instead of looking stuck on "Thinking…".

## 0.10.1

- Only one spinner while Claude works. The "Thinking…" row now shows the elapsed time on the same line, for example "Thinking… · 0:42".

## 0.10.0

- Release notes: this changelog now appears as "What's New" on the JetBrains Marketplace and in the IDE, and on the Changelog tab in VS Code.
- "Thinking…" no longer appears twice while Claude works. The expandable row stays, and the line under the reply just shows the elapsed time, or what Claude is waiting on.
- Version numbers now restart at .0 for each new minor version (0.10.0, 0.10.1, …).

## 0.9.0

- **No more permission prompts in "bypassPermissions" mode.** Claude works without stopping to ask, so you can walk away and come back to a finished task. Multiple-choice questions still appear.
- **Copy and paste work in IntelliJ.** Ctrl+C, Ctrl+V, Cut, Select All, Undo and Redo now work in the chat and the message box, and there's a right-click menu. Ctrl+Z no longer undoes changes in your code by mistake.
- **Copy buttons** appear when you hover over a reply or a code block.

## 0.7.0

- **One chat UI for IntelliJ and VS Code.** Threads for Claude Code is now also available as a VS Code extension.
- **Less clutter.** All of Claude's thinking and tool steps for a reply are grouped into one "Thinking…" row that starts collapsed. Click it to see the details.
- **Permission prompts.** When Claude needs permission, you get Allow, Always allow, Allow all for this reply and Deny buttons, instead of the request just failing.
- **Clickable answers.** Claude's multiple-choice questions show up as options you can click, with checkboxes when more than one answer is allowed and an "Other" box for your own answer.
- The cost of each reply is no longer shown.

## 0.1.3

- First release of Threads for Claude Code for IntelliJ.
