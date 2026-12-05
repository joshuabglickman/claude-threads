// Packages the .vsix with the same version scheme as the IntelliJ plugin: <versionBase>.<patch> (see ../scripts/version.mjs).
// package.json keeps a placeholder version; it is set only for the duration of `vsce package`.
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { version as versionOf } from '../scripts/version.mjs';

const version = versionOf();

const original = readFileSync('package.json', 'utf8');
const manifest = JSON.parse(original);
manifest.version = version;
writeFileSync('package.json', JSON.stringify(manifest, null, 2) + '\n');
// vsce shows CHANGELOG.md from the extension folder on the Changelog tab; the source of truth is the repo root.
copyFileSync('../CHANGELOG.md', 'CHANGELOG.md');
try {
  const vsce = join(dirname(createRequire(import.meta.url).resolve('@vscode/vsce/package.json')), 'vsce');
  // Everything is bundled by esbuild, so node_modules is not needed in the package.
  execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '-o', `claude-code-threads-${version}.vsix`], { stdio: 'inherit' });
} finally {
  writeFileSync('package.json', original);
  rmSync('CHANGELOG.md', { force: true });
}
