import { ChildProcess, execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { HostMessage } from '../../webview/src/protocol';

/** Runs `claude` processes for the web UI and streams their output back to it. */
export class ProcessManager {
  private readonly procs = new Map<string, ChildProcess>();
  /** Spawn requested but not started yet (documents are being saved). */
  private readonly pending = new Set<string>();
  private readonly killedBeforeStart = new Set<string>();

  constructor(private readonly post: (m: HostMessage) => void) {}

  /** Call as soon as a spawn request arrives, before any async work, so an early kill isn't lost. */
  expect(procId: string): void {
    this.pending.add(procId);
  }

  spawn(procId: string, cli: string, args: string[], stdin: string, cwd: string, keepStdinOpen = false): void {
    this.pending.delete(procId);
    if (this.killedBeforeStart.delete(procId)) {
      this.post({ type: 'exit', procId, code: -1 });
      return;
    }
    let child: ChildProcess;
    try {
      child = start(cli, args, cwd);
    } catch (e) {
      this.post({ type: 'spawnError', procId, message: `${cli}: ${(e as Error).message}` });
      return;
    }
    this.procs.set(procId, child);
    let failed = false;
    child.on('error', err => {
      if (failed) return;
      failed = true;
      this.procs.delete(procId);
      this.post({ type: 'spawnError', procId, message: `${cli}: ${err.message}` });
    });
    createInterface({ input: child.stdout!, crlfDelay: Infinity }).on('line', line => this.post({ type: 'stdout', procId, line }));
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (text: string) => this.post({ type: 'stderr', procId, text }));
    child.on('close', code => {
      this.procs.delete(procId);
      if (!failed) this.post({ type: 'exit', procId, code: code ?? -1 });
    });
    child.stdin!.on('error', () => { /* EPIPE when the process exits before reading its input */ });
    if (keepStdinOpen) child.stdin!.write(stdin, 'utf8');
    else child.stdin!.end(stdin, 'utf8');
  }

  /** Writes to the stdin of a process started with `keepStdinOpen`. */
  write(procId: string, data: string): void {
    const stdin = this.procs.get(procId)?.stdin;
    if (stdin && stdin.writable) stdin.write(data, 'utf8');
  }

  closeStdin(procId: string): void {
    const stdin = this.procs.get(procId)?.stdin;
    if (stdin && stdin.writable) stdin.end();
  }

  /** Kills the process and everything it started (shell commands, subagents…). */
  kill(procId: string): void {
    const child = this.procs.get(procId);
    if (child) killTree(child);
    else if (this.pending.has(procId)) this.killedBeforeStart.add(procId);
  }

  killAll(): void {
    for (const id of this.pending) this.killedBeforeStart.add(id);
    for (const child of this.procs.values()) killTree(child);
  }
}

function start(cli: string, args: string[], cwd: string): ChildProcess {
  const options = { cwd, env: process.env, windowsHide: true, stdio: 'pipe' as const };
  if (process.platform === 'win32') {
    // npm installs claude as a .cmd shim, which Node only runs through cmd.exe.
    if (/\.(cmd|bat)$/i.test(cli)) {
      const line = [cli, ...args].map(quoteForCmd).join(' ');
      return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { ...options, windowsVerbatimArguments: true });
    }
    return spawn(cli, args, options);
  }
  // Own process group, so the whole tree can be killed at once.
  return spawn(cli, args, { ...options, detached: true });
}

function quoteForCmd(arg: string): string {
  return /^[\w\-.:\\/=@+,]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`;
}

function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid == null) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => { /* already gone */ });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}
