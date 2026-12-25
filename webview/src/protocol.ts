// Messages between the shared web UI and its host (the IntelliJ plugin or the VS Code extension).
// The UI owns all thread/session logic; a host only does what a web page can't: run processes, store state,
// and talk to the IDE. Keep this file free of DOM and Node imports: both sides compile it.

export interface Settings {
  /** Model used for new threads; empty = Claude Code's default. */
  defaultModel: string;
  /** default | acceptEdits | plan | bypassPermissions */
  defaultPermissionMode: string;
  /** Extra arguments appended to every `claude` invocation, shell-style quoting allowed. */
  extraArgs: string;
  /** Zoom of the panel in percent; 0 = automatic (see zoom.ts). */
  zoom: number;
  /** Font of the panel's text (code keeps the editor font); empty = the IDE's font. */
  fontFamily: string;
  /** Text size in px; 0 = the IDE's size. */
  fontSize: number;
}

export const DEFAULT_SETTINGS: Settings = {
  defaultModel: '',
  defaultPermissionMode: 'acceptEdits',
  extraArgs: '',
  zoom: 0,
  fontFamily: '',
  fontSize: 0,
};

export const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
export const MODELS = ['opus', 'sonnet', 'haiku'];

/**
 * The permission mode last picked in this project, used for its new threads. It only applies while the default in
 * the settings is still `over`: changing that default (e.g. to something stricter) overrides earlier picks.
 */
export interface PickedPermissionMode {
  mode: string;
  over: string;
}

/** UI → host. */
export type WebviewMessage =
  | { type: 'ready' }
  /**
   * Start `claude <args>` in the project directory and write `stdin` to it. stdin is then closed, unless
   * `keepStdinOpen` is set: then it stays open for `writeStdin` until `closeStdin` (or the process exits).
   */
  | { type: 'spawn'; procId: string; args: string[]; stdin: string; keepStdinOpen?: boolean }
  /** Write `data` to the stdin of a process spawned with `keepStdinOpen`. Ignored if it has gone. */
  | { type: 'writeStdin'; procId: string; data: string }
  /** Close the stdin of a process spawned with `keepStdinOpen`. Ignored if it has gone. */
  | { type: 'closeStdin'; procId: string }
  /** Kill the process and everything it started. The host still sends `exit` afterwards. */
  | { type: 'kill'; procId: string }
  /** Persist the serialized threads for this project/workspace. */
  | { type: 'saveState'; json: string }
  /** Persist a PickedPermissionMode (as JSON) for this project/workspace; sent back in `init`. */
  | { type: 'savePermissionMode'; json: string }
  /** A turn ended; the host may refresh files Claude changed. */
  | { type: 'turnFinished' }
  | { type: 'openFile'; path: string }
  | { type: 'showDiff'; path: string | null; before: string; after: string }
  | { type: 'openUrl'; url: string }
  | { type: 'copy'; text: string }
  | { type: 'openSettings' }
  /** Store Settings.zoom for all projects. The host sends `settings` to every open panel afterwards. */
  | { type: 'setZoom'; zoom: number }
  /** IntelliJ only: zoom the page with the browser's own zoom, by this factor (1 = 100%). */
  | { type: 'setPageZoom'; factor: number }
  /** IntelliJ only: have the browser paint the whole frame again (see repaint.ts). */
  | { type: 'redraw' }
  /**
   * Files dropped on the page that the page can't read itself (e.g. dragged from the IDE's file tree, which only
   * gives their URIs). The host answers with `attachImages` for images and `insertText` with the paths of the rest.
   */
  | { type: 'readFiles'; uris: string[] };

/** Host → UI. */
export type HostMessage =
  | { type: 'init'; state: string | null; permissionMode?: string | null; settings: Settings; theme?: Record<string, string>;
      /** IntelliJ: the browser's zoom factor when the page starts, which it may keep from an earlier page. */
      pageZoom?: number }
  | { type: 'settings'; settings: Settings }
  /** CSS custom properties (--ct-*) matching the IDE theme. VS Code doesn't need this: its variables are mapped in CSS. */
  | { type: 'theme'; vars: Record<string, string> }
  /** One line of the process's stdout (without the newline). */
  | { type: 'stdout'; procId: string; line: string }
  | { type: 'stderr'; procId: string; text: string }
  /** Sent once, after all stdout lines. */
  | { type: 'exit'; procId: string; code: number }
  /** The process could not be started. No `exit` follows. */
  | { type: 'spawnError'; procId: string; message: string }
  /** Insert text into the message box (e.g. "Ask Claude about this selection"). */
  | { type: 'insertText'; text: string }
  /** Images to attach to the message being written (files dropped on the panel and read by the host). */
  | { type: 'attachImages'; images: HostImage[] };

/** An image file as read by the host. */
export interface HostImage {
  name: string;
  mediaType: string;
  /** Base64 file contents. */
  data: string;
}

/** Image file extensions the hosts read for `readFiles`, with their media types. */
export const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
};
