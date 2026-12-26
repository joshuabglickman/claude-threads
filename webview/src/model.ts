// Thread / turn / segment model. Field names match the JSON the original Java plugin persisted, so threads
// saved by older IntelliJ versions of the plugin still load.

export type SegmentKind = 'TEXT' | 'THINKING' | 'TOOL' | 'INFO' | 'ERROR' | 'PERMISSION';
export type TurnStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'ERROR' | 'CANCELLED' | 'INTERRUPTED';

/**
 * How a permission request ended. `cancelled`: nobody answered (the turn was stopped, the process ended, or
 * Claude Code withdrew the question).
 */
export type PermissionDecision = 'allow' | 'allowAlways' | 'deny' | 'cancelled';

/** Claude Code asking whether it may run a tool call (a `can_use_tool` control request). */
export interface PermissionRequest {
  /** request_id of the control request; the answer must carry it. */
  requestId: string;
  toolName: string;
  toolUseId: string | null;
  /** The tool input as Claude Code sent it; sent back unchanged when allowed. */
  input: Record<string, unknown>;
  /** Why Claude Code asks, when it says (e.g. a safety check's warning). */
  reason: string;
  /** Permission updates Claude Code offers for "always allow"; null when it offers none. */
  suggestions: unknown[] | null;
  /** null while waiting for the user. */
  decision: PermissionDecision | null;
  /**
   * AskUserQuestion only: what the user answered, keyed by question text, as sent to Claude Code (several picks of
   * a multi-select question are joined with ", "). null until answered.
   */
  answers?: Record<string, string> | null;
  /** True on the request where the user chose "Allow all for this reply". */
  allowAll?: boolean;
  /** True when this request was allowed without asking, because the user chose "Allow all for this reply" earlier. */
  auto?: boolean;
}

/** Name of Claude Code's multiple-choice question tool; its permission prompt is where the user answers. */
export const ASK_USER_QUESTION = 'AskUserQuestion';

export interface QuestionOption {
  label: string;
  description: string;
  /** Optional Markdown shown when the option is focused or picked (mockups, code). */
  preview?: string;
}

/** One question of an AskUserQuestion call. */
export interface Question {
  question: string;
  /** Short chip text, e.g. "Auth method". */
  header: string;
  multiSelect: boolean;
  options: QuestionOption[];
}

/** The questions of an AskUserQuestion input, or null if it doesn't look like one (then a plain prompt is shown). */
export function parseQuestions(input: Record<string, unknown>): Question[] | null {
  const raw = input.questions;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: Question[] = [];
  for (const q of raw) {
    if (!q || typeof q !== 'object') return null;
    const r = q as Record<string, unknown>;
    if (typeof r.question !== 'string' || !Array.isArray(r.options)) return null;
    const options: QuestionOption[] = [];
    for (const o of r.options) {
      if (!o || typeof o !== 'object') return null;
      const ro = o as Record<string, unknown>;
      if (typeof ro.label !== 'string') return null;
      const opt: QuestionOption = { label: ro.label, description: str(ro.description) };
      if (typeof ro.preview === 'string' && ro.preview.trim()) opt.preview = ro.preview;
      options.push(opt);
    }
    out.push({ question: r.question, header: str(r.header), multiSelect: r.multiSelect === true, options });
  }
  return out;
}

/** One visible piece of an assistant response: text, thinking, a tool call, a permission request, or a status note. */
export interface Segment {
  kind: SegmentKind;
  text: string;
  /** API message id this segment came from (used to reconcile streamed and final blocks). */
  messageId: string | null;
  blockIndex: number;
  /** True once the complete block arrived (streamed text is replaced by the final text). */
  complete: boolean;
  toolId: string | null;
  toolName: string | null;
  toolInput: string;
  toolResult: string | null;
  toolError: boolean;
  /** Set on PERMISSION segments. `text` then holds a one-line description, so older versions show it as a note. */
  permission: PermissionRequest | null;
  /** Bumped on every change so views can cheaply tell whether to re-render. Not persisted. */
  revision: number;
}

/** An image attached to a user message (pasted or dropped into the message box). */
export interface ImageAttachment {
  name: string;
  /** image/png, image/jpeg, image/gif or image/webp. */
  mediaType: string;
  /**
   * Base64 image sent to Claude. Not persisted (it would bloat the IDE's workspace storage), so it is null for
   * messages loaded from an earlier IDE session; Claude's session history still has the image.
   */
  data: string | null;
  /** Small data: URL preview, persisted so the message still shows the picture. */
  thumb: string;
}

