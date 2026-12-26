import {
  ChatThread, ImageAttachment, Turn, continuationSessionId, deserialize, isRunning, makeTitle, newThread, newTurn, serialize,
} from './model';
import { DEFAULT_SETTINGS, HostMessage, PERMISSION_MODES, PickedPermissionMode, Settings, WebviewMessage } from './protocol';
import { PermissionAnswer, ProcessHost, QuestionPick, Runner } from './runner';

const SAVE_DELAY_MS = 1000;

/** Owns all threads of a project, starts/cancels their Claude processes and persists them through the host. */
export class ThreadStore {
  threads: ChatThread[] = [];
  settings: Settings = { ...DEFAULT_SETTINGS };
  private picked: PickedPermissionMode | null = null;
  private readonly byThread = new Map<string, Runner>();
  private readonly byProc = new Map<string, Runner>();
  private readonly listeners = new Set<() => void>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly post: (m: WebviewMessage) => void) {}

  load(json: string | null, pickedMode: string | null = null): void {
    this.threads = deserialize(json);
    try {
      const p = JSON.parse(pickedMode || 'null') as PickedPermissionMode | null;
      this.picked = p && PERMISSION_MODES.includes(p.mode) ? p : null;
    } catch {
      this.picked = null;
    }
    this.changed(false);
  }

  /** Permission mode for new threads: the one last picked in this project, else the default from the settings. */
  newThreadPermissionMode(): string {
    const def = this.settings.defaultPermissionMode;
    return this.picked && this.picked.over === def ? this.picked.mode : def;
  }

  /** The user picked a permission mode: use it for this thread (if any) and for this project's new threads. */
  pickPermissionMode(t: ChatThread | null, mode: string): void {
    if (t) t.permissionMode = mode;
    this.picked = { mode, over: this.settings.defaultPermissionMode };
    this.post({ type: 'savePermissionMode', json: JSON.stringify(this.picked) });
    this.changed();
  }

  onChange(l: () => void): void {
    this.listeners.add(l);
  }

  /** Routes process output from the host to the runner that owns the process. */
  handleHostMessage(m: HostMessage): void {
    switch (m.type) {
      case 'stdout':
        this.byProc.get(m.procId)?.onStdout(m.line);
        break;
      case 'stderr':
        this.byProc.get(m.procId)?.onStderr(m.text);
        break;
      case 'exit':
        this.byProc.get(m.procId)?.onExit(m.code);
        break;
      case 'spawnError':
        this.byProc.get(m.procId)?.onSpawnError(m.message);
        break;
    }
  }

  newThread(): ChatThread {
    const t = newThread(this.settings.defaultModel, this.newThreadPermissionMode());
    this.threads.unshift(t);
    this.changed();
    return t;
  }

  deleteThread(t: ChatThread): void {
    this.cancel(t);
    this.threads = this.threads.filter(x => x !== t);
    this.changed();
  }

  runningCount(): number {
    return this.byThread.size;
  }

  /** Appends a message to the thread and starts Claude on it. */
  send(t: ChatThread, text: string, images: ImageAttachment[] = []): void {
    images = images.filter(i => i.data);
    if ((!text.trim() && images.length === 0) || isRunning(t)) return;
    if (t.turns.length === 0) t.title = makeTitle(text.trim() ? text : images.length === 1 ? 'Image' : `${images.length} images`);
    const turn = newTurn(text.trim(), continuationSessionId(t), images);
    t.turns.push(turn);
    this.start(t, turn);
  }

  /**
   * Replaces message `turnIndex` with new text, discards it and every later turn, and re-runs from the session
   * state that existed right before that message was originally sent.
   */
  editAndResend(t: ChatThread, turnIndex: number, newText: string): void {
    if (turnIndex < 0 || turnIndex >= t.turns.length) return;
    // The message's images are sent again, if they are still in memory (see ImageAttachment.data).
    const images = t.turns[turnIndex].images.filter(i => i.data);
    if (!newText.trim() && images.length === 0) return;
    this.cancel(t);
    const parent = t.turns[turnIndex].parentSessionId;
    t.turns.length = turnIndex;
    if (turnIndex === 0) t.title = makeTitle(newText);
    const turn = newTurn(newText.trim(), parent, images);
    t.turns.push(turn);
    this.start(t, turn);
  }

  cancel(t: ChatThread): void {
    const r = this.byThread.get(t.id);
    this.byThread.delete(t.id);
    r?.cancel();
    this.changed();
  }

  cancelAll(): void {
    for (const t of [...this.threads]) this.cancel(t);
  }

  /** Answers a permission request Claude is waiting on in this thread's running turn. */
  answerPermission(t: ChatThread, requestId: string, answer: PermissionAnswer): void {
    this.byThread.get(t.id)?.answerPermission(requestId, answer);
  }

  /** Answers an AskUserQuestion prompt (one pick per question); Skip is `answerPermission(…, 'deny')`. */
  answerQuestions(t: ChatThread, requestId: string, picks: QuestionPick[]): boolean {
    return this.byThread.get(t.id)?.answerQuestions(requestId, picks) ?? false;
  }

  private start(t: ChatThread, turn: Turn): void {
    const processes: ProcessHost = {
      spawn: (procId, args, stdin) => this.post({ type: 'spawn', procId, args, stdin, keepStdinOpen: true }),
      write: (procId, data) => this.post({ type: 'writeStdin', procId, data }),
      closeStdin: procId => this.post({ type: 'closeStdin', procId }),
      kill: procId => this.post({ type: 'kill', procId }),
    };
    const runner = new Runner(t, turn, this.settings, processes,
      () => this.changed(),
      r => {
        this.byProc.delete(r.procId);
        if (this.byThread.get(t.id) === r) this.byThread.delete(t.id);
        this.post({ type: 'turnFinished' });
        this.changed();
        this.saveNow();
      });
    this.byThread.set(t.id, runner);
    this.byProc.set(runner.procId, runner);
    runner.start();
  }

  // ------------------------------------------------------------------------------------------ change + save

  /** Call after changing a thread directly (e.g. its model), so views refresh and the change is saved. */
  markChanged(): void {
    this.changed();
  }

  private changed(save = true): void {
    for (const l of this.listeners) l();
    if (save && !this.saveTimer) {
      this.saveTimer = setTimeout(() => this.saveNow(), SAVE_DELAY_MS);
    }
  }

  saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.post({ type: 'saveState', json: serialize(this.threads) });
  }
}
