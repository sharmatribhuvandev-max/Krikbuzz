// Bundles the web app with esbuild (no native .node modules, unlike Vite 8's rolldown).
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = `${root}dist`;
const watch = process.argv.includes('--watch');

async function writeHtml() {
  const html = await readFile(`${root}public/index.html`, 'utf8');
  await writeFile(`${out}/index.html`, html.replaceAll('__BUILD__', Date.now().toString(36)));
}

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(`${root}public`, out, { recursive: true, filter: (src) => !src.endsWith('index.html') });

const options = {
  entryPoints: { app: `${root}src/main.tsx` },
  outdir: `${out}/assets`,
  bundle: true,
  format: 'esm',
  target: ['es2022', 'safari16'],
  jsx: 'automatic',
  sourcemap: true,
  minify: !watch,
  define: { 'process.env.NODE_ENV': JSON.stringify(watch ? 'development' : 'production') },
  logLevel: 'info',
  plugins: [{ name: 'html', setup: (b) => b.onEnd(() => writeHtml()) }],
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('Watching web/src. Run the API (npm run dev) and open http://localhost:4000');
} else {
  await esbuild.build(options);
}
