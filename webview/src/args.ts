import type { ChatThread, Turn } from './model';
import type { Settings } from './protocol';

/**
 * Arguments for one headless turn. Every turn forks the session it continues from (`--resume … --fork-session`),
 * so the session a turn started from is never modified: that is what makes "edit an earlier message and re-run"
 * possible. The host prepends the path of the `claude` executable.
 *
 * The user message is sent as a stream-json line on stdin, which stays open: with `--permission-prompt-tool stdio`
 * Claude Code asks for permissions with `can_use_tool` control requests on stdout and reads the answers from stdin.
 */
export function buildArgs(thread: ChatThread, turn: Turn, s: Settings): string[] {
  const args = [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
  ];
  const mode = permissionMode(thread, s);
  if (mode && mode !== 'default') args.push('--permission-mode', mode);
  const model = (thread.model || s.defaultModel || '').trim();
  if (model) args.push('--model', model);
  const extra = s.extraArgs && s.extraArgs.trim() ? parseArgs(s.extraArgs) : [];
  // Merge with a user-supplied --append-system-prompt rather than passing the flag twice.
  let prompt = GUI_PROMPT;
  const i = extra.indexOf('--append-system-prompt');
  if (i >= 0 && i + 1 < extra.length) prompt += '\n\n' + extra.splice(i, 2)[1];
  args.push('--append-system-prompt', prompt, ...extra);
  if (turn.parentSessionId) args.push('--resume', turn.parentSessionId, '--fork-session');
  return args;
}

/**
 * Claude otherwise often lists choices as plain text, which the user can only answer by typing. AskUserQuestion is
 * shown as clickable options (see QuestionView in app.ts).
 */
export const GUI_PROMPT =
  'You are running inside an IDE chat panel. When you offer the user a choice between options and need their pick '
  + 'before you continue (for example two ways to proceed), ask with the AskUserQuestion tool instead of listing the '
  + 'options in your reply: the panel shows its options as buttons. When you stop to ask a yes/no question or '
  + 'whether to go ahead, end your reply with it, phrased as a question (for example "Should I go ahead?"): the '
  + 'panel shows Yes/No or Go ahead buttons for it.';

/** The permission mode a turn of this thread runs in: the thread's own, else the default from the settings. */
export function permissionMode(thread: ChatThread, s: Settings): string {
  return (thread.permissionMode || s.defaultPermissionMode || '').trim();
}

/** Splits a command line like a shell would: whitespace separates, "double" and 'single' quotes group. */
export function parseArgs(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let has = false;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && (line[i + 1] === '"' || line[i + 1] === '\\')) cur += line[++i];
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (/\s/.test(c)) {
      if (has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}
