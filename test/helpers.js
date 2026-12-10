import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.js';

/** How much slower the machine is than an idle one (other suites running at the same time): timing bounds are multiplied by it. */
export const loadSlack = () => Math.max(1, Math.min(10, os.loadavg()[0] / Math.max(1, os.cpus().length)) * 2);
export const BIN = fileURLToPath(new URL('../bin/fixledger.js', import.meta.url));
export const EXAMPLES = fileURLToPath(new URL('../examples/', import.meta.url));

const made = [];
/** Fresh temp directory (real path), removed at process exit. */
export function tmpDir(prefix = 'fl-test-') {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

/** Write files ({relpath: content}) under dir. */
export function write(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
}

/** Run the CLI in-process. Returns {code, out, err}. */
export async function cli(args, { cwd, input, env = {} } = {}) {
  let out = '';
  let err = '';
  const stdin = {
    isTTY: input === undefined,
    async *[Symbol.asyncIterator]() {
      if (input !== undefined) yield Buffer.from(input);
    },
  };
  const code = await main(args, {
    cwd,
    env: { ...process.env, NO_COLOR: '1', ...env },
    stdout: { write: (s) => (out += s) },
    stderr: { write: (s) => (err += s) },
    stdin,
  });
  return { code, out, err };
}

/** Run the real binary as a child process. */
export function spawnCli(args, { cwd, input, env = {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, ...env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code, out, err }));
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** Local HTTP server on a free port chosen by the OS. handler(req,res). */
export async function serve(handler) {
  const server = http.createServer(handler);
  // port 0: the OS picks a free one, so test runs on one machine (Node 22 and 24 side by side) cannot collide
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { server, port, url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

/** A project dir with an initialised ledger. */
export async function project(files = {}) {
  const dir = tmpDir();
  write(dir, files);
  const r = await cli(['init'], { cwd: dir });
  if (r.code !== 0) throw new Error(r.err);
  return dir;
}

/**
 * parseFeedback for tests that paste a CSV: the user would pass --csv when the parser hints that the paste looks like one, so the
 * wrapper does the same. Any other paste is read exactly as it is.
 * @param {(t: string, o?: any) => any} parse
 */
export function csvAware(parse) {
  return (t, o = {}) => parse(t, { csv: Boolean(parse(t, {}).hint), ...o });
}
