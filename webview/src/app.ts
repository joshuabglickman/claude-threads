import { formatDuration, formatWhen } from './format';
import type { Host } from './host';
import { icons } from './icons';
import { base64ToBlob, prepareImage } from './images';
import { esc, toHtml } from './markdown';
import {
  ASK_USER_QUESTION, ChatThread, ImageAttachment, quickReplies, type QuickReplies, PermissionRequest, Question, QuestionOption, Segment, Turn, isRunning, lastTurn,
  parseQuestions,
} from './model';
import { HostImage, MODELS, PERMISSION_MODES, WebviewMessage } from './protocol';
import type { PermissionAnswer, QuestionPick } from './runner';
import type { ThreadStore } from './store';
import { autoZoom, fontFamilyCss, stepZoom, validFontSize, validZoom } from './zoom';
import { redrawAfterChanges } from './repaint';

const NARROW_WIDTH = 620;

// ------------------------------------------------------------------------------------------------ DOM helpers

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html != null) el.innerHTML = html;
  return el;
}

function iconButton(icon: string, title: string, onClick: (e: MouseEvent) => void, cls = ''): HTMLButtonElement {
  const b = h('button', `icon-btn ${cls}`.trim(), icon);
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}

function setText(el: HTMLElement, s: string): void {
  if (el.textContent !== s) el.textContent = s;
}

const lastHtml = new WeakMap<HTMLElement, string>();
function setHtml(el: HTMLElement, s: string): void {
  if (lastHtml.get(el) !== s) {
    lastHtml.set(el, s);
    el.innerHTML = s;
  }
}

function show(el: HTMLElement, visible: boolean): void {
  el.hidden = !visible;
}

/** Image files in a paste or drop. */
function imageFiles(dt: DataTransfer): File[] {
  const out: File[] = [];
  for (const item of Array.from(dt.items)) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue;
    const f = item.getAsFile();
    if (f) out.push(f);
  }
  return out;
}

function ext(mediaType: string): string {
  return (mediaType.split('/')[1] || 'png').replace('jpeg', 'jpg');
}

/**
 * "Select All" for the IntelliJ host (which runs it for Ctrl+A and its context menu): the focused text field's text,
 * else the conversation, rather than the whole page with its thread list and buttons.
 */
export function selectAllText(): void {
  const a = document.activeElement;
  if (a instanceof HTMLTextAreaElement || (a instanceof HTMLInputElement && /^(text|search|url|email|)$/.test(a.type))) {
    a.select();
    return;
  }
  const messages = document.querySelector('.messages');
  const sel = window.getSelection();
  if (!messages || !sel) return;
  const range = document.createRange();
  range.selectNodeContents(messages);
  sel.removeAllRanges();
  sel.addRange(range);
}

// ------------------------------------------------------------------------------------------------ app

/** The whole panel: thread list on the left (a drawer when narrow), selected conversation on the right. */
export class App {
  private selected: ChatThread | null = null;
  private renderQueued = false;
  private readonly rows = new Map<string, ThreadRow>();
  private turnViews: TurnView[] = [];
  private viewsThread: ChatThread | null = null;

  private readonly sidebar = h('aside', 'sidebar');
  private readonly list = h('div', 'thread-list');
  private readonly listEmpty = h('div', 'list-empty', 'No threads yet');
  private readonly summary = h('div', 'summary');
  private readonly confirmBar = h('div', 'confirm-bar');
  private readonly stopThreadBtn: HTMLButtonElement;
  private readonly stopAllBtn: HTMLButtonElement;
  private readonly deleteBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;
  private readonly runningBadge = h('span', 'badge');
  private readonly title = h('div', 'conv-title');
  private readonly modelInput = h('input', 'model-input');
  private readonly permSelect = h('select', 'perm-select');
  private readonly messages = h('div', 'messages');
  private readonly emptyState = h('div', 'empty-state');
  private readonly input = h('textarea', 'composer-input');
  /** Images attached to the message being written, shown as thumbnails above the message box. */
  private attachments: ImageAttachment[] = [];
  private readonly attachStrip = h('div', 'attachments');
  private readonly composer = h('div', 'composer');
  private readonly sendBtn = h('button', 'btn primary');
  private readonly stopBtn = h('button', 'btn');

