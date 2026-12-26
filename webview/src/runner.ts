import { buildArgs, permissionMode } from './args';
import {
  ASK_USER_QUESTION, ChatThread, ImageAttachment, PermissionDecision, PermissionRequest, Question, Segment, SegmentKind, Turn, isActive,
  newSegment, parseQuestions, touch, uid,
} from './model';
import type { Settings } from './protocol';

const MAX_RESULT_CHARS = 20_000;
const MAX_STDERR_CHARS = 10_000;

/**
 * What a runner needs from the host: start and kill processes, and write to their stdin. Output comes back through
 * the on* methods.
 */
export interface ProcessHost {
  /** Starts the process, writes `stdin` and keeps stdin open for `write`/`closeStdin`. */
  spawn(procId: string, args: string[], stdin: string): void;
  write(procId: string, data: string): void;
  closeStdin(procId: string): void;
  kill(procId: string): void;
}

/**
 * What the user can answer to a permission request. `allowTurn`: allow it, and every later request of this turn
 * except AskUserQuestion (which always needs the user's answer).
 */
export type PermissionAnswer = 'allow' | 'allowAlways' | 'allowTurn' | 'deny';

/** The user's answer to one AskUserQuestion question: picked option labels, and free text typed into "Other". */
export interface QuestionPick {
  labels: string[];
  /** null (or blank) when "Other" wasn't used. */
  other: string | null;
}

/**
 * One question's answer the way Claude Code reads it: the picked label, or the "Other" text, as a string. Several
 * picks of a multi-select question are joined with ", ", and a pick that itself contains ", " or a quote is written as
 * a JSON string, exactly as Claude Code joins an array answer itself. Returns null when nothing was picked.
 */
export function encodeAnswer(q: Question, pick: QuestionPick): string | null {
  const labels = q.options.map(o => o.label).filter(l => pick.labels.includes(l));
  const other = pick.other?.trim();
  const values = other ? [...labels, other] : labels;
  if (values.length === 0) return null;
  if (!q.multiSelect) return values.length === 1 ? values[0] : null;
  return values.map(v => (v.includes(', ') || v.includes('"') ? JSON.stringify(v) : v)).join(', ');
}

/**
 * The tool input that answers an AskUserQuestion call: the input Claude Code sent, unchanged, plus `answers`
 * (question text → answer) and, for a picked option with a preview, `annotations` (question text → {preview}).
 * Returns null unless every question has an answer.
 */
export function questionAnswerInput(input: Json, picks: QuestionPick[]): Json | null {
  const questions = parseQuestions(input);
  if (!questions || picks.length !== questions.length) return null;
  const answers: Record<string, string> = {};
  const annotations: Record<string, { preview: string }> = {};
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const answer = encodeAnswer(q, picks[i]);
    if (answer == null) return null;
    answers[q.question] = answer;
    const preview = q.multiSelect ? undefined : q.options.find(o => o.label === answer)?.preview;
    if (preview) annotations[q.question] = { preview };
  }
  return { ...input, answers, ...(Object.keys(annotations).length > 0 && { annotations }) };
}

/** Tool result Claude sees when the user denies a call. */
export const DENY_MESSAGE = 'The user denied permission for this tool call.';

type Json = Record<string, any>;

/**
 * Runs one turn of a thread as a headless Claude Code process
 * (`claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`) and
 * translates its event stream into segments. The user message goes to stdin as one stream-json line; stdin stays
 * open so permission requests (`control_request` / `can_use_tool` on stdout) can be answered with
 * `control_response` lines, and is closed once the turn's `result` arrives, which lets the process exit.
 */
export class Runner {
  readonly procId = uid();
  private stderr = '';
  private finished = false;
  private stdinClosed = false;
  /**
   * Set by "Allow all for this reply", or from the start in bypassPermissions mode: tool permission requests of this
   * turn are allowed without asking. Lives on the runner, so it ends with the turn (one runner per turn) and is never
   * saved.
   */
  private allowAll = false;

