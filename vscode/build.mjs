// Bundles the extension host code and copies in the shared web UI (build it first: npm run build -w webview).
import * as esbuild from 'esbuild';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';

const watch = process.argv.includes('--watch');

for (const f of ['webview.js', 'webview.css']) {
  if (!existsSync(`../webview/dist/${f}`)) {
    console.error(`Missing ../webview/dist/${f}. Run "npm run build" in the repository root first.`);
    process.exit(1);
  }
}
mkdirSync('media/webview', { recursive: true });
copyFileSync('../webview/dist/webview.js', 'media/webview/webview.js');
copyFileSync('../webview/dist/webview.css', 'media/webview/webview.css');
copyFileSync('../LICENSE', 'LICENSE');

const options = {
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['vscode'],
  minify: !watch,
  sourcemap: watch,
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