  constructor(private readonly root: HTMLElement, private readonly store: ThreadStore, private readonly host: Host,
              pageZoom = 1) {
    this.pageZoom = pageZoom > 0 ? pageZoom : 1;
    // Sidebar: toolbar, thread list, summary.
    const toolbar = h('div', 'toolbar');
    toolbar.append(
      iconButton(icons.plus, 'New thread', () => this.newThread()),
      (this.stopThreadBtn = iconButton(icons.stop, "Stop the selected thread's request", () => {
        if (this.selected) this.store.cancel(this.selected);
      })),
      (this.stopAllBtn = iconButton(icons.stopAll, 'Stop all running threads', () => this.store.cancelAll())),
      (this.deleteBtn = iconButton(icons.trash, 'Delete the selected thread', () => this.confirmDelete())),
      h('span', 'spacer'),
      iconButton(icons.gear, 'Settings', () => this.host.post({ type: 'openSettings' })),
    );
    show(this.confirmBar, false);
    show(this.listEmpty, false);
    this.sidebar.append(toolbar, this.confirmBar, this.list, this.listEmpty, this.summary);

    const splitter = h('div', 'splitter');
    this.initSplitter(splitter);

    // Conversation: header, messages, composer.
    const main = h('main', 'conversation');
    const header = h('header', 'conv-header');
    this.menuBtn = iconButton(icons.menu, 'Threads', () => this.root.classList.toggle('list-open'), 'menu-btn');
    this.menuBtn.append(this.runningBadge);
    const opts = h('div', 'conv-options');
    this.modelInput.setAttribute('list', 'ct-models');
    this.modelInput.placeholder = 'default';
    this.modelInput.title = "Model for this thread (empty = Claude Code's default)";
    this.modelInput.spellcheck = false;
    const datalist = h('datalist');
    datalist.id = 'ct-models';
    for (const m of MODELS) datalist.append(new Option(m, m));
    for (const p of PERMISSION_MODES) this.permSelect.append(new Option(p, p));
    this.permSelect.title = "Permission mode for this thread's next message, and for new threads in this project";
    this.modelInput.addEventListener('input', () => {
      if (this.selected) {
        this.selected.model = this.modelInput.value.trim();
        this.store.markChanged();
      }
    });
    this.permSelect.addEventListener('change', () => this.store.pickPermissionMode(this.selected, this.permSelect.value));
    const modelLabel = h('label', 'opt');
    modelLabel.append(h('span', 'opt-label', 'Model'), this.modelInput, datalist);
    const permLabel = h('label', 'opt');
    permLabel.append(h('span', 'opt-label', 'Permissions'), this.permSelect);
    opts.append(modelLabel, permLabel);
    header.append(this.menuBtn, this.title, opts);

    this.emptyState.innerHTML = `<div class="empty-logo">${icons.logo}</div><div class="empty-title">Claude Threads</div>`
      + '<div>Type a message below to start a new thread.<br>Each thread runs its own Claude in parallel.</div>';

    const composer = this.composer;
    this.input.rows = 3;
    this.input.placeholder = 'Message Claude… (paste or drop images to attach them)';
    this.input.addEventListener('paste', e => this.onPaste(e));
    this.initDrop();
    this.input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.sendInput();
      }
    });
    this.stopBtn.innerHTML = `${icons.stop}<span>Stop</span>`;
    this.stopBtn.addEventListener('click', () => {
      if (this.selected) this.store.cancel(this.selected);
    });
    this.sendBtn.addEventListener('click', () => this.sendInput());
    const actions = h('div', 'composer-actions');
    const zoomKeys = host.kind === 'vscode' ? 'Ctrl+mouse wheel' : 'Ctrl+mouse wheel, Ctrl+Plus/Minus; Ctrl+0 resets';
    actions.append(
      iconButton('A−', `Smaller text (${zoomKeys})`, () => this.zoomBy(-1), 'zoom-out'),
      iconButton('A+', `Larger text (${zoomKeys})`, () => this.zoomBy(1), 'zoom-in'),
    );
    actions.append(h('span', 'hint', 'Enter to send · Shift+Enter for a new line'), h('span', 'spacer'), this.stopBtn, this.sendBtn);
    show(this.attachStrip, false);
    composer.append(this.attachStrip, this.input, actions);
    main.append(header, this.messages, composer);

    const scrim = h('div', 'scrim');
    scrim.addEventListener('click', () => this.root.classList.remove('list-open'));
    this.root.append(this.sidebar, splitter, main, scrim);

    // Links and code-copy buttons inside rendered Markdown.
    this.root.addEventListener('click', e => {
      const target = e.target as HTMLElement;
      const a = target.closest('a');
      if (a) {
        e.preventDefault();
        const href = a.getAttribute('href');
        if (href && /^(https?:|mailto:)/i.test(href)) this.host.post({ type: 'openUrl', url: href });
        return;
      }
      const copy = target.closest('.copy-code');
      if (copy) {
        const code = copy.closest('.code')?.querySelector('pre');
        if (code) this.copy(code.textContent ?? '', copy as HTMLElement);
      }
    });

    this.initZoom();
    if (host.kind === 'intellij') redrawAfterChanges(root, () => host.post({ type: 'redraw' }));

    store.onChange(() => this.scheduleRender());
    // Elapsed times tick while anything runs.
    setInterval(() => {
      if (this.store.runningCount() > 0) this.scheduleRender();
    }, 1000);

    if (store.threads.length > 0) this.select(store.threads[0]);
    this.render();
  }

  // ---------------------------------------------------------------------------------------- actions

  select(t: ChatThread | null): void {
    this.selected = t;
    if (t) t.unread = false;
    this.root.classList.remove('list-open');
    this.render();
    this.scrollToBottom();
  }

  newThread(): void {
    const t = this.store.newThread();
    this.select(t);
    this.input.focus();
  }

  insertText(text: string): void {
    this.input.focus();
    this.input.setRangeText(text, this.input.selectionStart, this.input.selectionEnd, 'end');
  }

  post(m: WebviewMessage): void {
    this.host.post(m);
  }

  copy(text: string, feedbackEl?: HTMLElement): void {
    this.host.post({ type: 'copy', text });
    if (feedbackEl) {
      feedbackEl.classList.add('copied');
      setTimeout(() => feedbackEl.classList.remove('copied'), 1200);
    }
  }

  /** Sends a message to the thread, as if typed (used by quick-reply buttons). */
  reply(t: ChatThread, text: string): void {
    if (isRunning(t)) return;
    this.store.send(t, text);
    this.scrollToBottom();
  }

  editAndResend(t: ChatThread, index: number, text: string): void {
    this.store.editAndResend(t, index, text);
  }

  answerPermission(t: ChatThread, requestId: string, answer: PermissionAnswer): void {
    this.store.answerPermission(t, requestId, answer);
  }

  answerQuestions(t: ChatThread, requestId: string, picks: QuestionPick[]): boolean {
    return this.store.answerQuestions(t, requestId, picks);
  }

  // ------------------------------------------------------------------------------------ image attachments

  /** Attaches images to the message being written. Images that can't be read are skipped. */
  async attachImages(items: { blob: Blob; name: string }[]): Promise<void> {
    const failed: string[] = [];
    for (const { blob, name } of items) {
      try {
        this.attachments.push(await prepareImage(blob, name));
      } catch {
        failed.push(name);
      }
      this.renderAttachments();
    }
    if (failed.length) this.flashNote(`Couldn't read ${failed.join(', ')} as an image.`);
    this.input.focus();
  }

  /** Images read by the host (dropped from the IDE's file tree). */
  attachHostImages(images: HostImage[]): void {
    void this.attachImages(images.map(i => ({ blob: base64ToBlob(i.data, i.mediaType), name: i.name })));
  }

  private renderAttachments(): void {
    this.attachStrip.innerHTML = '';
    this.attachments.forEach((a, i) => {
      const chip = h('div', 'attachment');
      chip.title = a.name;
      const img = h('img');
      img.src = a.thumb;
      img.alt = a.name;
      chip.append(img, iconButton(icons.close, `Remove ${a.name}`, () => {
        this.attachments.splice(i, 1);
        this.renderAttachments();
        this.input.focus();
      }, 'remove'));
      this.attachStrip.append(chip);
    });
    show(this.attachStrip, this.attachments.length > 0);
  }

  /** A short message in the attachment strip, e.g. why a dropped file wasn't attached. */
  private flashNote(text: string): void {
    const note = h('div', 'attach-note');
    note.textContent = text;
    this.composer.insertBefore(note, this.attachStrip);
    setTimeout(() => note.remove(), 5000);
  }

  /** Pasting a screenshot or a copied image attaches it. Text on the clipboard wins (e.g. cells copied from Excel). */
  private onPaste(e: ClipboardEvent): void {
    const dt = e.clipboardData;
    if (!dt || dt.getData('text/plain')) return;
    const files = imageFiles(dt);
    if (files.length === 0) return;
    e.preventDefault();
    void this.attachImages(files.map((f, i) => ({ blob: f, name: f.name && f.name !== 'image.png' ? f.name : `pasted-image${files.length > 1 ? '-' + (i + 1) : ''}.${ext(f.type)}` })));
  }

  /**
   * Files dropped anywhere on the panel: images are attached. Files the page can't read (dragged from the IDE's
   * file tree, which only gives their URIs) are read by the host; it attaches images and inserts the other paths.
   */
  private initDrop(): void {
    const isFileDrag = (e: DragEvent) => {
      const types = Array.from(e.dataTransfer?.types ?? []);
      return types.includes('Files') || types.includes('text/uri-list') || types.includes('application/vnd.code.uri-list');
    };
    let depth = 0;
    const highlight = (on: boolean) => this.composer.classList.toggle('drop-target', on);
    this.root.addEventListener('dragenter', e => {
      if (!isFileDrag(e)) return;
      depth++;
      highlight(true);
    });
    this.root.addEventListener('dragleave', e => {
      if (!isFileDrag(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) highlight(false);
    });
    this.root.addEventListener('dragover', e => {
      if (!isFileDrag(e)) return;
      e.preventDefault(); // allow the drop (and keep the page from navigating to the file)
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    this.root.addEventListener('drop', e => {
      depth = 0;
      highlight(false);
      const dt = e.dataTransfer;
      if (!dt || !isFileDrag(e)) return;
      e.preventDefault();
      const all = Array.from(dt.files);
      const images = all.filter(f => f.type.startsWith('image/'));
      if (images.length) void this.attachImages(images.map(f => ({ blob: f, name: f.name || `image.${ext(f.type)}` })));
      const others = all.filter(f => !f.type.startsWith('image/'));
      if (all.length === 0) {
        const uris = (dt.getData('application/vnd.code.uri-list') || dt.getData('text/uri-list'))
          .split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
        if (uris.length) this.host.post({ type: 'readFiles', uris });
      } else if (others.length) {
        this.flashNote(`Only images can be attached; ${others.map(f => f.name).join(', ')} ${others.length === 1 ? 'was' : 'were'} skipped.`);
      }
    });
  }

  private sendInput(): void {
    const text = this.input.value;
    const images = this.attachments;
    if (!text.trim() && images.length === 0) return;
    let t = this.selected;
    if (!t || isRunning(t)) {
      // Busy thread: start a parallel one rather than blocking the user.
      t = this.store.newThread();
      t.model = this.modelInput.value.trim();
      t.permissionMode = this.permSelect.value;
    }
    this.store.send(t, text, images);
    this.input.value = '';
    this.attachments = [];
    this.renderAttachments();
    if (t !== this.selected) this.select(t);
    this.scrollToBottom();
  }

  private confirmDelete(): void {
    const t = this.selected;
    if (!t) return;
    this.confirmBar.innerHTML = '';
    const yes = h('button', 'btn danger', 'Delete');
    const no = h('button', 'btn', 'Cancel');
    const label = h('span', 'confirm-text');
    label.textContent = `Delete “${t.title}”?`;
    yes.addEventListener('click', () => {
      show(this.confirmBar, false);
      this.store.deleteThread(t);
    });
    no.addEventListener('click', () => show(this.confirmBar, false));
    this.confirmBar.append(label, yes, no);
    show(this.confirmBar, true);
    no.focus();
  }

  // ------------------------------------------------------------------------------------------------ zoom

  /** The zoom in effect, in percent. */
  private zoom = 100;
  /** The factor the page itself is scaled by in CSS: the zoom, unless the host zooms the whole page. */
  private cssZoom = 1;
  /** The browser zoom last asked of IntelliJ, as a factor. */
  private pageZoom = 1;
  private zoomSaveTimer: ReturnType<typeof setTimeout> | null = null;

  private initZoom(): void {
    this.root.addEventListener('wheel', e => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (e.deltaY) this.zoomBy(e.deltaY < 0 ? 1 : -1);
    }, { passive: false });
    // VS Code zooms its whole window with these keys, this panel included.
    if (this.host.kind !== 'vscode') {
      window.addEventListener('keydown', e => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
        if (e.key === '+' || e.key === '=') this.zoomBy(1);
        else if (e.key === '-' || e.key === '_') this.zoomBy(-1);
        else if (e.key === '0') this.setZoom(0);
        else return;
        e.preventDefault();
      });
    }
    // The automatic zoom also changes when the window moves to another screen, which resizes it or its pixel ratio.
    window.addEventListener('resize', () => this.applyAppearance());
    this.applyAppearance();
  }

  private zoomBy(dir: 1 | -1): void {
    this.setZoom(stepZoom(this.zoom, dir));
  }

  private setZoom(zoom: number): void {
    this.store.settings.zoom = zoom;
    this.applyAppearance();
    // Turning the wheel changes it many times; store only where it ends up.
    if (this.zoomSaveTimer) clearTimeout(this.zoomSaveTimer);
    this.zoomSaveTimer = setTimeout(() => {
      this.zoomSaveTimer = null;
      this.host.post({ type: 'setZoom', zoom });
    }, 400);
  }

  /** Applies the font and zoom from the settings, and the layout that depends on how much room that leaves. */
  applyAppearance(): void {
    const atBottom = this.isAtBottom();
    const settings = this.store.settings;
    const size = validFontSize(settings.fontSize);
    document.body.style.fontFamily = fontFamilyCss(settings.fontFamily);
    document.body.style.fontSize = size ? `${size}px` : '';
    // A size the user picked is meant literally, so it isn't enlarged automatically. The browser's own zoom
    // raises the pixel ratio, so divide it out to get the screen's.
    const auto = size ? 100 : autoZoom(Math.max(screen.width, screen.height), window.devicePixelRatio / this.pageZoom,
      parseFloat(getComputedStyle(document.body).fontSize));
    this.zoom = validZoom(settings.zoom) || auto;
    if (this.host.kind === 'intellij') {
      // CSS zoom leaves parts of the panel unpainted in IntelliJ's browser, so it zooms the page instead.
      // That also scales the window size and pointer positions, so nothing else needs to account for it.
      this.cssZoom = 1;
      const factor = this.zoom / 100;
      if (factor !== this.pageZoom) {
        this.pageZoom = factor;
        this.host.post({ type: 'setPageZoom', factor });
      }
    } else {
      this.cssZoom = this.zoom / 100;
    }
    this.root.style.setProperty('--ct-zoom', String(this.cssZoom));
    const narrow = window.innerWidth / this.cssZoom < NARROW_WIDTH;
    this.root.classList.toggle('narrow', narrow);
    if (!narrow) this.root.classList.remove('list-open');
    if (atBottom) this.scrollToBottom();
  }

  private initSplitter(splitter: HTMLElement): void {
    splitter.addEventListener('pointerdown', e => {
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        // The panel fills the window; pointer positions are in window pixels, its styles in zoomed ones.
        const scale = this.cssZoom;
        const w = Math.max(160, Math.min(ev.clientX / scale, (window.innerWidth / scale) * 0.6));
        this.root.style.setProperty('--sidebar-width', `${w}px`);
      };
      const up = () => {
        splitter.removeEventListener('pointermove', move);
        splitter.removeEventListener('pointerup', up);
      };
      splitter.addEventListener('pointermove', move);
      splitter.addEventListener('pointerup', up);
    });
  }

  // ---------------------------------------------------------------------------------------- rendering

  scheduleRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => this.render());
  }

  private render(): void {
    this.renderQueued = false;
    const threads = this.store.threads;
    if (this.selected && !threads.includes(this.selected)) this.selected = threads[0] ?? null;
    if (this.selected?.unread && document.visibilityState === 'visible') this.selected.unread = false;
    this.renderList(threads);
    this.renderConversation();
  }

  private renderList(threads: ChatThread[]): void {
    const seen = new Set<string>();
    let prev: Element | null = null;
    for (const t of threads) {
      seen.add(t.id);
      let row = this.rows.get(t.id);
      if (!row) {
        row = new ThreadRow(t, () => this.select(t), () => this.store.cancel(t));
        this.rows.set(t.id, row);
      }
      row.update(t === this.selected);
      const expected: ChildNode | null = prev ? prev.nextSibling : this.list.firstChild;
      if (expected !== row.el) this.list.insertBefore(row.el, expected);
      prev = row.el;
    }
    for (const [id, row] of this.rows) {
      if (!seen.has(id)) {
        row.el.remove();
        this.rows.delete(id);
      }
    }
    const running = threads.filter(isRunning).length;
    show(this.listEmpty, threads.length === 0);
    setText(this.summary, `${threads.length} thread${threads.length === 1 ? '' : 's'}${running ? `  ·  ${running} running` : ''}`);
    setText(this.runningBadge, running ? String(running) : '');
    this.stopThreadBtn.disabled = !(this.selected && isRunning(this.selected));
    this.stopAllBtn.disabled = running === 0;
    this.deleteBtn.disabled = !this.selected;
  }

  private renderConversation(): void {
    const t = this.selected;
    const atBottom = this.isAtBottom();

    setText(this.title, t ? t.title : 'No thread selected');
    this.title.title = t?.title ?? '';

    if (this.viewsThread !== t) {
      for (const v of this.turnViews) v.root.remove();
      this.turnViews = [];
      this.viewsThread = t;
    }
    if (!t || t.turns.length === 0) {
      for (const v of this.turnViews) v.root.remove();
      this.turnViews = [];
      if (this.emptyState.parentElement !== this.messages) this.messages.append(this.emptyState);
    } else {
      this.emptyState.remove();
      // Drop views whose turns were removed or replaced (after an edit).
      let keep = 0;
      while (keep < this.turnViews.length && keep < t.turns.length && this.turnViews[keep].turn === t.turns[keep]) keep++;
      for (const v of this.turnViews.splice(keep)) v.root.remove();
      for (let i = this.turnViews.length; i < t.turns.length; i++) {
        const v = new TurnView(this, t, t.turns[i], i);
        this.turnViews.push(v);
        this.messages.append(v.root);
      }
      for (const v of this.turnViews) v.sync();
    }

    // Composer and header controls.
    const running = !!t && isRunning(t);
    show(this.stopBtn, running);
    setHtml(this.sendBtn, `${icons.send}<span>${running ? 'Send in new thread' : 'Send'}</span>`);
    this.sendBtn.title = running ? 'This thread is busy; the message will start a new parallel thread' : 'Send (Enter)';
    if (document.activeElement !== this.modelInput) {
      const m = t ? t.model : this.store.settings.defaultModel;
      if (this.modelInput.value !== m) this.modelInput.value = m;
    }
    if (document.activeElement !== this.permSelect) {
      const p = t ? t.permissionMode : this.store.newThreadPermissionMode();
      if (this.permSelect.value !== p) this.permSelect.value = p;
    }

    if (atBottom) this.scrollToBottom();
  }

  private isAtBottom(): boolean {
    const m = this.messages;
    return m.scrollTop + m.clientHeight >= m.scrollHeight - 40;
  }

  private scrollToBottom(): void {
    this.messages.scrollTop = this.messages.scrollHeight;
  }
}

