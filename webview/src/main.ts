import './styles.css';
import { App, selectAllText } from './app';
import { connectHost } from './host';
import { ThreadStore } from './store';

const host = connectHost();
const store = new ThreadStore(m => host.post(m));
let app: App | null = null;
const pendingInserts: string[] = [];

function applyTheme(vars: Record<string, string> | undefined): void {
  if (!vars) return;
  for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v);
}

document.body.classList.add(`host-${host.kind}`);
// Called by the IntelliJ host for Select All (see WebviewPanel.runEdit).
(window as unknown as { __claudeThreadsSelectAll?: () => void }).__claudeThreadsSelectAll = selectAllText;

host.onMessage(m => {
  switch (m.type) {
    case 'init': {
      if (app) return; // already running (host re-sent init)
      applyTheme(m.theme);
      Object.assign(store.settings, m.settings);
      store.load(m.state, m.permissionMode);
      const root = document.getElementById('app') ?? document.body.appendChild(document.createElement('div'));
      root.id = 'app';
      app = new App(root, store, host, m.pageZoom);
      for (const text of pendingInserts.splice(0)) app.insertText(text);
      break;
    }
    case 'settings':
      // Mutate in place: running turns keep a reference to this object.
      Object.assign(store.settings, m.settings);
      store.markChanged();
      app?.applyAppearance();
      break;
    case 'theme':
      applyTheme(m.vars);
      app?.applyAppearance(); // the IDE's font size may have changed
      break;
    case 'insertText':
      if (app) app.insertText(m.text);
      else pendingInserts.push(m.text);
      break;
    case 'attachImages':
      app?.attachHostImages(m.images);
      break;
    default:
      store.handleHostMessage(m);
  }
});

// Save before the page goes away (panel closed, IDE shutting down).
window.addEventListener('pagehide', () => store.saveNow());

host.post({ type: 'ready' });
