// Packages the .vsix with the same version scheme as the IntelliJ plugin: <versionBase>.<git commit count>.
// package.json keeps a placeholder version; it is set only for the duration of `vsce package`.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const versionBase = /^versionBase=(.+)$/m.exec(readFileSync('../gradle.properties', 'utf8'))?.[1].trim() ?? '0.1';
let count = '0';
try {
  count = execFileSync('git', ['rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim() || '0';
} catch {
  // not a git checkout
}
const version = `${versionBase}.${count}`;

const original = readFileSync('package.json', 'utf8');
const manifest = JSON.parse(original);
manifest.version = version;
writeFileSync('package.json', JSON.stringify(manifest, null, 2) + '\n');
try {
  const vsce = join(dirname(createRequire(import.meta.url).resolve('@vscode/vsce/package.json')), 'vsce');
  // Everything is bundled by esbuild, so node_modules is not needed in the package.
  execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '-o', `claude-code-threads-${version}.vsix`], { stdio: 'inherit' });
} finally {
  writeFileSync('package.json', original);
}