  constructor(
    private readonly thread: ChatThread,
    readonly turn: Turn,
    private readonly settings: Settings,
    private readonly host: ProcessHost,
    private readonly changed: () => void,
    private readonly onFinished: (r: Runner) => void,
  ) {
    // In bypassPermissions mode the user never wants a permission prompt. Claude Code still asks for a few checks
    // that its bypass mode doesn't waive (e.g. some removals); those are allowed here too, like "Allow all".
    // Questions (AskUserQuestion) are still shown.
    this.allowAll = permissionMode(thread, settings) === 'bypassPermissions';
  }

  start(): void {
    const turn = this.turn;
    turn.status = 'RUNNING';
    turn.startedAt = Date.now();
    turn.activity = 'Starting Claude…';
    this.changed();
    this.host.spawn(this.procId, buildArgs(this.thread, turn, this.settings), userMessageLine(turn.userText, turn.images));
  }

  /** Kills the Claude process and everything it spawned (shell commands, subagents…). */
  cancel(): void {
    // Answer open questions first, so nothing waits on them even if the kill is slow.
    for (const p of this.pendingPermissions()) this.respond(p, 'cancelled', true);
    this.host.kill(this.procId);
    const turn = this.turn;
    if (isActive(turn)) {
      turn.status = 'CANCELLED';
      turn.finishedAt = Date.now();
      turn.activity = null;
      this.closeOpenTools('Cancelled');
      turn.segments.push(newSegment('INFO', 'Cancelled by user.'));
      this.changed();
    }
  }

  /**
   * Answers a pending permission request of this turn. "allowAlways" also sends the permission updates Claude Code
   * suggested (e.g. a rule allowing this command), so it won't ask again. "allowTurn" allows it plus every other
   * tool request until this turn ends, except AskUserQuestion. Returns false if the request isn't pending.
   */
  answerPermission(requestId: string, answer: PermissionAnswer): boolean {
    const p = this.pendingPermissions().find(x => x.requestId === requestId);
    if (!p || !isActive(this.turn)) return false;
    if (answer === 'allowTurn') {
      if (p.toolName === ASK_USER_QUESTION) return false; // a question needs an answer, not a blanket allow
      this.allowAll = true;
      p.allowAll = true;
      this.respond(p, 'allow', false);
      // Requests that arrived in parallel and are still waiting are covered too.
      for (const other of this.pendingPermissions()) {
        if (other.toolName === ASK_USER_QUESTION) continue;
        other.auto = true;
        this.respond(other, 'allow', false);
      }
    } else {
      this.respond(p, answer === 'allowAlways' && !p.suggestions ? 'allow' : answer, false);
    }
    if (!this.pendingPermissions().length) this.turn.activity = answer === 'deny' ? 'Thinking…' : p.toolName + '…';
    this.changed();
    return true;
  }

  /**
   * Answers a pending AskUserQuestion prompt: allows the call with the answers added to its input, which is how
   * Claude Code receives them. `picks` has one entry per question, in order. Returns false if the request isn't a
   * pending question or a question has no answer.
   */
  answerQuestions(requestId: string, picks: QuestionPick[]): boolean {
    const p = this.pendingPermissions().find(x => x.requestId === requestId);
    if (!p || !isActive(this.turn) || p.toolName !== ASK_USER_QUESTION) return false;
    const updatedInput = questionAnswerInput(p.input, picks);
    if (!updatedInput) return false;
    p.answers = updatedInput.answers as Record<string, string>;
    this.respond(p, 'allow', false, updatedInput);
    if (!this.pendingPermissions().length) this.turn.activity = 'Thinking…';
    this.changed();
    return true;
  }

  private pendingPermissions(): PermissionRequest[] {
    const out: PermissionRequest[] = [];
    for (const s of this.turn.segments) if (s.permission && s.permission.decision == null) out.push(s.permission);
    return out;
  }