// ------------------------------------------------------------------------------------------------ thread list row

class ThreadRow {
  readonly el = h('div', 'thread-row');
  private readonly icon = h('span', 'row-icon');
  private readonly titleEl = h('div', 'row-title');
  private readonly subtitle = h('div', 'row-subtitle');
  private readonly stop: HTMLButtonElement;

  constructor(private readonly t: ChatThread, onSelect: () => void, onStop: () => void) {
    const text = h('div', 'row-text');
    text.append(this.titleEl, this.subtitle);
    this.stop = iconButton(icons.stop, 'Stop this thread', e => {
      e.stopPropagation();
      onStop();
    }, 'row-stop');
    this.el.append(this.icon, text, this.stop);
    this.el.tabIndex = 0;
    this.el.addEventListener('click', onSelect);
    this.el.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onSelect();
      }
    });
  }

  update(selected: boolean): void {
    const t = this.t;
    const last = lastTurn(t);
    const running = isRunning(t);
    this.el.classList.toggle('selected', selected);
    this.el.classList.toggle('unread', t.unread && !running);
    setText(this.titleEl, t.title);
    this.titleEl.title = t.title;
    show(this.stop, running);
    if (!last) {
      setHtml(this.icon, '');
      setText(this.subtitle, 'Empty');
    } else if (running) {
      setHtml(this.icon, icons.spinner);
      setText(this.subtitle, `${formatDuration(Date.now() - (last.startedAt || Date.now()))}  ·  ${last.activity ?? 'Working…'}`);
    } else {
      setHtml(this.icon, statusIcon(last));
      const n = t.turns.length;
      const parts = [`${n} message${n === 1 ? '' : 's'}`];
      const when = formatWhen(last.finishedAt);
      if (when) parts.push(when);
      if (last.status === 'ERROR') parts.push('failed');
      else if (last.status === 'CANCELLED') parts.push('cancelled');
      setText(this.subtitle, parts.join('  ·  '));
    }
  }
}

