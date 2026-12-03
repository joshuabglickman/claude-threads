import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** The configured CLI path, or the first `claude` found on PATH or in its usual install locations. */
export function resolveCliPath(configured: string): string {
  if (configured.trim()) return configured.trim();
  const win = process.platform === 'win32';
  const exts = win ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
  for (const raw of (process.env.PATH || '').split(delimiter)) {
    const dir = raw.replace(/^"|"$/g, '');
    if (!dir) continue;
    for (const ext of exts) {
      const p = join(dir, 'claude' + ext.toLowerCase());
      if (isFile(p)) return p;
    }
  }
  const home = homedir();
  const appData = process.env.APPDATA;
  const candidates = [
    join(home, '.local', 'bin', win ? 'claude.exe' : 'claude'),
    join(home, '.claude', 'local', win ? 'claude.exe' : 'claude'),
    appData ? join(appData, 'npm', 'claude.cmd') : null,
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ];
  for (const c of candidates) {
    if (c && isFile(c)) return c;
  }
  return 'claude';
}
