#!/usr/bin/env node
// DAWG Studio build: inlines src/style.css (fonts become data: URIs) and src/js/*.js
// into one self-contained HTML file. Zero dependencies, Node 18+.
//
//   node tools/build.mjs             writes index.html (web build: installable app with offline support)
//   node tools/build.mjs --artifact  writes dist/artifact.html (no manifest or service worker, for embedded hosts)
//   node tools/build.mjs --check     checks script syntax and that index.html is up to date (CI)
import { readFileSync, writeFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const args = new Set(process.argv.slice(2));
const read = p => readFileSync(join(root, p), 'utf8');

function build(variant) {
  let css = read('src/style.css').trim();
  css = css.replace(/url\("fonts\/([\w.-]+\.woff2)"\)/g, (_, f) =>
    `url("data:font/woff2;base64,${readFileSync(join(src, 'fonts', f)).toString('base64')}")`);
  const files = readdirSync(join(src, 'js')).filter(f => f.endsWith('.js')).sort();
  const js = files.map(f => read(join('src', 'js', f)).trimEnd()).join('\n');
  if (/<\/script/i.test(js)) throw new Error('src/js must not contain a closing script tag');
  const icon = 'data:image/svg+xml;base64,' + Buffer.from(read('icons/icon.svg')).toString('base64');
  const head = variant === 'web'
    ? '<link rel="manifest" href="manifest.webmanifest">\n<link rel="icon" href="icons/icon.svg" type="image/svg+xml">\n<link rel="apple-touch-icon" href="icons/icon-192.png">'
    : `<link rel="icon" href="${icon}" type="image/svg+xml">`;
  // function replacements: the JS is full of "$" characters that string replacements would mangle
  const html = read('src/shell.html')
    .replace('<!--HEAD-->', () => head)
    .replace('/*__CSS__*/', () => css)
    .replace('/*__JS__*/', () => js);
  return { html, js };
}

function syntaxCheck(js) {
  const dir = mkdtempSync(join(tmpdir(), 'dawg-'));
  const file = join(dir, 'app.js');
  writeFileSync(file, '(() => {\n' + js + '\n})();\n');
  try { execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' }); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

if (args.has('--check')) {
  const { html, js } = build('web');
  syntaxCheck(js);
  const current = existsSync(join(root, 'index.html')) ? read('index.html') : '';
  if (current !== html) {
    console.error('index.html is out of date: run `node tools/build.mjs` and commit the result.');
    process.exit(1);
  }
  console.log('ok: syntax is valid and index.html is up to date');
} else if (args.has('--artifact')) {
  const { html, js } = build('artifact');
  syntaxCheck(js);
  mkdirSync(join(root, 'dist'), { recursive: true });
  writeFileSync(join(root, 'dist', 'artifact.html'), html);
  console.log(`wrote dist/artifact.html (${(html.length / 1024).toFixed(1)} KiB)`);
} else {
  const { html, js } = build('web');
  syntaxCheck(js);
  writeFileSync(join(root, 'index.html'), html);
  console.log(`wrote index.html (${(html.length / 1024).toFixed(1)} KiB)`);
}