  /** Records the decision and, unless the process is gone, writes the control_response for it. */
  private respond(p: PermissionRequest, decision: PermissionDecision, interrupt: boolean, updatedInput: Json = p.input): void {
    p.decision = decision;
    this.touchPermission(p);
    let response: Json;
    if (decision === 'allow' || decision === 'allowAlways') {
      response = { behavior: 'allow', updatedInput };
      if (decision === 'allowAlways' && p.suggestions) response.updatedPermissions = p.suggestions;
    } else {
      response = { behavior: 'deny', message: decision === 'deny' ? DENY_MESSAGE : 'The request was cancelled.' };
      if (interrupt) response.interrupt = true;
    }
    if (p.toolUseId) response.toolUseID = p.toolUseId;
    this.sendControlResponse({ subtype: 'success', request_id: p.requestId, response });
  }

  /** Marks unanswered requests as cancelled without answering (the process can't read the answer any more). */
  private expirePermissions(): void {
    for (const p of this.pendingPermissions()) {
      p.decision = 'cancelled';
      this.touchPermission(p);
    }
  }

  private touchPermission(p: PermissionRequest): void {
    const seg = this.turn.segments.find(s => s.permission === p);
    if (seg) touch(seg);
  }

  private sendControlResponse(response: Json): void {
    if (this.stdinClosed || this.finished) return;
    this.host.write(this.procId, JSON.stringify({ type: 'control_response', response }) + '\n');
  }

  private closeStdin(): void {
    if (this.stdinClosed) return;
    this.stdinClosed = true;
    this.host.closeStdin(this.procId);
  }

  // ------------------------------------------------------------------------------------------ process output

  onStdout(line: string): void {
    if (!line.trim()) return;
    let ev: unknown;
    try {
      ev = JSON.parse(line);
    } catch {
      return; // not a JSON event (e.g. a warning printed to stdout)
    }
    if (ev && typeof ev === 'object' && !Array.isArray(ev)) this.handle(ev as Json);
  }

  onStderr(text: string): void {
    if (this.stderr.length < MAX_STDERR_CHARS) this.stderr += text;
  }

  onExit(code: number): void {
    this.stdinClosed = true;
    this.expirePermissions();
    if (isActive(this.turn)) {
      const err = this.stderr.trim();
      this.fail(`Claude exited with code ${code}${err ? ':\n' + err : ''}`);
    }
    this.finish();
  }

  onSpawnError(message: string): void {
    this.stdinClosed = true;
    this.fail(`Could not run Claude CLI: ${message}\nSet the path of the claude executable in the Claude Threads settings.`);
    this.finish();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.onFinished(this);
  }

  private fail(message: string): void {
    const turn = this.turn;
    if (!isActive(turn)) return;
    turn.status = 'ERROR';
    turn.finishedAt = Date.now();
    turn.activity = null;
    this.closeOpenTools('Interrupted');
    turn.segments.push(newSegment('ERROR', message));
    this.thread.unread = true;
    this.changed();
  }

  // ------------------------------------------------------------------------------------------ event handling

  private handle(ev: Json): void {
    const turn = this.turn;
    const type = str(ev, 'type');
    if (type === 'control_request') {
      this.handleControlRequest(ev);
      return;
    }
    if (!isActive(turn)) return;
    const fromSubagent = ev.parent_tool_use_id != null;
    switch (type) {
      case 'control_cancel_request':
        this.handleControlCancel(str(ev, 'request_id'));
        break;
      case 'system': {
        const sub = str(ev, 'subtype');
        if (sub === 'init') {
          turn.sessionId = str(ev, 'session_id') || turn.sessionId;
          turn.activity = 'Thinking…';
        } else if (sub === 'status' && str(ev, 'status') === 'requesting' && !fromSubagent) {
          turn.activity = 'Thinking…';
        }
        break;
      }
      case 'stream_event':
        if (!fromSubagent) this.handleStreamEvent(ev);
        break;
      case 'assistant':
        this.handleAssistant(ev, fromSubagent);
        break;
      case 'user':
        this.handleToolResults(ev);
        break;
      case 'result':
        this.handleResult(ev);
        break;
      default:
        return;
    }
    this.changed();
  }

