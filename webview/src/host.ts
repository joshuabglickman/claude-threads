import type { HostMessage, WebviewMessage } from './protocol';

export interface Host {
  readonly kind: 'vscode' | 'intellij' | 'browser';
  post(m: WebviewMessage): void;
  onMessage(l: (m: HostMessage) => void): void;
}

declare function acquireVsCodeApi(): { postMessage(m: unknown): void };

interface IntelliJWindow {
  /** Defined by the IntelliJ host before this script runs; forwards a JSON string to a JBCefJSQuery. */
  __claudeThreadsPost?: (json: string) => void;
  /** Called by the IntelliJ host with each message. */
  __claudeThreadsReceive?: (m: HostMessage) => void;
}

/** Connects to whichever IDE is hosting this page. */
export function connectHost(): Host {
  const listeners: ((m: HostMessage) => void)[] = [];
  const dispatch = (m: HostMessage) => {
    for (const l of listeners) l(m);
  };
  const onMessage = (l: (m: HostMessage) => void) => {
    listeners.push(l);
  };

  if (typeof acquireVsCodeApi === 'function') {
    const api = acquireVsCodeApi();
    window.addEventListener('message', e => dispatch(e.data as HostMessage));
    return { kind: 'vscode', post: m => api.postMessage(m), onMessage };
  }

  const w = window as unknown as IntelliJWindow;
  w.__claudeThreadsReceive = dispatch;
  if (typeof w.__claudeThreadsPost === 'function') {
    const send = w.__claudeThreadsPost;
    return { kind: 'intellij', post: m => send(JSON.stringify(m)), onMessage };
  }

  // Opened in a plain browser (UI development): no processes, nothing persisted.
  return {
    kind: 'browser',
    post: m => {
      console.debug('[claude-threads] →host', m);
      if (m.type === 'ready') setTimeout(() => dispatch({ type: 'init', state: null, settings: { defaultModel: '', defaultPermissionMode: 'acceptEdits', extraArgs: '' } }));
      if (m.type === 'spawn') setTimeout(() => dispatch({ type: 'spawnError', procId: m.procId, message: 'no IDE host (opened in a browser)' }));
    },
    onMessage,
  };
}