/** A user message and everything Claude did in response to it. */
export interface Turn {
  userText: string;
  /** Images sent with the message, in order. */
  images: ImageAttachment[];
  /** Session this turn resumed from (null for the first turn). Editing this turn forks from here again. */
  parentSessionId: string | null;
  /** Session produced by this turn (a fork of the parent), used to continue the conversation. */
  sessionId: string | null;
  segments: Segment[];
  status: TurnStatus;
  startedAt: number;
  finishedAt: number;
  costUsd: number;
  /** What Claude is doing right now, e.g. "Bash: npm test". Not persisted. */
  activity: string | null;
}

/** One conversation. Each thread runs its own Claude Code process, so threads work in parallel. */
export interface ChatThread {
  id: string;
  title: string;
  turns: Turn[];
  model: string;
  permissionMode: string;
  createdAt: number;
  /** True when the thread has news the user hasn't looked at. */
  unread: boolean;
}

export function newSegment(kind: SegmentKind, text = ''): Segment {
  return {
    kind, text, messageId: null, blockIndex: -1, complete: false,
    toolId: null, toolName: null, toolInput: '', toolResult: null, toolError: false, permission: null, revision: 0,
  };
}

export function touch(s: Segment): void {
  s.revision++;
}

export function newTurn(userText: string, parentSessionId: string | null, images: ImageAttachment[] = []): Turn {
  return {
    userText, images, parentSessionId, sessionId: null, segments: [], status: 'QUEUED',
    startedAt: 0, finishedAt: 0, costUsd: 0, activity: null,
  };
}

export function newThread(model: string, permissionMode: string): ChatThread {
  return { id: uid(), title: 'New thread', turns: [], model, permissionMode, createdAt: Date.now(), unread: false };
}

export const isActive = (t: Turn): boolean => t.status === 'RUNNING' || t.status === 'QUEUED';
export const lastTurn = (t: ChatThread): Turn | undefined => t.turns[t.turns.length - 1];
export const isRunning = (t: ChatThread): boolean => {
  const last = lastTurn(t);
  return !!last && isActive(last);
};

/** Session the next message should continue from. */
export function continuationSessionId(t: ChatThread): string | null {
  const last = lastTurn(t);
  if (!last) return null;
  return last.sessionId ?? last.parentSessionId;
}

/** Which one-click answers fit how a reply ends: "Go ahead" / "No", "Yes" / "No", or none. */
export type QuickReplies = 'proceed' | 'yesno' | null;