function statusIcon(turn: Turn): string {
  switch (turn.status) {
    case 'DONE':
      return `<span class="ok">${icons.check}</span>`;
    case 'ERROR':
      return `<span class="err">${icons.error}</span>`;
    case 'QUEUED':
    case 'RUNNING':
      return icons.spinner;
    default:
      return `<span class="muted">${icons.cancelled}</span>`;
  }
}

// ------------------------------------------------------------------------------------------------ turn

/** One user message (editable) followed by Claude's streamed response and a status footer. */
class TurnView {
  readonly root = h('section', 'turn');
  private readonly userCard = h('div', 'user-card');
  private readonly segs = h('div', 'segments');
  private readonly footer = h('div', 'turn-footer');
  /** "Go ahead" or "Yes" / "No" under the latest reply when it ends by asking for them (see quickReplies). */
  private readonly quickReplies = h('div', 'quick-replies');
  private quickKind: QuickReplies = null;
  private readonly views: SegmentView[] = [];
  private readonly groups: ToolGroupView[] = [];
  private openGroup: ToolGroupView | null = null;

  constructor(private readonly app: App, private readonly thread: ChatThread, readonly turn: Turn, private readonly index: number) {
    show(this.quickReplies, false);
    this.root.append(this.userCard, this.segs, this.quickReplies, this.footer);
    this.showUserMessage();
  }

  private showUserMessage(): void {
    this.userCard.classList.remove('editing');
    this.userCard.innerHTML = '';
    const head = h('div', 'user-head');
    head.append(
      h('span', 'who', 'You'),
      h('span', 'spacer'),
      iconButton(icons.copy, 'Copy message', e => this.app.copy(this.turn.userText, e.currentTarget as HTMLElement)),
      iconButton(icons.edit, 'Edit this message and re-run it (replaces this response and everything after it)', () => this.startEditing()),
    );
    const body = h('div', 'user-text');
    body.textContent = this.turn.userText;
    show(body, !!this.turn.userText);
    this.userCard.append(head, ...this.imageRow(), body);
  }

  /** Thumbnails of the message's images (none if it has none). */
  private imageRow(): HTMLElement[] {
    const images = this.turn.images;
    if (images.length === 0) return [];
    const row = h('div', 'user-images');
    for (const a of images) {
      const img = h('img');
      img.alt = a.name;
      img.title = a.data ? a.name : `${a.name} (from an earlier IDE session: not sent again if you edit this message)`;
      if (a.thumb) img.src = a.thumb;
      row.append(img);
    }
    return [row];
  }