  /**
   * Claude Code asks the host something and waits for a `control_response` on stdin. `can_use_tool` (a permission
   * prompt) is shown to the user; anything else gets an error answer, so Claude Code falls back instead of waiting.
   */
  private handleControlRequest(ev: Json): void {
    const requestId = str(ev, 'request_id');
    const req = obj(ev, 'request');
    const subtype = str(req, 'subtype');
    if (!requestId) return;
    if (subtype !== 'can_use_tool' || !req) {
      this.sendControlResponse({
        subtype: 'error', request_id: requestId, error: `Claude Threads does not support "${subtype || 'unknown'}" requests`,
      });
      return;
    }
    const turn = this.turn;
    const input = obj(req, 'input') ?? {};
    const toolName = str(req, 'tool_name') || 'Tool';
    const suggestions = Array.isArray(req.permission_suggestions) && req.permission_suggestions.length > 0
      && req.suppress_always_allow_rule !== true ? (req.permission_suggestions as unknown[]) : null;
    const p: PermissionRequest = {
      requestId,
      toolName,
      toolUseId: str(req, 'tool_use_id') || null,
      input,
      reason: stripAnsi(str(req, 'decision_reason') || str(req, 'description')).trim(),
      suggestions,
      decision: null,
    };
    if (!isActive(turn)) {
      this.respond(p, 'cancelled', true);
      return;
    }
    // Replace a request re-sent with the same id rather than showing it twice.
    const existing = turn.segments.find(s => s.permission?.requestId === requestId);
    if (existing?.permission?.decision != null) return;
    if (this.allowAll && toolName !== ASK_USER_QUESTION && !existing) {
      // "Allow all for this reply" is on: answer at once, leaving only a compact trace of the request.
      const seg = newSegment('PERMISSION', `Auto-allowed: ${toolName}${summarizeInput(input)}`);
      p.auto = true;
      seg.toolName = toolName;
      seg.toolId = p.toolUseId;
      seg.permission = p;
      seg.complete = true;
      turn.segments.push(seg);
      this.respond(p, 'allow', false);
      if (!this.pendingPermissions().length) turn.activity = toolName + '…';
      this.changed();
      return;
    }
    const seg = existing ?? newSegment('PERMISSION');
    const questions = toolName === ASK_USER_QUESTION ? parseQuestions(input) : null;
    seg.text = questions
      ? `Claude asked: ${questions.map(q => q.question).join(' / ')}`
      : `Permission requested: ${toolName}${summarizeInput(input)}`;
    seg.toolName = toolName;
    seg.toolId = p.toolUseId;
    seg.permission = p;
    seg.complete = true;
    touch(seg);
    if (!existing) turn.segments.push(seg);
    turn.activity = questions ? 'Waiting for your answer' : `Waiting for permission: ${toolName}`;
    this.thread.unread = true;
    this.changed();
  }

  /** Claude Code withdrew a question (e.g. a rule or mode change answered it); stop offering the buttons. */
  private handleControlCancel(requestId: string): void {
    const p = this.pendingPermissions().find(x => x.requestId === requestId);
    if (!p) return;
    p.decision = 'cancelled';
    this.touchPermission(p);
    if (!this.pendingPermissions().length) this.turn.activity = 'Thinking…';
  }