/** Asking for the go-ahead: "Should I go ahead?", "Want me to fix it?", "Ready to proceed?". */
const PROCEED = /\b(should|shall|can|may) (I|we)\b|\bwant me to\b|\b(would|do) you (like|want) me to\b|\bgo[- ]ahead\b|\bproceed\b|\b(ok|okay|fine) (to|if I|for me to)\b|\bready for me to\b|\bgreen light\b/i;
/** A question answered with yes or no starts with an auxiliary verb ("Is it…", "Do you…", "Sound good?"). */
const YES_NO = /^(is|are|was|were|am|do|does|did|can|could|would|will|should|shall|have|has|had|may|might|must|want|ok|okay|sound|sounds|look|looks|good|happy|ready|any objections?)\b/i;
/** Inviting the go-ahead without a question mark: "Let me know if you want me to proceed." */
const INVITE = /\b(let me know|tell me|just say|say the word|give me the|waiting (for|on) your|once you|when you're ready)\b/i;
const INVITE_ACTION = /\b(go[- ]ahead|proceed|green light|the word|(like|want) me to|confirm|approve)\b/i;
/** Invitations too open-ended for a "Go ahead": "Let me know if you'd like me to change anything else." */
const OPEN_ENDED = /\b(any|anything|else|other|questions?|more|which|what)\b/i;

/**
 * Whether a reply ends by asking something a button can answer, so the UI can offer it. The question has to be the
 * last one, near the end: what follows it may be a short note ("Should I deploy? It takes a few minutes."), not an
 * answer to it ("Should I retry? No, it already passed.") or another paragraph of content.
 */
export function quickReplies(reply: string): QuickReplies {
  const text = reply.trim().replace(/[*_\x60\s]+$/, '');
  if (!text) return null;
  const q = text.lastIndexOf('?');
  if (q >= 0) {
    const after = text.slice(q + 1).trim();
    const shortNote = after.length <= 240 && !/\n\s*\n/.test(after) && !/^(yes|no|nope|not)\b/i.test(after);
    if (shortNote) {
      // The question: back to the start of its sentence or line.
      const question = (text.slice(0, q).split(/\n|[.!?:](?:\s|$)/).pop() ?? '')
        .replace(/^[\s*_>#-]+/, '').replace(/^(so|and|also|then|now|otherwise),?\s+/i, '').trim();
      // "A or B?" is a choice, not yes or no ("…, or not?" still is).
      if (/\bor\b(?! not\b)/i.test(question)) return null;
      if (PROCEED.test(question)) return 'proceed';
      if (YES_NO.test(question)) return 'yesno';
      return null;
    }
  }
  const last = text.split(/\n|[.!](?:\s|$)/).filter(s => s.trim()).pop() ?? '';
  if (INVITE.test(last) && INVITE_ACTION.test(last) && !OPEN_ENDED.test(last)) return 'proceed';
  return null;
}

export function makeTitle(text: string): string {
  const first = text.trim().split(/\r?\n/)[0] || 'New thread';
  return first.length > 60 ? first.substring(0, 57) + '…' : first;
}

/** Random id that doesn't need a secure context (crypto.randomUUID does). */
export function uid(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---------------------------------------------------------------------------------------------- persistence

const TRANSIENT = new Set(['revision', 'activity']);

export function serialize(threads: ChatThread[]): string {
  return JSON.stringify(threads, function (this: unknown, k, v) {
    if (TRANSIENT.has(k)) return undefined;
    // A turn's images keep only their name, type and thumbnail (see ImageAttachment.data).
    if (k === 'images' && this && typeof this === 'object' && 'userText' in this && Array.isArray(v)) {
      return (v as ImageAttachment[]).map(i => ({ name: i.name, mediaType: i.mediaType, thumb: i.thumb }));
    }
    return v;
  });
}

/** Parses saved threads; turns that were still running when the IDE closed are marked interrupted. */
export function deserialize(json: string | null | undefined): ChatThread[] {
  if (!json) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: ChatThread[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const t: ChatThread = {
      ...newThread(str(r.model), str(r.permissionMode) || 'acceptEdits'),
      id: str(r.id) || uid(),
      title: str(r.title) || 'New thread',
      createdAt: num(r.createdAt) || Date.now(),
      unread: !!r.unread,
      turns: [],
    };
    for (const rt of Array.isArray(r.turns) ? r.turns : []) {
      if (!rt || typeof rt !== 'object') continue;
      const turn: Turn = {
        ...newTurn(str(rt.userText), strOrNull(rt.parentSessionId)),
        sessionId: strOrNull(rt.sessionId),
        status: (str(rt.status) || 'DONE') as TurnStatus,
        startedAt: num(rt.startedAt),
        finishedAt: num(rt.finishedAt),
        costUsd: num(rt.costUsd),
        images: loadImages(rt.images),
      };
      for (const rs of Array.isArray(rt.segments) ? rt.segments : []) {
        if (!rs || typeof rs !== 'object') continue;
        turn.segments.push({
          ...newSegment((str(rs.kind) || 'INFO') as SegmentKind, str(rs.text)),
          messageId: strOrNull(rs.messageId),
          blockIndex: typeof rs.blockIndex === 'number' ? rs.blockIndex : -1,
          complete: true,
          toolId: strOrNull(rs.toolId),
          toolName: strOrNull(rs.toolName),
          toolInput: str(rs.toolInput),
          toolResult: strOrNull(rs.toolResult),
          toolError: !!rs.toolError,
          permission: loadPermission(rs.permission),
        });
      }
      if (isActive(turn)) {
        turn.status = 'INTERRUPTED';
        turn.segments.push(newSegment('INFO', 'Interrupted (the IDE or panel was closed).'));
      }
      t.turns.push(turn);
    }
    out.push(t);
  }
  return out;
}

function loadImages(v: unknown): ImageAttachment[] {
  if (!Array.isArray(v)) return [];
  return v.filter(i => i && typeof i === 'object').map(i => ({
    name: str(i.name), mediaType: str(i.mediaType), data: null, thumb: str(i.thumb).startsWith('data:image/') ? str(i.thumb) : '',
  }));
}

const DECISIONS: readonly string[] = ['allow', 'allowAlways', 'deny', 'cancelled'];

/** A saved permission request; one that was never answered can't be answered any more. */
function loadPermission(v: unknown): PermissionRequest | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  const input = p.input && typeof p.input === 'object' && !Array.isArray(p.input) ? (p.input as Record<string, unknown>) : {};
  const decision = str(p.decision);
  let answers: Record<string, string> | null = null;
  if (p.answers && typeof p.answers === 'object' && !Array.isArray(p.answers)) {
    answers = {};
    for (const [k, v] of Object.entries(p.answers)) if (typeof v === 'string') answers[k] = v;
  }
  return {
    answers,
    requestId: str(p.requestId),
    toolName: str(p.toolName),
    toolUseId: strOrNull(p.toolUseId),
    input,
    reason: str(p.reason),
    suggestions: Array.isArray(p.suggestions) ? p.suggestions : null,
    decision: (DECISIONS.includes(decision) ? decision : 'cancelled') as PermissionDecision,
    ...(p.allowAll === true && { allowAll: true }),
    ...(p.auto === true && { auto: true }),
  };
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function strOrNull(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function num(v: unknown): number {
  return typeof v === 'number' && isFinite(v) ? v : 0;
}