  private startEditing(): void {
    this.userCard.classList.add('editing');
    this.userCard.innerHTML = '';
    const head = h('div', 'user-head');
    head.append(h('span', 'who', 'You'));
    this.userCard.append(head, ...this.imageRow());
    const area = h('textarea', 'edit-input');
    area.value = this.turn.userText;
    area.rows = Math.min(12, Math.max(3, this.turn.userText.split('\n').length + 1));
    const resend = () => {
      if (area.value.trim() || this.turn.images.some(i => i.data)) this.app.editAndResend(this.thread, this.index, area.value);
    };
    area.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        resend();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.showUserMessage();
      }
    });
    const save = h('button', 'btn primary', 'Save &amp; Resend');
    save.addEventListener('click', resend);
    const cancel = h('button', 'btn', 'Cancel');
    cancel.addEventListener('click', () => this.showUserMessage());
    const buttons = h('div', 'edit-actions');
    buttons.append(h('span', 'hint', 'Ctrl+Enter to resend · Esc to cancel'), h('span', 'spacer'), cancel, save);
    this.userCard.append(area, buttons);
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }

  sync(): void {
    const turn = this.turn;
    while (this.views.length < turn.segments.length) {
      const s = turn.segments[this.views.length];
      const v = createSegmentView(this.app, this.thread, s);
      this.views.push(v);
      if (s.kind === 'TOOL' || s.kind === 'THINKING' || isAutoAllowed(s)) {
        // All of a turn's thoughts and tool calls share one collapsed "Thinking…" row,
        // placed where the first one appeared; replies, notes and permission prompts stay visible outside it.
        // Requests auto-allowed by "Allow all for this reply" only leave a one-line trace in there.
        if (!this.openGroup) {
          this.openGroup = new ToolGroupView();
          this.groups.push(this.openGroup);
          this.segs.append(this.openGroup.root);
        }
        this.openGroup.add(v);
      } else {
        this.segs.append(v.root);
      }
    }
    const live = turn.status === 'QUEUED' || turn.status === 'RUNNING';
    // While Claude works, the expandable "Thinking…" row is the only spinner and elapsed time on screen; there is no
    // status line under the reply until the turn ends. Start the row right away so it shows before the first step.
    if (live && !this.openGroup) {
      this.openGroup = new ToolGroupView();
      this.groups.push(this.openGroup);
      this.segs.append(this.openGroup.root);
    }
    for (const v of this.views) v.sync();
    const elapsed = formatDuration(Date.now() - (turn.startedAt || Date.now()));
    // Say what Claude is waiting for (starting up, a permission, a question) instead of "Thinking…".
    const a = turn.activity ?? '';
    const label = /^(Waiting|Starting)/.test(a) ? a : 'Thinking…';
    // The row spins for the whole turn, except while the reply streams in below it (that is progress enough).
    const busy = live && a !== 'Writing…';
    for (const g of this.groups) g.sync(live ? `${label}  ·  ${elapsed}` : null, busy && g === this.openGroup);
    show(this.segs, this.groups.some(g => !g.root.hidden) || this.views.length > 0);
    this.syncFooter(live);
    const reply = turn.segments.filter(s => s.kind === 'TEXT').pop()?.text ?? '';
    this.syncQuickReplies(turn.status === 'DONE' && lastTurn(this.thread) === turn ? quickReplies(reply) : null);
  }

  private syncQuickReplies(kind: QuickReplies): void {
    show(this.quickReplies, kind !== null);
    if (kind === this.quickKind) return;
    this.quickKind = kind;
    const button = (label: string, reply: string, primary: boolean) => {
      const b = h('button', primary ? 'btn primary' : 'btn', label);
      b.title = `Reply "${reply}"`;
      b.addEventListener('click', () => this.app.reply(this.thread, reply));
      return b;
    };
    this.quickReplies.replaceChildren(
      ...(kind === 'proceed' ? [button('Go ahead', 'Go ahead.', true), button('No', 'No.', false)]
        : kind === 'yesno' ? [button('Yes', 'Yes.', true), button('No', 'No.', false)] : []));
  }

  private syncFooter(hidden: boolean): void {
    const turn = this.turn;
    show(this.footer, !hidden);
    if (hidden) return;
    const took = formatDuration(turn.finishedAt - turn.startedAt);
    let text: string;
    switch (turn.status) {
      case 'DONE':
        text = `Done in ${took}`;
        break;
      case 'ERROR':
        text = `Failed after ${took}`;
        break;
      case 'CANCELLED':
        text = `Cancelled after ${took}`;
        break;
      default:
        text = 'Interrupted';
    }
    setHtml(this.footer, `${statusIcon(turn)}<span>${esc(text)}</span>`);
  }
}

// ------------------------------------------------------------------------------------------------ segments

abstract class SegmentView {
  readonly root: HTMLElement;
  private renderedRevision = -1;
  private renderedComplete = false;

  constructor(readonly segment: Segment, root: HTMLElement) {
    this.root = root;
  }

  sync(): void {
    const s = this.segment;
    if (this.renderedRevision === s.revision && this.renderedComplete === s.complete) return;
    this.renderedRevision = s.revision;
    this.renderedComplete = s.complete;
    this.render();
  }

  protected abstract render(): void;
}

function createSegmentView(app: App, thread: ChatThread, s: Segment): SegmentView {
  switch (s.kind) {
    case 'PERMISSION': {
      if (!s.permission) return new NoteView(s, false);
      if (isAutoAllowed(s)) return new AutoAllowedView(s, s.permission);
      const questions = s.permission.toolName === ASK_USER_QUESTION ? parseQuestions(s.permission.input) : null;
      return questions ? new QuestionView(app, thread, s, s.permission, questions) : new PermissionView(app, thread, s, s.permission);
    }
    case 'TEXT':
      return new TextView(app, s);
    case 'THINKING':
      return new ThinkingView(s);
    case 'TOOL':
      return new ToolView(app, s);
    case 'ERROR':
      return new NoteView(s, true);
    default:
      return new NoteView(s, false);
  }
}

/** A permission request answered by "Allow all for this reply" without asking (never a question). */
function isAutoAllowed(s: Segment): boolean {
  return s.kind === 'PERMISSION' && !!s.permission?.auto && s.permission.toolName !== ASK_USER_QUESTION;
}

/** The trace an auto-allowed request leaves inside the "Thinking…" group: one muted line, no buttons. */
class AutoAllowedView extends SegmentView {
  constructor(s: Segment, private readonly p: PermissionRequest) {
    super(s, h('div', 'auto-allowed'));
  }

  protected render(): void {
    const detail = permissionDetail(this.p.input).replace(/\s+/g, ' ').trim();
    this.root.title = 'Allowed automatically (Allow all for this reply)';
    this.root.innerHTML = `<span class="ok">${icons.shield}</span><span>Auto-allowed <span class="tool-name">`
      + `${esc(this.p.toolName)}</span>${detail ? ` <span class="tool-summary">${esc(truncateText(detail, 120))}</span>` : ''}</span>`;
  }
}

/** A reply from Claude, rendered as Markdown, with a copy button (raw Markdown) shown on hover once it's complete. */
class TextView extends SegmentView {
  private readonly body = h('div', 'md');
  private readonly copyBtn: HTMLButtonElement;

  constructor(app: App, s: Segment) {
    super(s, h('div', 'reply'));
    this.copyBtn = iconButton(icons.copy, 'Copy reply (Markdown)', e => app.copy(this.segment.text, e.currentTarget as HTMLElement), 'reply-copy');
    this.root.append(this.body, this.copyBtn);
  }

  protected render(): void {
    this.body.innerHTML = toHtml(this.segment.text) + (this.segment.complete ? '' : '<span class="caret"></span>');
    show(this.copyBtn, this.segment.complete && !!this.segment.text.trim());
  }
}

class NoteView extends SegmentView {
  constructor(s: Segment, error: boolean) {
    super(s, h('div', error ? 'note error' : 'note'));
  }

  protected render(): void {
    setText(this.root, this.segment.text);
  }
}