  private handleStreamEvent(ev: Json): void {
    const e = obj(ev, 'event');
    if (!e) return;
    const turn = this.turn;
    const msgId = str(ev, 'api_message_id') || null;
    const index = typeof e.index === 'number' ? e.index : -1;
    switch (str(e, 'type')) {
      case 'content_block_start': {
        const block = obj(e, 'content_block');
        if (!block) return;
        let seg: Segment;
        switch (str(block, 'type')) {
          case 'text':
            seg = newSegment('TEXT');
            break;
          case 'thinking':
            seg = newSegment('THINKING');
            turn.activity = 'Thinking…';
            break;
          case 'tool_use':
          case 'server_tool_use':
            seg = newSegment('TOOL');
            seg.toolId = str(block, 'id') || null;
            seg.toolName = str(block, 'name');
            turn.activity = seg.toolName + '…';
            break;
          default:
            return;
        }
        seg.messageId = msgId;
        seg.blockIndex = index;
        turn.segments.push(seg);
        break;
      }
      case 'content_block_delta': {
        const seg = this.findBlock(msgId, index);
        const d = obj(e, 'delta');
        if (!seg || !d || seg.complete) return;
        switch (str(d, 'type')) {
          case 'text_delta':
            seg.text += str(d, 'text');
            turn.activity = 'Writing…';
            break;
          case 'thinking_delta':
            seg.text += str(d, 'thinking');
            break;
          case 'input_json_delta':
            seg.toolInput += str(d, 'partial_json');
            break;
          default:
            return;
        }
        touch(seg);
        break;
      }
    }
  }

  private handleAssistant(ev: Json, fromSubagent: boolean): void {
    const msg = obj(ev, 'message');
    const content = msg && Array.isArray(msg.content) ? (msg.content as unknown[]) : null;
    if (!msg || !content) return;
    const turn = this.turn;
    if (fromSubagent) {
      // Don't clutter the main thread with subagent internals; just surface what it's doing.
      for (const b of content) {
        if (isObj(b) && str(b, 'type') === 'tool_use') {
          turn.activity = 'Subagent → ' + str(b, 'name') + summarizeInput(obj(b, 'input'));
        }
      }
      return;
    }
    const msgId = str(msg, 'id') || null;
    for (const b of content) {
      if (!isObj(b)) continue;
      switch (str(b, 'type')) {
        case 'text':
          this.completeText('TEXT', msgId, str(b, 'text'));
          break;
        case 'thinking':
          this.completeText('THINKING', msgId, str(b, 'thinking'));
          break;
        case 'tool_use':
        case 'server_tool_use': {
          const id = str(b, 'id') || null;
          let seg = this.findTool(id);
          if (!seg) {
            seg = newSegment('TOOL');
            seg.toolId = id;
            seg.messageId = msgId;
            turn.segments.push(seg);
          }
          seg.toolName = str(b, 'name');
          const input = obj(b, 'input');
          seg.toolInput = input ? JSON.stringify(input, null, 2) : '';
          seg.text = summarizeInput(input);
          seg.complete = true;
          touch(seg);
          turn.activity = seg.toolName + seg.text;
          break;
        }
      }
    }
  }

  private completeText(kind: SegmentKind, msgId: string | null, text: string): void {
    let seg = this.turn.segments.find(s => s.kind === kind && !s.complete && msgId != null && s.messageId === msgId);
    if (!seg) {
      if (!text.trim()) return;
      seg = newSegment(kind);
      seg.messageId = msgId;
      this.turn.segments.push(seg);
    }
    seg.text = text;
    seg.complete = true;
    touch(seg);
  }

  private handleToolResults(ev: Json): void {
    const msg = obj(ev, 'message');
    if (!msg || !Array.isArray(msg.content)) return;
    for (const b of msg.content as unknown[]) {
      if (!isObj(b) || str(b, 'type') !== 'tool_result') continue;
      const seg = this.findTool(str(b, 'tool_use_id') || null);
      if (!seg) continue;
      seg.toolResult = truncate(flattenContent(b.content), MAX_RESULT_CHARS);
      seg.toolError = b.is_error === true;
      touch(seg);
      this.turn.activity = 'Thinking…';
    }
  }

