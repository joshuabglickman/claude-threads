// Bundles the shared UI into dist/webview.js + dist/webview.css, which both hosts load.
// --watch rebuilds on change; --tests bundles test/*.test.ts into dist-test/ for `node --test`.
import * as esbuild from 'esbuild';
import { readdirSync } from 'node:fs';

const args = new Set(process.argv.slice(2));

if (args.has('--tests')) {
  const entryPoints = readdirSync('test').filter(f => f.endsWith('.test.ts')).map(f => `test/${f}`);
  await esbuild.build({
    entryPoints,
    outdir: 'dist-test',
    bundle: true,
    platform: 'node',
    format: 'esm',
    outExtension: { '.js': '.mjs' },
    logLevel: 'warning',
  });
} else {
  const options = {
    entryPoints: { webview: 'src/main.ts' },
    outdir: 'dist',
    bundle: true,
    format: 'iife',
    target: ['chrome100'],
    minify: !args.has('--watch'),
    sourcemap: false,
    legalComments: 'none',
    loader: { '.css': 'css' },
    logLevel: 'info',
  };
  if (args.has('--watch')) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
  } else {
    await esbuild.build(options);
  }
}