/** Keys whose value best shows what a tool call will do, in order of preference. */
const PERMISSION_DETAIL_KEYS = ['command', 'file_path', 'notebook_path', 'path', 'url', 'pattern', 'query', 'prompt', 'description'];
const MAX_DETAIL_CHARS = 2000;

/**
 * Claude Code asking whether it may run a tool call. Always visible (never inside the collapsed "Thinking…" group):
 * Claude is blocked until the user answers. Once answered, the buttons give way to a short note.
 */
class PermissionView extends SegmentView {
  private showInput = false;

  constructor(private readonly app: App, private readonly thread: ChatThread, s: Segment, private readonly p: PermissionRequest) {
    super(s, h('div', 'card permission'));
  }

  protected render(): void {
    const p = this.p;
    const root = this.root;
    const pending = p.decision == null;
    root.className = `card permission ${pending ? 'pending' : p.decision}`;
    root.innerHTML = '';

    const head = h('div', 'perm-head');
    const title = h('span', 'perm-title');
    title.innerHTML = pending
      ? `Allow <span class="tool-name">${esc(p.toolName)}</span>?`
      : `<span class="tool-name">${esc(p.toolName)}</span>`;
    head.append(h('span', 'card-icon', icons.shield), title);
    const toggle = h('a', 'action-link', this.showInput ? 'Hide input' : 'Show input');
    toggle.addEventListener('click', e => {
      e.preventDefault();
      this.showInput = !this.showInput;
      this.render();
    });
    head.append(h('span', 'spacer'), toggle);
    root.append(head);

    const detail = permissionDetail(p.input);
    if (detail && !this.showInput) {
      const pre = h('pre', 'perm-detail');
      pre.textContent = detail;
      root.append(pre);
    }
    if (this.showInput) {
      const pre = h('pre', 'perm-detail');
      pre.textContent = truncateText(JSON.stringify(p.input, null, 2), MAX_DETAIL_CHARS * 5);
      root.append(pre);
    }
    if (p.reason && pending) {
      const reason = h('div', 'perm-reason');
      reason.textContent = p.reason;
      root.append(reason);
    }

    if (pending) {
      const actions = h('div', 'perm-actions');
      const answer = (a: PermissionAnswer) => {
        for (const b of actions.querySelectorAll('button')) b.disabled = true;
        this.app.answerPermission(this.thread, p.requestId, a);
      };
      const allow = h('button', 'btn primary', 'Allow');
      allow.addEventListener('click', () => answer('allow'));
      actions.append(allow);
      if (p.suggestions) {
        const always = h('button', 'btn', 'Always allow');
        const rules = describeSuggestions(p.suggestions);
        always.title = rules ? `Allow, and don't ask again for: ${rules}` : "Allow, and don't ask again for calls like this";
        always.addEventListener('click', () => answer('allowAlways'));
        actions.append(always);
      }
      const all = h('button', 'btn', 'Allow all for this reply');
      all.title = 'Allow this and every other tool call Claude asks for until this reply ends (questions still ask)';
      all.addEventListener('click', () => answer('allowTurn'));
      actions.append(all);
      const deny = h('button', 'btn', 'Deny');
      deny.addEventListener('click', () => answer('deny'));
      actions.append(deny);
      root.append(actions);
    } else {
      const outcome = h('div', 'perm-outcome');
      switch (p.decision) {
        case 'allow': {
          const label = p.allowAll ? 'Allowed, with everything else in this reply' : p.auto ? 'Allowed (allow all for this reply)' : 'Allowed';
          outcome.innerHTML = `<span class="ok">${icons.check}</span><span>${label}</span>`;
          break;
        }
        case 'allowAlways': {
          const rules = describeSuggestions(p.suggestions ?? []);
          outcome.innerHTML = `<span class="ok">${icons.check}</span><span>Always allowed${rules ? ': ' + esc(rules) : ''}</span>`;
          break;
        }
        case 'deny':
          outcome.innerHTML = `<span class="err">${icons.error}</span><span>Denied</span>`;
          break;
        default:
          outcome.innerHTML = `<span class="muted">${icons.cancelled}</span><span>Not answered</span>`;
      }
      root.append(outcome);
    }
  }
}

let questionGroupSeq = 0;

/** The controls of one question in a pending question card. */
interface QuestionControls {
  q: Question;
  options: { input: HTMLInputElement; option: QuestionOption }[];
  other: HTMLInputElement;
  otherText: HTMLInputElement;
  preview: HTMLElement | null;
}

/**
 * Claude asking the user multiple-choice questions (the AskUserQuestion tool). Like a permission prompt it stays
 * outside the "Thinking…" group, since Claude waits on it. Options are native radio buttons/checkboxes, so arrow keys,
 * Space and Tab work as usual; Enter submits. A single single-select question is answered by clicking an option.
 * Once answered, the card shrinks to a read-only summary.
 */
class QuestionView extends SegmentView {
  private built: 'form' | 'summary' | null = null;
  private controls: QuestionControls[] = [];
  private submitBtn: HTMLButtonElement | null = null;
  /** Set while a mouse/touch press is choosing an option, so that (unlike arrow keys) it may submit at once. */
  private pointerPick = false;

  constructor(
    private readonly app: App, private readonly thread: ChatThread, s: Segment,
    private readonly p: PermissionRequest, private readonly questions: Question[],
  ) {
    super(s, h('div', 'card question'));
  }

  protected render(): void {
    const pending = this.p.decision == null;
    if (pending && this.built === 'form') return; // keep what the user picked or typed
    if (pending) this.buildForm();
    else this.buildSummary();
  }

  // ------------------------------------------------------------------------------------------ pending form

  private buildForm(): void {
    this.built = 'form';
    const root = this.root;
    root.className = 'card question pending';
    root.innerHTML = '';
    const n = this.questions.length;
    root.append(this.head(n === 1 ? 'Claude has a question' : `Claude has ${n} questions`));
    const autoSubmit = n === 1 && !this.questions[0].multiSelect;
    this.controls = this.questions.map((q, i) => this.buildQuestion(q, i, autoSubmit));

    const actions = h('div', 'perm-actions');
    this.submitBtn = h('button', 'btn primary', 'Submit');
    this.submitBtn.addEventListener('click', () => this.submit());
    const skip = h('button', 'btn', 'Skip');
    skip.title = 'Dismiss the question without answering';
    skip.addEventListener('click', () => {
      this.setDisabled(true);
      this.app.answerPermission(this.thread, this.p.requestId, 'deny');
    });
    actions.append(this.submitBtn, skip, h('span', 'hint q-hint', autoSubmit ? 'Click an answer, or press Enter' : 'Enter to submit'));
    root.append(actions);
    this.updateValidity();
  }