  private handleResult(ev: Json): void {
    const turn = this.turn;
    // The turn is over: with stdin closed, Claude Code exits instead of waiting for another message.
    this.expirePermissions();
    this.closeStdin();
    if (typeof ev.total_cost_usd === 'number') turn.costUsd = ev.total_cost_usd;
    const sid = str(ev, 'session_id');
    if (sid) turn.sessionId = sid;
    turn.finishedAt = Date.now();
    turn.activity = null;
    // Calls the user denied in a prompt are already visible as "Denied"; only explain the other denials.
    const askedIds = new Set(turn.segments.map(s => s.permission?.toolUseId).filter(Boolean));
    const askedNames = new Set(turn.segments.filter(s => s.permission && !s.permission.toolUseId).map(s => s.permission!.toolName));
    const denials = (Array.isArray(ev.permission_denials) ? (ev.permission_denials as unknown[]) : []).filter(isObj)
      .filter(d => {
        const id = str(d, 'tool_use_id');
        return id ? !askedIds.has(id) : !askedNames.has(str(d, 'tool_name'));
      });
    if (denials.length > 0) {
      const names = [...new Set(denials.map(d => str(d, 'tool_name')))];
      turn.segments.push(newSegment('INFO', `Permission denied for: ${names.join(', ')}. Switch the thread's permission mode `
        + '(e.g. "acceptEdits" or "bypassPermissions") and edit/resend to allow it.'));
    }
    this.closeOpenTools('No result');
    if (ev.is_error === true) {
      turn.status = 'ERROR';
      const result = str(ev, 'result');
      turn.segments.push(newSegment('ERROR', result || `Claude reported an error (${str(ev, 'subtype')})`));
    } else {
      turn.status = 'DONE';
    }
    this.thread.unread = true;
  }

  private closeOpenTools(why: string): void {
    for (const s of this.turn.segments) {
      if (s.kind === 'TOOL' && s.toolResult == null) {
        s.toolResult = why;
        s.toolError = true;
        touch(s);
      }
      if (!s.complete) {
        s.complete = true;
        touch(s);
      }
    }
  }

  private findBlock(msgId: string | null, index: number): Segment | undefined {
    if (msgId == null) return undefined;
    const segs = this.turn.segments;
    for (let i = segs.length - 1; i >= 0; i--) {
      if (segs[i].blockIndex === index && segs[i].messageId === msgId) return segs[i];
    }
    return undefined;
  }

  private findTool(id: string | null): Segment | undefined {
    if (id == null) return undefined;
    return this.turn.segments.find(s => s.kind === 'TOOL' && s.toolId === id);
  }
}

// ------------------------------------------------------------------------------------------------ helpers

const SUMMARY_KEYS = ['command', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'description', 'prompt', 'path'];

/** A one-line description of a tool call, e.g. ": npm test" for Bash. */
export function summarizeInput(input: Json | null): string {
  if (!input) return '';
  for (const key of SUMMARY_KEYS) {
    const v = input[key];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      return ': ' + truncate(String(v).replace(/\n/g, ' ').trim(), 120);
    }
  }
  return '';
}

/** The user message as a stream-json input line. `origin` marks it as typed by a person. */
export function userMessageLine(text: string, images: ImageAttachment[] = []): string {
  const sendable = images.filter(i => i.data);
  // Plain string content when there are no images, as before; otherwise image blocks followed by the text.
  const content = sendable.length === 0 ? text : [
    ...sendable.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })),
    ...(text.trim() ? [{ type: 'text', text }] : []),
  ];
  return JSON.stringify({
    type: 'user',
    message: { role: 'user', content },
    parent_tool_use_id: null,
    session_id: '',
    origin: { kind: 'human' },
  }) + '\n';
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, '');
}

function flattenContent(c: unknown): string {
  if (c == null) return '';
  if (typeof c === 'string' || typeof c === 'number' || typeof c === 'boolean') return String(c);
  if (Array.isArray(c)) {
    let sb = '';
    for (const e of c) {
      if (isObj(e)) {
        if (e.text != null) sb += String(e.text);
        else if (str(e, 'type') === 'image') sb += '[image]';
      } else if (e != null) {
        sb += String(e);
      }
      sb += '\n';
    }
    return sb.trim();
  }
  return JSON.stringify(c);
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.substring(0, max) + '…' : s;
}

function isObj(v: unknown): v is Json {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(o: Json | null | undefined, key: string): string {
  const v = o?.[key];
  return typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}

function obj(o: Json | null | undefined, key: string): Json | null {
  const v = o?.[key];
  return isObj(v) ? v : null;
}
