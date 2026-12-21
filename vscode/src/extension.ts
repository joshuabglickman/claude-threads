import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import * as vscode from 'vscode';
import { IMAGE_TYPES } from '../../webview/src/protocol';
import type { HostImage, HostMessage, Settings, WebviewMessage } from '../../webview/src/protocol';
import { resolveCliPath } from './cli';
import { ProcessManager } from './processes';

const VIEW_ID = 'claudeThreads.view';
const PERMISSION_MODE_KEY = 'claudeThreads.permissionMode';
const STATE_KEY = 'claudeThreads.threads';
const DIFF_SCHEME = 'claude-threads-diff';

export function activate(context: vscode.ExtensionContext): void {
  const diffs = new DiffContent();
  const provider = new ThreadsViewProvider(context, diffs);
  context.subscriptions.push(
    provider,
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, diffs),
    vscode.commands.registerCommand('claudeThreads.askAboutSelection', () => askAboutSelection(provider)),
    vscode.commands.registerCommand('claudeThreads.openSettings', () => openSettings(context)),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('claudeThreads')) provider.post({ type: 'settings', settings: readSettings() });
    }),
  );
}

export function deactivate(): void {
  // Processes are killed when the provider is disposed (it's in context.subscriptions).
}

function config(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('claudeThreads');
}

function readSettings(): Settings {
  const c = config();
  return {
    defaultModel: c.get<string>('defaultModel', ''),
    defaultPermissionMode: c.get<string>('defaultPermissionMode', 'acceptEdits'),
    extraArgs: c.get<string>('extraArgs', ''),
    zoom: c.get<number>('zoom', 0),
    fontFamily: c.get<string>('fontFamily', ''),
    fontSize: c.get<number>('fontSize', 0),
  };
}

function workDir(): string {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? homedir();
}

function openSettings(context: vscode.ExtensionContext): void {
  void vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`);
}

/** Editor action: drops a reference to the selected code into the Claude message box. */
async function askAboutSelection(provider: ThreadsViewProvider): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const doc = editor.document;
  const sel = editor.selection;
  const path = doc.isUntitled ? 'untitled' : vscode.workspace.asRelativePath(doc.uri, false);
  let ref: string;
  if (!sel.isEmpty) {
    const startLine = sel.start.line + 1;
    // A selection ending at column 0 doesn't include that line.
    const endLine = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line : sel.end.line + 1;
    ref = `In \`${path}\` (lines ${startLine}-${endLine}):\n\`\`\`\n${doc.getText(sel)}\n\`\`\`\n`;
  } else {
    ref = `In \`${path}\`: `;
  }
  await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  provider.post({ type: 'insertText', text: ref });
}

// ------------------------------------------------------------------------------------------------ view

class ThreadsViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined;
  private ready = false;
  private queue: HostMessage[] = [];
  private readonly processes = new ProcessManager(m => this.post(m));

  constructor(private readonly context: vscode.ExtensionContext, private readonly diffs: DiffContent) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.ready = false;
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'webview');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((m: WebviewMessage) => void this.handle(m), null, this.context.subscriptions);
    view.onDidDispose(() => {
      // The page (and the thread state in it) is gone: stop its processes too.
      this.processes.killAll();
      this.view = undefined;
      this.ready = false;
    }, null, this.context.subscriptions);
  }

  /** Sends a message to the page, queueing it until the page has loaded. */
  post(m: HostMessage): void {
    if (this.view && this.ready) void this.view.webview.postMessage(m);
    else if (m.type === 'insertText' || m.type === 'settings') this.queue.push(m);
    // Process output for a page that no longer exists is dropped.
  }

  dispose(): void {
    this.processes.killAll();
  }

  private async handle(m: WebviewMessage): Promise<void> {
    switch (m.type) {
      case 'ready': {
        this.ready = true;
        const state = this.context.workspaceState.get<string>(STATE_KEY) ?? null;
        void this.view?.webview.postMessage({ type: 'init', state, permissionMode: this.context.workspaceState.get<string>(PERMISSION_MODE_KEY) ?? null, settings: readSettings() } satisfies HostMessage);
        for (const q of this.queue.splice(0)) this.post(q);
        break;
      }
      case 'spawn':
        this.processes.expect(m.procId);
        await vscode.workspace.saveAll(false); // let Claude see unsaved editor changes
        this.processes.spawn(m.procId, resolveCliPath(config().get<string>('cliPath', '')), m.args, m.stdin, workDir(), m.keepStdinOpen);
        break;
      case 'writeStdin':
        this.processes.write(m.procId, m.data);
        break;
      case 'closeStdin':
        this.processes.closeStdin(m.procId);
        break;
      case 'kill':
        this.processes.kill(m.procId);
        break;
      case 'saveState':
        await this.context.workspaceState.update(STATE_KEY, m.json);
        break;
      case 'savePermissionMode':
        await this.context.workspaceState.update(PERMISSION_MODE_KEY, m.json);
        break;
      case 'turnFinished':
        break; // VS Code picks up file changes on its own
      case 'openFile': {
        const file = isAbsolute(m.path) ? m.path : join(workDir(), m.path);
        try {
          await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false });
        } catch (e) {
          void vscode.window.showWarningMessage(`Could not open ${file}: ${(e as Error).message}`);
        }
        break;
      }
      case 'showDiff': {
        const name = m.path ? basename(m.path) : 'edit';
        const [left, right] = this.diffs.add(name, m.before, m.after);
        await vscode.commands.executeCommand('vscode.diff', left, right, `Claude edit: ${name} (before ↔ after)`);
        break;
      }
      case 'openUrl':
        await vscode.env.openExternal(vscode.Uri.parse(m.url));
        break;
      case 'copy':
        await vscode.env.clipboard.writeText(m.text);
        break;
      case 'openSettings':
        openSettings(this.context);
        break;
      case 'setZoom':
        await config().update('zoom', m.zoom, vscode.ConfigurationTarget.Global);
        break;
      case 'readFiles':
        await this.readFiles(m.uris);
        break;
    }
  }

  /** Files dropped from the Explorer: images are attached to the message, other files are inserted as paths. */
  private async readFiles(uris: string[]): Promise<void> {
    const images: HostImage[] = [];
    const paths: string[] = [];
    for (const raw of uris) {
      let uri: vscode.Uri;
      try {
        uri = vscode.Uri.parse(raw, true);
      } catch {
        continue;
      }
      const name = basename(uri.path);
      const mediaType = IMAGE_TYPES[name.split('.').pop()?.toLowerCase() ?? ''];
      try {
        if (mediaType && (await vscode.workspace.fs.stat(uri)).size <= MAX_DROPPED_IMAGE_BYTES) {
          images.push({ name, mediaType, data: Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('base64') });
          continue;
        }
      } catch {
        // unreadable: fall back to inserting its path
      }
      paths.push(uri.scheme === 'file' ? relativeToWorkspace(uri.fsPath) : uri.toString());
    }
    if (images.length) this.post({ type: 'attachImages', images });
    if (paths.length) this.post({ type: 'insertText', text: paths.join(' ') + ' ' });
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = randomBytes(16).toString('base64');
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'webview.js'));
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'webview.css'));
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
      `img-src ${webview.cspSource} https: data: blob:`,
      `font-src ${webview.cspSource}`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${css}">
  <title>Claude Threads</title>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }
}

/** Bigger dropped images are inserted as paths instead (the page scales attached images down to ~1.5k pixels). */
const MAX_DROPPED_IMAGE_BYTES = 30 * 1024 * 1024;

/** Workspace-relative when inside the workspace, else unchanged. */
function relativeToWorkspace(path: string): string {
  return vscode.workspace.asRelativePath(path, false);
}

/** Read-only documents for the before/after sides of a diff. */
class DiffContent implements vscode.TextDocumentContentProvider {
  private readonly docs = new Map<string, string>();
  private next = 0;

  add(name: string, before: string, after: string): [vscode.Uri, vscode.Uri] {
    const id = String(this.next++);
    this.docs.set(`${id}-before`, before);
    this.docs.set(`${id}-after`, after);
    const uri = (side: string) => vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/${side}/${name}`, query: `${id}-${side}` });
    return [uri('before'), uri('after')];
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.query) ?? '';
  }
}