  private buildQuestion(q: Question, index: number, autoSubmit: boolean): QuestionControls {
    const block = h('div', 'q-block');
    const name = `ct-q-${++questionGroupSeq}`;
    const textId = `${name}-text`;
    block.setAttribute('role', q.multiSelect ? 'group' : 'radiogroup');
    block.setAttribute('aria-labelledby', textId);

    const top = h('div', 'q-top');
    if (q.header) {
      const chip = h('span', 'q-chip');
      chip.textContent = q.header;
      top.append(chip);
    }
    const text = h('div', 'q-text');
    text.id = textId;
    text.textContent = q.question;
    top.append(text);
    if (q.multiSelect) top.append(h('span', 'q-mode', 'Select all that apply'));
    block.append(top);

    const list = h('div', 'q-options');
    const type = q.multiSelect ? 'checkbox' : 'radio';
    const hasPreview = q.options.some(o => o.preview);
    const preview = hasPreview ? h('div', 'q-preview') : null;
    const c: QuestionControls = { q, options: [], other: h('input'), otherText: h('input', 'q-other-input'), preview };

    const onChange = () => {
      this.updateValidity();
      this.showPreview(c, null);
      if (autoSubmit && this.pointerPick && c.options.some(o => o.input.checked)) this.submit();
      this.pointerPick = false;
    };
    const keys = (input: HTMLInputElement) => {
      input.addEventListener('keydown', e => {
        this.pointerPick = false;
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          if (!q.multiSelect && !input.checked) {
            input.checked = true;
            this.updateValidity();
          }
          this.submit();
        }
      });
    };

    for (const option of q.options) {
      const row = h('label', 'q-option');
      const input = h('input');
      input.type = type;
      input.name = name;
      input.value = option.label;
      const body = h('span', 'q-option-body');
      const label = h('span', 'q-label');
      label.textContent = option.label;
      body.append(label);
      if (option.description) {
        const desc = h('span', 'q-desc');
        desc.textContent = option.description;
        body.append(desc);
      }
      row.append(input, body);
      row.addEventListener('pointerdown', () => (this.pointerPick = true));
      input.addEventListener('change', onChange);
      keys(input);
      if (option.preview) {
        const peek = () => this.showPreview(c, option);
        const unpeek = () => this.showPreview(c, null);
        row.addEventListener('mouseenter', peek);
        row.addEventListener('mouseleave', unpeek);
        input.addEventListener('focus', peek);
        input.addEventListener('blur', unpeek);
      }
      list.append(row);
      c.options.push({ input, option });
    }

    // "Other": always offered; typing into the field picks it.
    const otherRow = h('div', 'q-option q-other');
    const otherLabel = h('label', 'q-other-label');
    c.other.type = type;
    c.other.name = name;
    c.other.value = '';
    otherLabel.append(c.other, h('span', 'q-label', 'Other'));
    c.otherText.type = 'text';
    c.otherText.placeholder = 'Type your own answer…';
    c.otherText.setAttribute('aria-label', `Other answer to: ${q.question}`);
    c.other.addEventListener('change', () => {
      this.pointerPick = false;
      this.updateValidity();
      this.showPreview(c, null);
      if (c.other.checked) c.otherText.focus();
    });
    keys(c.other);
    c.otherText.addEventListener('input', () => {
      if (c.otherText.value.trim() && !c.other.checked) {
        c.other.checked = true; // a radio's group mates uncheck themselves
        this.showPreview(c, null);
      }
      this.updateValidity();
    });
    c.otherText.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
    });
    otherRow.append(otherLabel, c.otherText);
    list.append(otherRow);
    block.append(list);
    if (preview) {
      show(preview, false);
      block.append(preview);
    }
    this.root.append(block);
    return c;
  }

  /** Shows `peek`'s preview (an option being pointed at or focused), else the picked option's, else nothing. */
  private showPreview(c: QuestionControls, peek: QuestionOption | null): void {
    if (!c.preview) return;
    const option = peek ?? c.options.find(o => o.input.checked)?.option;
    const text = option?.preview;
    show(c.preview, !!text);
    if (text) {
      // Claude writes previews as Markdown for a monospace box: plain text keeps its layout (ASCII mockups),
      // fenced code is rendered as Markdown.
      setHtml(c.preview, text.includes('```') ? `<div class="md">${toHtml(text)}</div>` : `<pre>${esc(text)}</pre>`);
    }
  }

  private pick(c: QuestionControls): QuestionPick | null {
    const labels = c.options.filter(o => o.input.checked).map(o => o.option.label);
    const other = c.other.checked ? c.otherText.value.trim() : '';
    if (c.other.checked && !other) return null;
    if (labels.length === 0 && !other) return null;
    return { labels, other: other || null };
  }

  private updateValidity(): void {
    if (this.submitBtn) this.submitBtn.disabled = this.controls.some(c => !this.pick(c));
  }

  private submit(): void {
    const picks = this.controls.map(c => this.pick(c));
    if (picks.some(x => !x)) {
      // Point the user at the first unanswered question.
      const missing = this.controls[picks.findIndex(x => !x)];
      (missing.other.checked ? missing.otherText : missing.options[0]?.input ?? missing.otherText).focus();
      return;
    }
    this.setDisabled(true);
    if (!this.app.answerQuestions(this.thread, this.p.requestId, picks as QuestionPick[])) this.setDisabled(false);
  }

  private setDisabled(disabled: boolean): void {
    for (const el of this.root.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) el.disabled = disabled;
    if (!disabled) this.updateValidity();
  }

  // ------------------------------------------------------------------------------------------ answered summary

  private buildSummary(): void {
    this.built = 'summary';
    this.controls = [];
    this.submitBtn = null;
    const p = this.p;
    const root = this.root;
    root.className = `card question ${p.decision}`;
    root.innerHTML = '';
    root.append(this.head(this.questions.length === 1 ? 'Claude asked' : `Claude asked ${this.questions.length} questions`));
    const list = h('div', 'q-summary');
    for (const q of this.questions) {
      const row = h('div', 'q-summary-row');
      if (q.header) {
        const chip = h('span', 'q-chip');
        chip.textContent = q.header;
        row.append(chip);
      }
      const text = h('span', 'q-summary-question');
      text.textContent = q.question;
      row.append(text);
      const answer = p.answers?.[q.question];
      if (p.decision === 'allow' && answer != null) {
        const a = h('span', 'q-summary-answer');
        a.textContent = answer;
        row.append(h('span', 'q-arrow', '→'), a);
      }
      list.append(row);
    }
    root.append(list);
    if (p.decision !== 'allow' || !p.answers) {
      const outcome = h('div', 'perm-outcome');
      outcome.innerHTML = p.decision === 'deny'
        ? `<span class="muted">${icons.cancelled}</span><span>Skipped</span>`
        : `<span class="muted">${icons.cancelled}</span><span>Not answered</span>`;
      root.append(outcome);
    }
  }

  private head(title: string): HTMLElement {
    const head = h('div', 'perm-head');
    const t = h('span', 'perm-title');
    t.textContent = title;
    head.append(h('span', 'card-icon', icons.question), t);
    return head;
  }
}

/** The most telling part of a tool input, e.g. the Bash command or the file path. */
function permissionDetail(input: Record<string, unknown>): string {
  for (const key of PERMISSION_DETAIL_KEYS) {
    const v = input[key];
    if (typeof v === 'string' && v.trim()) return truncateText(v, MAX_DETAIL_CHARS);
  }
  const json = JSON.stringify(input);
  return json === '{}' ? '' : truncateText(json, MAX_DETAIL_CHARS);
}

