// Prints the plugin version, <versionBase>.<patch>, for both the IntelliJ build (build.gradle.kts) and the VS Code
// package (vscode/package.mjs).
// - versionBase (major.minor) comes from gradle.properties. Commits that add a feature bump its minor number.
// - patch is the number of commits since the commit that last changed versionBase. That commit is .0, the next one
//   is .1, and so on. Merge commits don't count. If versionBase has been changed but not committed yet, patch is 0.
// CI must check out the full history (fetch-depth: 0).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const baseOf = text => /^versionBase=(.+)$/m.exec(text)?.[1].trim() ?? '0.1';
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

export function version() {
  const base = baseOf(readFileSync(join(root, 'gradle.properties'), 'utf8'));
  let patch = 0;
  try {
    if (baseOf(git('show', 'HEAD:gradle.properties')) === base) {
      const since = git('log', '-1', '--format=%H', '-G', '^versionBase=', '--', 'gradle.properties');
      patch = Number(git('rev-list', '--count', '--no-merges', since ? `${since}..HEAD` : 'HEAD')) || 0;
    }
  } catch {
    // not a git checkout, or no commits yet
  }
  return `${base}.${patch}`;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) console.log(version());
