// `fixledger demo`: a scripted walk-through on the bundled sample project, in a temp directory.
// Every step runs the real CLI as a child process and prints its real output.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXAMPLES = fileURLToPath(new URL('../examples/', import.meta.url));
const BIN = fileURLToPath(new URL('../bin/fixledger.js', import.meta.url));

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

/** Static file server for the sample app, plus /health. */
function startServer(dir, port) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":"ok"}');
      return;
    }
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.resolve(dir, rel);
    if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    const tryListen = (p, fallback) => {
      server.once('error', (e) => {
        if (fallback && /** @type {NodeJS.ErrnoException} */ (e).code === 'EADDRINUSE') tryListen(0, false);
        else reject(e);
      });
      server.listen(p, '127.0.0.1', () => resolve(server));
    };
    tryListen(port, true);
  });
}

/** Shell-ish quoting for display only. */
function show(args) {
  return args.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`)).join(' ');
}

/**
 * @param {{out: (s?: string) => void, err: (s?: string) => void, keep: boolean, dir?: string, port: number, env: NodeJS.ProcessEnv}} o
 */
export async function runDemo(o) {
  let work;
  let made = false;
  if (o.dir) {
    if (fs.existsSync(o.dir) && fs.readdirSync(o.dir).length > 0) {
      o.err(`fixledger: --dir ${o.dir} is not empty; the demo will not write into it.`);
      return 2;
    }
    fs.mkdirSync(o.dir, { recursive: true });
    work = fs.realpathSync(o.dir);
  } else {
    work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fixledger-demo-')));
    made = true;
  }
  fs.cpSync(path.join(EXAMPLES, 'recipe-app'), work, { recursive: true });
  fs.copyFileSync(path.join(EXAMPLES, 'feedback-build-1.txt'), path.join(work, 'feedback-build-1.txt'));
  fs.copyFileSync(path.join(EXAMPLES, 'feedback-build-2.txt'), path.join(work, 'feedback-build-2.txt'));

  const server = await startServer(work, o.port);
  const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
  const base = `http://127.0.0.1:${addr.port}`;
  let failed = false;

  /** @param {string[]} args @param {number} [expect] */
  const step = (args, expect = 0) =>
    new Promise((resolve) => {
      o.out(`$ fixledger ${show(args)}`);
      const child = spawn(process.execPath, [BIN, ...args], { cwd: work, env: { ...o.env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
      let buf = '';
      child.stdout.on('data', (d) => (buf += d));
      child.stderr.on('data', (d) => (buf += d));
      child.on('close', (code) => {
        if (buf) o.out(buf.replace(/\n$/, ''));
        if (code !== expect) {
          failed = true;
          o.err(`demo step failed: exit ${code}, expected ${expect}`);
        }
        o.out('');
        resolve(code);
      });
    });
  const say = (s) => o.out(`# ${s}`);

  try {
    say('Build 1: the founder pastes a feedback list for the sample recipe app.');
    await step(['init']);
    await step(['add', 'feedback-build-1.txt']);

    say('Give each item a check. Some are greps, one runs a script, one hits a URL. FB-007 and FB-010 get none.');
    await step(['check', 'FB-001', '--grep', 'index.html', '--contains', '<title>Recipe Box</title>']);
    await step(['check', 'FB-002', '--grep', 'index.html', '--contains', 'placeholder="Search recipes"']);
    await step(['check', 'FB-003', '--grep', 'style.css', '--regex', '--contains', 'min-height:\\s*44px']);
    await step(['check', 'FB-004', '--grep', 'index.html', '--not-contains', 'id="debug-banner"']);
    await step(['check', 'FB-005', '--grep', 'app.js', '--regex', '--contains', '\\bml\\b']);
    await step(['check', 'FB-006', '--grep', 'index.html', '--contains', 'id="print-btn"']);
    await step(['check', 'FB-008', '--cmd', 'node scripts/check-time.mjs']);
    await step(['check', 'FB-009', '--grep', 'index.html', '--contains', 'id="theme-toggle"']);
    await step(['check', 'FB-011', '--http', `${base}/health`, '--expect-status', '200', '--body-contains', '"status":"ok"']);

    say('The agent says it did nine of them.');
    await step(['claim', 'FB-001', 'FB-002', 'FB-003', 'FB-004', 'FB-005', 'FB-006', 'FB-007', 'FB-008', 'FB-011', '--note', 'build 1']);
    await step(['verify', '--build', 'build-1']);

    say('Build 2: the agent fixes the print button, but a refactor also shortens the search placeholder.');
    const indexPath = path.join(work, 'index.html');
    let html = fs.readFileSync(indexPath, 'utf8');
    html = html.replace('placeholder="Search recipes"', 'placeholder="Search"').replace('</main>', '  <button id="print-btn">Print recipe</button>\n  </main>');
    fs.writeFileSync(indexPath, html);
    o.out('(edited index.html: placeholder is now "Search"; added <button id="print-btn">)');
    o.out('');

    say('The founder pastes the build 2 list. A line carried over word for word is merged; plausible repeats are added with a "?" for triage.');
    await step(['add', 'feedback-build-2.txt']);
    say('Triage in one go: one compact line per item, then one decisions file. FB-014 is the favourite star again; the others are new requests.');
    await step(['triage', '--format', 'compact']);
    fs.writeFileSync(path.join(work, 'decisions.txt'), 'FB-012 new\nFB-013 new\nFB-014 link FB-007\nFB-015 new\n');
    o.out('(wrote decisions.txt: FB-012 new, FB-013 new, FB-014 link FB-007, FB-015 new)');
    await step(['triage', '--decide', 'decisions.txt']);
    await step(['verify', '--build', 'build-2', '--ci'], 1);
    await step(['report']);
  } finally {
    await new Promise((r) => server.close(r));
    if (made && !o.keep) fs.rmSync(work, { recursive: true, force: true });
  }
  if (o.keep || o.dir) o.out(`Demo directory kept at ${work}`);
  return failed ? 1 : 0;
}