/** Readable form of Claude Code's permission suggestions, e.g. "Bash(git commit:*)". */
function describeSuggestions(suggestions: unknown[]): string {
  const parts: string[] = [];
  for (const s of suggestions) {
    if (!s || typeof s !== 'object') continue;
    const u = s as Record<string, unknown>;
    if (Array.isArray(u.rules)) {
      for (const r of u.rules) {
        if (!r || typeof r !== 'object') continue;
        const rule = r as Record<string, unknown>;
        if (typeof rule.toolName !== 'string') continue;
        parts.push(typeof rule.ruleContent === 'string' && rule.ruleContent ? `${rule.toolName}(${rule.ruleContent})` : rule.toolName);
      }
    } else if (u.type === 'setMode' && typeof u.mode === 'string') {
      parts.push(`mode ${u.mode}`);
    } else if (Array.isArray(u.directories)) {
      parts.push(...u.directories.filter((d): d is string => typeof d === 'string'));
    }
  }
  return parts.join(', ');
}

function truncateText(s: string, max: number): string {
  return s.length > max ? s.substring(0, max) + '…' : s;
}

/** A bordered card with a one-line clickable header and hidden details. */
abstract class CardView extends SegmentView {
  protected readonly header = h('div', 'card-head');
  protected readonly chevron = h('span', 'chevron', icons.chevron);
  protected readonly icon = h('span', 'card-icon');
  protected readonly titleEl = h('span', 'card-title');
  protected readonly actions = h('span', 'card-actions');
  protected readonly details = h('div', 'card-details');
  private expanded = false;

  constructor(s: Segment, cls: string) {
    super(s, h('div', `card ${cls}`));
    this.header.append(this.chevron, this.icon, this.titleEl, this.actions);
    this.header.tabIndex = 0;
    this.header.setAttribute('role', 'button');
    this.header.addEventListener('click', e => {
      if (!(e.target as HTMLElement).closest('.card-actions')) this.toggle();
    });
    this.header.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.toggle();
      }
    });
    show(this.details, false);
    this.root.append(this.header, this.details);
  }

  private toggle(): void {
    this.expanded = !this.expanded;
    this.root.classList.toggle('expanded', this.expanded);
    this.header.setAttribute('aria-expanded', String(this.expanded));
    show(this.details, this.expanded);
    if (this.expanded) this.renderDetails();
  }

  protected render(): void {
    this.renderHeader();
    if (this.expanded) this.renderDetails();
  }

  protected abstract renderHeader(): void;
  protected abstract renderDetails(): void;
}

/** Collapses a turn's thoughts and tool calls into a single "Thinking…" row; click to show the steps. */
class ToolGroupView {
  readonly root = h('div', 'card tool-group');
  private readonly header = h('div', 'card-head');
  private readonly icon = h('span', 'card-icon');
  private readonly titleEl = h('span', 'card-title');
  private readonly steps = h('div', 'group-steps');
  private readonly tools: SegmentView[] = [];
  private expanded = false;

  constructor() {
    this.header.append(h('span', 'chevron', icons.chevron), this.icon, this.titleEl);
    this.header.tabIndex = 0;
    this.header.setAttribute('role', 'button');
    this.header.setAttribute('aria-expanded', 'false');
    this.header.addEventListener('click', () => this.toggle());
    this.header.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.toggle();
      }
    });
    show(this.steps, false);
    this.root.append(this.header, this.steps);
  }

  add(tool: SegmentView): void {
    this.tools.push(tool);
    this.steps.append(tool.root);
  }

  private toggle(): void {
    this.expanded = !this.expanded;
    this.root.classList.toggle('expanded', this.expanded);
    this.header.setAttribute('aria-expanded', String(this.expanded));
    show(this.steps, this.expanded);
  }

  /**
   * Updates the header from the grouped tool segments. While running, the header shows `liveTitle` (e.g.
   * "Thinking… · 0:42") when given. `busy` keeps it running while Claude works between steps.
   */
  sync(liveTitle: string | null = null, busy = false): void {
    // Auto-allowed permission traces are shown in the steps but are not steps themselves.
    const steps = this.tools.filter(v => v.segment.kind !== 'PERMISSION');
    const running = busy || steps.some(v =>
      v.segment.kind === 'TOOL' ? v.segment.toolResult == null : !v.segment.complete);
    const error = steps.some(v => v.segment.kind === 'TOOL' && v.segment.toolError);
    // Count tool calls and thoughts that have text; empty thoughts are hidden, so they don't count.
    const n = steps.filter(v => v.segment.kind === 'TOOL' || v.segment.text.trim()).length;
    setText(this.titleEl, running ? (liveTitle ?? 'Thinking…') : n === 0 ? 'Thought' : `Thought · ${n} ${n === 1 ? 'step' : 'steps'}`);
    setHtml(this.icon, running ? icons.spinner : error ? `<span class="err">${icons.error}</span>` : icons.bulb);
    // Nothing to show if the turn only had empty thoughts.
    show(this.root, running || n > 0 || steps.length < this.tools.length);
  }
}

class ThinkingView extends CardView {
  private readonly pre = h('pre', 'thinking-text');

  constructor(s: Segment) {
    super(s, 'thinking');
    this.details.append(this.pre);
  }

  protected renderHeader(): void {
    const s = this.segment;
    const first = s.text.trim().replace(/\s+/g, ' ');
    const short = first.length > 100 ? first.substring(0, 100) + '…' : first;
    setText(this.titleEl, s.complete ? `Thought${short ? ': ' + short : ''}` : 'Thinking…');
    setHtml(this.icon, s.complete ? icons.bulb : icons.spinner);
    // A finished thought with no text has nothing to show; hide the empty "Thought" row.
    show(this.root, !(s.complete && !first));
  }

  protected renderDetails(): void {
    setText(this.pre, this.segment.text);
  }
}

class ToolView extends CardView {
  private readonly inputPre = h('pre');
  private readonly outputPre = h('pre');
  private actionsBuilt = false;

  constructor(private readonly app: App, s: Segment) {
    super(s, 'tool');
    this.details.append(h('div', 'detail-label', 'Input'), this.inputPre, h('div', 'detail-label', 'Output'), this.outputPre);
  }

  protected renderHeader(): void {
    const s = this.segment;
    let summary = s.text ?? '';
    if (summary.startsWith(': ')) summary = summary.substring(2);
    setHtml(this.titleEl, `<span class="tool-name">${esc(s.toolName || 'Tool')}</span> <span class="tool-summary">${esc(summary)}</span>`);
    this.titleEl.title = summary;
    const icon = s.toolResult == null ? icons.spinner : s.toolError ? `<span class="err">${icons.error}</span>` : `<span class="ok">${icons.check}</span>`;
    setHtml(this.icon, icon);
    this.root.classList.toggle('failed', s.toolResult != null && s.toolError);
    if (s.complete && !this.actionsBuilt) this.buildActions();
  }

  protected renderDetails(): void {
    const s = this.segment;
    setText(this.inputPre, s.toolInput || '(streaming…)');
    setText(this.outputPre, s.toolResult ?? '(running…)');
    this.outputPre.classList.toggle('error-text', s.toolError);
  }

  private buildActions(): void {
    this.actionsBuilt = true;
    let input: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(this.segment.toolInput);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed;
    } catch {
      return;
    }
    if (!input) return;
    const path = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : null;
    const post = (m: WebviewMessage) => this.app.post(m);
    if (path) {
      const open = h('a', 'action-link', 'Open');
      open.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        post({ type: 'openFile', path });
      });
      this.actions.append(open);
    }
    if (this.segment.toolName === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string') {
      const before = input.old_string;
      const after = input.new_string;
      const diff = h('a', 'action-link', 'Diff');
      diff.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        post({ type: 'showDiff', path, before, after });
      });
      this.actions.append(diff);
    }
  }
}
