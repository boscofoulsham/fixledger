// Command-line interface. `main(argv, io)` returns an exit code and never calls process.exit,
// so tests can run it in-process; bin/fixledger.js is a thin wrapper.
//
// Exit codes: 0 ok | 1 findings (verify --ci, check --try failed) | 2 usage or user error
//             70 internal error | 130/143 interrupted

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { applyAgentPlan, planAgentFiles } from './agent.js';
import { describeCheck, runCheck, CHECK_TYPES } from './checks.js';
import { runDemo } from './demo.js';
import { gitDirty, gitHead, gitTopLevel } from './git.js';
import { DIR_NAME, emptyLedger, findRoot, ledgerPaths, loadConfig, loadLedger, saveLedger, withLock, atomicWrite } from './ledger.js';
import { DEFAULT_THRESHOLD } from './match.js';
import { addItems, ciFailures, claim, getItem, removeCheck, reopen, setCheck, verify, wontfix } from './ops.js';
import { parseFeedback } from './parser.js';
import { renderLedgerMd, reportJson, reportText, statusText } from './render.js';
import { STATUSES } from './status.js';
import { UserError, colourEnabled, makePaint, nowIso, ordinal, plural, truncate } from './util.js';

const MAX_INPUT_BYTES = 5 * 1024 * 1024;

export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const TOP_HELP = `fixledger ${VERSION}
Track every fix you asked an AI agent for until it is verified, and recheck every old one on every build.

Usage: fixledger <command> [options]

Commands:
  init [--agent]            create .fixledger/ (--agent also writes a Claude Code skill and an AGENTS.md section)
  add [file|-]              parse a pasted feedback list into items; detects items you have raised before
  list [--status a,b]       list items
  show FB-007               one item with its check and history
  check FB-007 <type>       attach a check: --cmd | --grep | --http | --screensweep
  claim FB-007...           record that the agent says it is done (not verified yet)
  verify [--build label]    run EVERY check, update statuses, print a summary
  report [--md|--json]      summary and per-build history
  wontfix FB-007 --reason   human decision not to fix
  reopen FB-007             put an item back to open
  demo                      run a scripted demo on a bundled sample project in a temp directory

Global options:
  -C, --dir <path>   use the ledger found at/above this directory (default: current directory)
  -h, --help         help (also: fixledger <command> --help)
  -V, --version      print the version

Exit codes: 0 ok, 1 findings (verify --ci found problems; check --try did not pass),
            2 usage or user error, 70 internal error.
Colour is off when output is not a terminal or NO_COLOR is set.
Docs: https://github.com/boscofoulsham/fixledger#readme
`;

const HELP = {
  init: `Usage: fixledger init [--agent] [--force] [--dry-run]

Creates .fixledger/ledger.json (and a .gitignore for the lock file) in the current directory.
Safe to re-run: an existing ledger is never touched.

  --agent     also write ${'.claude/skills/fixledger/SKILL.md'} and an AGENTS.md section telling
              agents to add a check before claiming, claim only after implementing, never hand-edit
              the ledger, and run verify before saying done
  --force     with --agent: replace an existing SKILL.md, or append the section to an existing AGENTS.md
              (your own text is never removed). Without it, existing files are left alone.
  --dry-run   print what would be written, write nothing
`,
  add: `Usage: fixledger add [file|-] [options]

Parses a pasted feedback list (file, "-" or piped stdin) into items. Handles bullets (- * •),
numbering (1. 1) a.), checkboxes, plain lines, nested sub-bullets (kept as detail), headings
(become tags), and skips greetings/sign-offs. Each new item is fuzzy-matched against existing
items; a match is recorded as "re-raised" instead of creating a duplicate.

  --source <label>    where the list came from (default: the file name, or "paste YYYY-MM-DD")
  --tag <tag>         add a tag to every new item (repeatable)
  --threshold <0-1>   match threshold (default ${DEFAULT_THRESHOLD}, or matchThreshold in .fixledger/config.json)
  --dry-run           show the parse and the matches, write nothing
  --json              machine-readable output
`,
  list: `Usage: fixledger list [--status open,failing] [--tag tag] [--json]

Statuses: ${STATUSES.join(', ')}. A * after a status means the item was re-raised by a human after
its check passed (the check may be too weak).
`,
  show: `Usage: fixledger show FB-007 [--json]

Prints one item: text, detail, status, check, last result and history.
`,
  check: `Usage: fixledger check FB-007 <check type> [options]

Attach (or replace) the check that proves an item is fixed. Exactly one type:

  --cmd "<shell command>"     passes when it exits 0. Runs in the ledger's directory.
  --grep "<glob>"             files (relative to the repo, ** and * supported) must match:
      --contains "<regex>"        regex must be found (in at least one file; --all = every file)
      --not-contains "<regex>"    regex must be absent from every file
      -i, --ignore-case
      --allow-no-files            a glob matching nothing passes for --not-contains (default: fails)
  --http <url>                GET the URL
      --expect-status <200|2xx>   (default 200)
      --body-contains <text>      (repeatable)
      --body-not-contains <text>  (repeatable)
  --screensweep <route[:state]>   read screensweep's report.json
      --no-issue <checkId>        no issue with this check id on that route/state
      --text-visible <text>       the text appears on that route/state
      --report <path>             default ${'.screensweep/report.json'}

Other options:
  --timeout <seconds>   cmd: default 120; http: default 10
  --try                 run the check once and print the result, do not save it (exit 1 if it does not pass)
  --remove              remove the item's check
  --confirm             you reviewed the check after a re-raise and it is right: clear the * marker
  --json
`,
  claim: `Usage: fixledger claim FB-007 [FB-008 ...] [--note "..."]

Record that the agent says the item is done. This is NOT verification: the item becomes
"claimed" (or "unchecked" if it has no check) until "fixledger verify" passes its check.
Records the git HEAD commit when run inside a repository.
`,
  verify: `Usage: fixledger verify [--build <label>] [--only <ids|statuses>] [--ci] [options]

Runs EVERY check of EVERY item that has one (including long-verified items), updates statuses,
and prints: verified, newly regressed, still failing, claimed without a check, open.

  --build <label>     name of this build (default: today's date, or $FIXLEDGER_BUILD). Re-running a
                      label overwrites that build's summary. Runs with --only are not recorded as builds.
  --only <list>       item ids and/or statuses, comma separated or repeated: --only FB-003,failing
  --ci                exit 1 if anything is regressed, failing, claimed without a check, re-raised after
                      verification, or could not run (skipped)
  --allow-skips       with --ci: do not fail on skipped checks (e.g. no screensweep report)
  --timeout <s>       default timeout for cmd checks (default 120, or timeoutSeconds in config.json)
  -v, --verbose       print each command / URL before running it
  --dry-run           list the checks that would run, execute nothing, write nothing
  --allow-outside     run a ledger found outside the current git repository (refused by default)
  --json              machine-readable output

The ledger is code: "cmd" checks run shell commands from .fixledger/ledger.json. Read it (or run
--dry-run) before verifying a repository you did not write.
`,
  report: `Usage: fixledger report [--md | --json]

Summary, items needing attention, and one line per recorded build.
`,
  wontfix: `Usage: fixledger wontfix FB-007 --reason "..."

Human decision not to fix. The reason is required and stored. Checks of wontfix items are skipped.
`,
  reopen: `Usage: fixledger reopen FB-007 [--note "..."]

Put a verified, claimed, failing or wontfix item back to open.
`,
  demo: `Usage: fixledger demo [--keep] [--dir <empty dir>] [--port <n>]

Runs a scripted walk-through on a bundled sample web project: add a feedback list, attach
checks, claim, verify, make a change that breaks one fix, add a second list (re-raised items are
detected), verify again. Works in a temporary directory, which is deleted afterwards.

  --keep        keep the directory and print its path
  --dir <path>  use this directory (must not exist or be empty); implies --keep
  --port <n>    port for the demo's local web server (default 47391; 0 = any free port)
`,
};

/** @typedef {{cwd: string, env: NodeJS.ProcessEnv, stdout: {write: (s: string) => any, isTTY?: boolean}, stderr: {write: (s: string) => any, isTTY?: boolean}, stdin: any}} IO */

// Option parsing uses node:util parseArgs: https://nodejs.org/api/util.html#utilparseargsconfig
/** Parse args for one command; user-facing errors only. */
function parse(cmd, args, options, allowPositionals = true) {
  try {
    return parseArgs({
      args,
      allowPositionals,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'V' },
        dir: { type: 'string', short: 'C' },
        ...options,
      },
    });
  } catch (e) {
    const full = /** @type {Error} */ (e).message;
    const amb = /Option '(--[\w-]+)' argument is ambiguous/.exec(full);
    if (amb) throw new UserError(`${amb[1]} needs a value. If the value starts with "-", write it as ${amb[1]}=<value>.`);
    const msg = full.split('. To specify')[0].split('\n')[0].replace(/\.$/, '');
    throw new UserError(`${msg}. See "fixledger ${cmd} --help".`);
  }
}

/** @param {number} n */
function parseNumber(name, v, { min = 0, max = Infinity, int = false } = {}) {
  const n = Number(v);
  if (v === undefined || v === '' || !Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) {
    throw new UserError(`--${name} must be a ${int ? 'whole ' : ''}number between ${min} and ${max}, got "${v}"`);
  }
  return n;
}

function readInputFile(file, cwd) {
  const p = path.resolve(cwd, file);
  let st;
  try {
    st = fs.statSync(p);
  } catch (e) {
    throw new UserError(`cannot read ${file}: ${/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT' ? 'no such file' : /** @type {Error} */ (e).message}`);
  }
  if (!st.isFile()) throw new UserError(`${file} is not a file`);
  if (st.size > MAX_INPUT_BYTES) throw new UserError(`${file} is larger than ${MAX_INPUT_BYTES / 1024 / 1024} MB`);
  return fs.readFileSync(p, 'utf8');
}

async function readStdin(stdin) {
  const chunks = [];
  let size = 0;
  for await (const c of stdin) {
    size += c.length;
    if (size > MAX_INPUT_BYTES) throw new UserError(`input is larger than ${MAX_INPUT_BYTES / 1024 / 1024} MB`);
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * @param {string[]} argv
 * @param {Partial<IO>} [ioIn]
 * @returns {Promise<number>}
 */
export async function main(argv, ioIn = {}) {
  /** @type {IO} */
  const io = {
    cwd: ioIn.cwd ?? process.cwd(),
    env: ioIn.env ?? process.env,
    stdout: ioIn.stdout ?? process.stdout,
    stderr: ioIn.stderr ?? process.stderr,
    stdin: ioIn.stdin ?? process.stdin,
  };
  const paint = makePaint(colourEnabled(io.stdout, io.env));
  const out = (s = '') => io.stdout.write(`${s}\n`);
  const err = (s = '') => io.stderr.write(`${s}\n`);
  const ctx = { io, paint, out, err };
  try {
    const [first, ...rest] = argv;
    if (first === undefined || first === '-h' || first === '--help' || first === 'help') {
      if (first === 'help' && rest[0] && HELP[rest[0]]) out(HELP[rest[0]]);
      else out(TOP_HELP);
      return first === undefined ? 2 : 0;
    }
    if (first === '-V' || first === '--version') {
      out(VERSION);
      return 0;
    }
    const handler = COMMANDS[first];
    if (!handler) throw new UserError(`unknown command "${first}". Run "fixledger --help".`);
    return await handler(rest, ctx);
  } catch (e) {
    if (e instanceof UserError) {
      err(`fixledger: ${e.message}`);
      return e.code;
    }
    err(`fixledger: internal error: ${/** @type {Error} */ (e).message}`);
    if (io.env.FIXLEDGER_DEBUG) err(String(/** @type {Error} */ (e).stack));
    else err('(set FIXLEDGER_DEBUG=1 for a stack trace; please report this)');
    return 70;
  }
}

/** Handle --help/--version for a command; returns exit code or null. */
function early(cmd, values, ctx) {
  if (values.help) {
    ctx.out(HELP[cmd]);
    return 0;
  }
  if (values.version) {
    ctx.out(VERSION);
    return 0;
  }
  return null;
}

/** Start directory for locating the ledger. */
function startDir(values, ctx) {
  return values.dir ? path.resolve(ctx.io.cwd, values.dir) : ctx.io.cwd;
}

function locate(values, ctx) {
  const start = startDir(values, ctx);
  const root = findRoot(start);
  if (!root) throw new UserError(`no ${DIR_NAME}/ledger.json found in ${start} or above. Run "fixledger init" first.`);
  return { root, start, config: loadConfig(root) };
}

/** Run a mutation under the lock: load, mutate, save, regenerate LEDGER.md. */
async function mutate(root, ctx, fn) {
  return withLock(
    root,
    async () => {
      const doc = loadLedger(root);
      const result = await fn(doc);
      saveLedger(root, doc, renderLedgerMd);
      return result;
    },
    (m) => ctx.err(`fixledger: ${m}`),
  );
}

// ---------------------------------------------------------------- init

async function cmdInit(args, ctx) {
  const { values } = parse('init', args, { agent: { type: 'boolean' }, force: { type: 'boolean' }, 'dry-run': { type: 'boolean' } }, false);
  const e = early('init', values, ctx);
  if (e !== null) return e;
  const root = startDir(values, ctx);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new UserError(`${root} is not a directory`);
  const p = ledgerPaths(root);
  const dry = Boolean(values['dry-run']);
  const exists = fs.existsSync(p.ledger);
  if (exists) ctx.out(`${DIR_NAME}/ledger.json already exists; leaving it untouched.`);
  else if (dry) ctx.out(`would create ${DIR_NAME}/ledger.json and ${DIR_NAME}/.gitignore`);
  else {
    fs.mkdirSync(p.dir, { recursive: true });
    saveLedger(root, emptyLedger(), renderLedgerMd);
    const gi = path.join(p.dir, '.gitignore');
    if (!fs.existsSync(gi)) atomicWrite(gi, 'ledger.lock\n*.tmp\n');
    ctx.out(`created ${DIR_NAME}/ledger.json`);
  }
  if (values.agent) {
    const plan = planAgentFiles(root, { force: values.force });
    for (const entry of plan) {
      const lines = entry.content.split('\n').length - 1;
      if (entry.action === 'skip') ctx.out(`skipped ${entry.path}: ${entry.reason}`);
      else ctx.out(`${dry ? 'would ' : ''}${entry.action === 'append' ? 'append to' : 'write'} ${entry.path} (${lines} lines): ${entry.reason}`);
    }
    if (!dry) applyAgentPlan(root, plan);
  }
  if (dry) ctx.out('dry run: nothing written.');
  else if (!exists) ctx.out('Next: paste a feedback list into a file and run "fixledger add <file>".');
  return 0;
}

// ---------------------------------------------------------------- add

async function cmdAdd(args, ctx) {
  const { values, positionals } = parse('add', args, {
    source: { type: 'string' },
    tag: { type: 'string', multiple: true },
    threshold: { type: 'string' },
    'dry-run': { type: 'boolean' },
    json: { type: 'boolean' },
  });
  const e = early('add', values, ctx);
  if (e !== null) return e;
  if (positionals.length > 1) throw new UserError('add takes one file (or "-" for stdin)');
  const { root, config } = locate(values, ctx);
  const [file] = positionals;
  let text;
  let defaultSource;
  const at = nowIso(ctx.io.env);
  if (file && file !== '-') {
    text = readInputFile(file, startDir(values, ctx));
    defaultSource = path.basename(file);
  } else {
    if (!file && ctx.io.stdin.isTTY) throw new UserError('nothing to read: give a file, pipe text in, or use "-" with stdin');
    text = await readStdin(ctx.io.stdin);
    defaultSource = `paste ${at.slice(0, 10)}`;
  }
  const source = values.source?.trim() || defaultSource;
  const threshold = values.threshold !== undefined ? parseNumber('threshold', values.threshold, { min: 0.01, max: 1 }) : (config.matchThreshold ?? DEFAULT_THRESHOLD);
  const parsed = parseFeedback(text);
  if (parsed.items.length === 0) throw new UserError(`no feedback items found in ${file && file !== '-' ? file : 'the input'}${parsed.skipped.length ? ` (${parsed.skipped.length} line(s) looked like greetings, headings or separators)` : ''}`);
  const dry = Boolean(values['dry-run']);
  const opts = { source, at, threshold, dryRun: dry, extraTags: values.tag };

  const run = (doc) => addItems(doc, parsed.items, opts);
  const outcomes = dry ? run(loadLedger(root)) : await mutate(root, ctx, run);

  const counts = { added: 0, 're-raised': 0, merged: 0, 'already-imported': 0 };
  for (const o of outcomes) counts[o.action] += 1;
  if (values.json) {
    ctx.out(JSON.stringify({ dryRun: dry, source, threshold, outcomes, skipped: parsed.skipped, counts }, null, 2));
    return 0;
  }
  if (dry) ctx.out(ctx.paint('bold', `Dry run: nothing written. Source "${source}", match threshold ${threshold}.`));
  parsed.items.forEach((p, i) => {
    const o = outcomes[i];
    const tags = p.tags.length ? ctx.paint('grey', `  [${p.tags.join(', ')}]`) : '';
    const text = truncate(p.text, 90);
    if (o.action === 'added') ctx.out(`  ${ctx.paint('green', '+')} ${o.id}  ${dry ? 'would add' : 'added'}      ${text}${tags}`);
    else if (o.action === 're-raised') {
      ctx.out(`  ${ctx.paint('yellow', '!')} ${ctx.paint('yellow', dry ? `${o.message} (dry run)` : o.message)}`);
      ctx.out(ctx.paint('grey', `      "${truncate(p.text, 70)}" matches "${truncate(o.matchedText ?? '', 70)}" (similarity ${o.score})`));
    } else if (o.action === 'merged') ctx.out(`  = ${o.message}: ${truncate(p.text, 70)}`);
    else ctx.out(`  = ${o.message}: ${truncate(p.text, 70)}`);
  });
  const parts = [`${counts.added} ${dry ? 'to add' : 'added'}`, `${counts['re-raised']} re-raised`];
  if (counts.merged) parts.push(`${counts.merged} merged within the list`);
  if (counts['already-imported']) parts.push(`${counts['already-imported']} already imported`);
  ctx.out(`${parts.join(', ')}.${parsed.skipped.length ? ` Skipped ${plural(parsed.skipped.length, 'non-item line')}.` : ''}`);
  if (dry && parsed.skipped.length) {
    for (const s of parsed.skipped) ctx.out(ctx.paint('grey', `  skipped line ${s.line} (${s.reason}): ${truncate(s.text, 70)}`));
  }
  return 0;
}

// ---------------------------------------------------------------- list / show

function colourStatus(paint, status, text) {
  const colour = { regressed: 'red', failing: 'red', unchecked: 'yellow', claimed: 'cyan', open: 'grey', verified: 'green', wontfix: 'grey' }[status];
  return paint(colour, text);
}

async function cmdList(args, ctx) {
  const { values } = parse('list', args, { status: { type: 'string', multiple: true }, tag: { type: 'string' }, json: { type: 'boolean' } }, false);
  const e = early('list', values, ctx);
  if (e !== null) return e;
  const { root } = locate(values, ctx);
  const doc = loadLedger(root);
  const wanted = (values.status ?? []).flatMap((s) => s.split(',')).map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const s of wanted) if (!STATUSES.includes(s)) throw new UserError(`unknown status "${s}" (${STATUSES.join(', ')})`);
  let items = [...doc.items].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  if (wanted.length) items = items.filter((i) => wanted.includes(i.status));
  if (values.tag) items = items.filter((i) => i.tags.includes(values.tag));
  if (values.json) {
    ctx.out(JSON.stringify(items, null, 2));
    return 0;
  }
  if (items.length === 0) {
    ctx.out(doc.items.length === 0 ? 'The ledger is empty. Add a list: fixledger add <file>' : 'No items match.');
    return 0;
  }
  for (const i of items) {
    const st = statusText(i).padEnd(10);
    const raised = i.raised > 1 ? ` (raised ${ordinal(i.raised)})` : '';
    ctx.out(`${i.id}  ${colourStatus(ctx.paint, i.status, st)}  ${truncate(i.text.replace(/\s+/g, ' '), 90)}${raised}`);
  }
  return 0;
}

async function cmdShow(args, ctx) {
  const { values, positionals } = parse('show', args, { json: { type: 'boolean' } });
  const e = early('show', values, ctx);
  if (e !== null) return e;
  if (positionals.length !== 1) throw new UserError('show needs one item id, e.g. fixledger show FB-007');
  const { root } = locate(values, ctx);
  const item = getItem(loadLedger(root), positionals[0]);
  if (values.json) {
    ctx.out(JSON.stringify(item, null, 2));
    return 0;
  }
  ctx.out(`${ctx.paint('bold', item.id)}  ${colourStatus(ctx.paint, item.status, statusText(item))}`);
  ctx.out(`  ${item.text}`);
  for (const d of item.detail) ctx.out(`    - ${d}`);
  ctx.out(`source: ${item.source}   created: ${item.created}   raised: ${item.raised}x${item.tags.length ? `   tags: ${item.tags.join(', ')}` : ''}`);
  if (item.suspect) ctx.out('note: re-raised by a human after it was verified/claimed; the check may be too weak (fixledger check ... --confirm if it is right)');
  if (item.wontfixReason) ctx.out(`wontfix reason: ${item.wontfixReason}`);
  ctx.out(`check: ${item.check ? describeCheck(item.check) : 'none'}${item.check?.timeout ? ` (timeout ${item.check.timeout}s)` : ''}`);
  if (item.lastCheck) ctx.out(`last run: build ${item.lastCheck.build}: ${item.lastCheck.outcome}: ${item.lastCheck.detail}`);
  if (item.verifiedBuild) ctx.out(`last verified on build: ${item.verifiedBuild}`);
  ctx.out('history:');
  for (const h of item.history) {
    const move = h.from ? ` (${h.from} -> ${h.to})` : '';
    ctx.out(`  ${h.at}  ${h.event}${h.build ? ` [${h.build}]` : ''}${move}${h.commit ? ` @${h.commit.slice(0, 12)}` : ''}${h.note ? `: ${truncate(h.note, 100)}` : ''}`);
  }
  return 0;
}

// ---------------------------------------------------------------- check

/** Build a check object from CLI flags. */
export function checkFromFlags(v) {
  const kinds = [v.cmd !== undefined && 'cmd', v.grep !== undefined && 'grep', v.http !== undefined && 'http', v.screensweep !== undefined && 'screensweep'].filter(Boolean);
  if (kinds.length !== 1) throw new UserError(`give exactly one check type: ${CHECK_TYPES.map((t) => `--${t}`).join(' | ')} (see "fixledger check --help")`);
  const timeout = v.timeout !== undefined ? parseNumber('timeout', v.timeout, { min: 0.001, max: 86400 }) : undefined;
  /** @type {any} */
  let c;
  switch (kinds[0]) {
    case 'cmd':
      c = { type: 'cmd', cmd: v.cmd };
      break;
    case 'grep':
      c = { type: 'grep', glob: v.grep };
      if (v.contains !== undefined) c.contains = v['contains'];
      if (v['not-contains'] !== undefined) c.notContains = v['not-contains'];
      if (v['ignore-case']) c.ignoreCase = true;
      if (v.all) c.all = true;
      if (v['allow-no-files']) c.allowNoFiles = true;
      break;
    case 'http':
      c = { type: 'http', url: v.http };
      if (v['expect-status'] !== undefined) c.expectStatus = /^\d+$/.test(v['expect-status']) ? Number(v['expect-status']) : v['expect-status'];
      if (v['body-contains']?.length) c.bodyContains = v['body-contains'];
      if (v['body-not-contains']?.length) c.bodyNotContains = v['body-not-contains'];
      break;
    default: {
      const target = v.screensweep;
      const i = target.indexOf(':');
      c = { type: 'screensweep', route: i === -1 ? target : target.slice(0, i) };
      if (i !== -1 && target.slice(i + 1)) c.state = target.slice(i + 1);
      if (v['no-issue'] !== undefined) c.noIssue = v['no-issue'];
      if (v['text-visible'] !== undefined) c.textVisible = v['text-visible'];
      if (v.report !== undefined) c.report = v.report;
    }
  }
  if (timeout !== undefined) c.timeout = timeout;
  return c;
}

async function cmdCheck(args, ctx) {
  const { values, positionals } = parse('check', args, {
    cmd: { type: 'string' },
    grep: { type: 'string' },
    contains: { type: 'string' },
    'not-contains': { type: 'string' },
    'ignore-case': { type: 'boolean', short: 'i' },
    all: { type: 'boolean' },
    'allow-no-files': { type: 'boolean' },
    http: { type: 'string' },
    'expect-status': { type: 'string' },
    'body-contains': { type: 'string', multiple: true },
    'body-not-contains': { type: 'string', multiple: true },
    screensweep: { type: 'string' },
    'no-issue': { type: 'string' },
    'text-visible': { type: 'string' },
    report: { type: 'string' },
    timeout: { type: 'string' },
    try: { type: 'boolean' },
    remove: { type: 'boolean' },
    confirm: { type: 'boolean' },
    json: { type: 'boolean' },
  });
  const e = early('check', values, ctx);
  if (e !== null) return e;
  if (positionals.length !== 1) throw new UserError('check needs one item id, e.g. fixledger check FB-007 --cmd "npm test"');
  const { root } = locate(values, ctx);
  const at = nowIso(ctx.io.env);
  const [idArg] = positionals;

  if (values.remove) {
    const item = await mutate(root, ctx, (doc) => removeCheck(doc, idArg, at));
    ctx.out(`${item.id}: check removed (status now ${item.status}).`);
    return 0;
  }
  if (values.confirm) {
    const item = await mutate(root, ctx, (doc) => {
      const it = getItem(doc, idArg);
      if (!it.suspect) throw new UserError(`${it.id} is not marked as re-raised after verification`);
      delete it.suspect;
      it.history.push({ at, event: 'check-confirmed', note: 'human reviewed the check after a re-raise' });
      return it;
    });
    ctx.out(`${item.id}: marked as reviewed.`);
    return 0;
  }
  const check = checkFromFlags(values);
  if (values.try) {
    getItem(loadLedger(root), idArg);
    const res = await runCheck(check, { root, log: (l) => ctx.err(l) });
    if (values.json) ctx.out(JSON.stringify({ id: idArg, outcome: res.outcome, detail: res.detail }));
    else ctx.out(`${idArg}: ${res.outcome === 'pass' ? ctx.paint('green', 'PASS') : res.outcome === 'skip' ? ctx.paint('yellow', 'SKIP') : ctx.paint('red', 'FAIL')}: ${res.detail} (not saved)`);
    return res.outcome === 'pass' ? 0 : 1;
  }
  const { item, replaced } = await mutate(root, ctx, (doc) => setCheck(doc, idArg, check, at));
  if (values.json) ctx.out(JSON.stringify({ id: item.id, check, status: item.status, replaced }));
  else ctx.out(`${item.id}: check ${replaced ? 'replaced' : 'set'}: ${describeCheck(check)}`);
  return 0;
}

// ---------------------------------------------------------------- claim / wontfix / reopen

async function cmdClaim(args, ctx) {
  const { values, positionals } = parse('claim', args, { note: { type: 'string' }, json: { type: 'boolean' } });
  const e = early('claim', values, ctx);
  if (e !== null) return e;
  if (positionals.length === 0) throw new UserError('claim needs at least one item id, e.g. fixledger claim FB-007');
  const { root } = locate(values, ctx);
  const at = nowIso(ctx.io.env);
  const commit = gitHead(root);
  const dirty = commit ? gitDirty(root) : null;
  const results = await mutate(root, ctx, (doc) => {
    // validate every id first so a typo does not leave a half-applied claim
    for (const id of positionals) {
      const it = getItem(doc, id);
      if (it.status === 'wontfix') throw new UserError(`${it.id} is wontfix; run "fixledger reopen ${it.id}" first`);
    }
    return positionals.map((id) => claim(doc, id, { at, note: values.note, commit, dirty }));
  });
  if (values.json) {
    ctx.out(JSON.stringify(results.map((r) => ({ id: r.item.id, status: r.item.status, noop: r.noop }))));
    return 0;
  }
  const where = commit ? ` (HEAD ${commit.slice(0, 12)}${dirty ? ', uncommitted changes' : ''})` : '';
  for (const { item, noop } of results) {
    if (noop) ctx.out(`${item.id}: already verified; nothing to claim.`);
    else if (item.status === 'unchecked') ctx.out(`${item.id}: claimed, but it has NO CHECK so it is not counted as done. Add one: fixledger check ${item.id} --cmd ...${where}`);
    else ctx.out(`${item.id}: claimed. Run "fixledger verify" to prove it.${where}`);
  }
  return 0;
}

async function cmdWontfix(args, ctx) {
  const { values, positionals } = parse('wontfix', args, { reason: { type: 'string' } });
  const e = early('wontfix', values, ctx);
  if (e !== null) return e;
  if (positionals.length !== 1) throw new UserError('wontfix needs one item id');
  const { root } = locate(values, ctx);
  const at = nowIso(ctx.io.env);
  const item = await mutate(root, ctx, (doc) => wontfix(doc, positionals[0], values.reason ?? '', at));
  ctx.out(`${item.id}: wontfix (${item.wontfixReason}).`);
  return 0;
}

async function cmdReopen(args, ctx) {
  const { values, positionals } = parse('reopen', args, { note: { type: 'string' } });
  const e = early('reopen', values, ctx);
  if (e !== null) return e;
  if (positionals.length !== 1) throw new UserError('reopen needs one item id');
  const { root } = locate(values, ctx);
  const at = nowIso(ctx.io.env);
  const item = await mutate(root, ctx, (doc) => reopen(doc, positionals[0], at, values.note));
  ctx.out(`${item.id}: reopened.`);
  return 0;
}

// ---------------------------------------------------------------- verify

/** Refuse to run a ledger that is not inside the current git repository (or directory). */
export function assertLedgerInsideRepo(root, start) {
  let realRoot;
  let realStart;
  try {
    realRoot = fs.realpathSync(root);
    realStart = fs.realpathSync(start);
  } catch {
    return false;
  }
  const top = gitTopLevel(realStart) ?? realStart;
  return realRoot === top || realRoot.startsWith(top + path.sep);
}

function idList(ids, max = 8) {
  if (ids.length <= max) return ids.join(' ');
  return `${ids.slice(0, max).join(' ')} +${ids.length - max} more`;
}

async function cmdVerify(args, ctx) {
  const { values } = parse(
    'verify',
    args,
    {
      build: { type: 'string' },
      only: { type: 'string', multiple: true },
      ci: { type: 'boolean' },
      'allow-skips': { type: 'boolean' },
      timeout: { type: 'string' },
      verbose: { type: 'boolean', short: 'v' },
      'dry-run': { type: 'boolean' },
      'allow-outside': { type: 'boolean' },
      json: { type: 'boolean' },
    },
    false,
  );
  const e = early('verify', values, ctx);
  if (e !== null) return e;
  const { root, start, config } = locate(values, ctx);
  if (!values['allow-outside'] && !assertLedgerInsideRepo(root, start)) {
    throw new UserError(
      `the ledger at ${root} is outside the current git repository (${gitTopLevel(start) ?? start}). verify runs shell commands stored in the ledger, so it will not run one from elsewhere. Run it from inside that project, or pass --allow-outside if you trust it.`,
    );
  }
  const at = nowIso(ctx.io.env);
  const build = (values.build ?? ctx.io.env.FIXLEDGER_BUILD ?? at.slice(0, 10)).trim();
  if (!build) throw new UserError('--build must not be empty');
  const timeoutS = values.timeout !== undefined ? parseNumber('timeout', values.timeout, { min: 0.001, max: 86400 }) : config.timeoutSeconds;
  const dry = Boolean(values['dry-run']);
  const json = Boolean(values.json);
  const lines = [];
  const say = (s) => (json ? lines.push(s) : ctx.out(s));

  const body = async (doc) => {
    const total = doc.items.filter((i) => i.check && i.status !== 'wontfix').length;
    if (!json) ctx.out(ctx.paint('bold', `${dry ? 'Dry run: ' : ''}Verifying ${plural(total, 'check')} for build "${build}"${dry ? ' (nothing will run)' : ''}`));
    const run = await verify(doc, {
      root,
      build,
      at,
      only: values.only,
      timeoutS,
      verbose: values.verbose,
      dryRun: dry,
      env: ctx.io.env,
      log: (l) => ctx.err(l),
      onResult: (r) => {
        if (json || r.outcome === 'none' && !dry) return;
        const tag = { pass: ctx.paint('green', 'PASS'), fail: ctx.paint('red', 'FAIL'), skip: ctx.paint('yellow', 'SKIP'), none: ctx.paint('grey', 'PLAN') }[r.outcome];
        const move = r.from !== r.to ? ctx.paint('grey', `  (${r.from} -> ${r.to})`) : '';
        const text = r.outcome === 'none' ? (r.check ?? r.detail) : r.detail;
        say(`  ${tag}  ${r.id}  ${truncate(text, 100)}${move}`);
      },
    });
    return run;
  };

  let run;
  if (dry) run = await body(structuredClone(loadLedger(root)));
  else
    run = await withLock(
      root,
      async () => {
        const doc = loadLedger(root);
        const r = await body(doc);
        saveLedger(root, doc, renderLedgerMd);
        r.doc = doc;
        return r;
      },
      (m) => ctx.err(`fixledger: ${m}`),
    );
  const doc = run.doc ?? loadLedger(root);
  const s = run.summary;
  const items = doc.items;
  const ids = (pred) => items.filter(pred).map((i) => i.id);
  const newly = new Set(run.newlyRegressed);
  const rows = [
    ['verified', s.verified, ids((i) => i.status === 'verified')],
    ['newly regressed', run.newlyRegressed.length, run.newlyRegressed],
    ['still regressed', s.regressed - run.newlyRegressed.length, ids((i) => i.status === 'regressed' && !newly.has(i.id))],
    ['still failing', s.failing, ids((i) => i.status === 'failing')],
    ['claimed, no check', s.unchecked, ids((i) => i.status === 'unchecked')],
    ['claimed, not run', s.claimed, ids((i) => i.status === 'claimed')],
    ['open', s.open, ids((i) => i.status === 'open')],
    ['skipped (could not run)', run.skipped.length, run.skipped],
    ['re-raised after verification', s.suspect, ids((i) => i.suspect && i.status !== 'wontfix')],
    ['wontfix', s.wontfix, ids((i) => i.status === 'wontfix')],
  ];
  const failures = ciFailures(s, run, { allowSkips: values['allow-skips'] });
  const exit = values.ci && failures.length > 0 && !dry ? 1 : 0;
  if (json) {
    ctx.out(
      JSON.stringify(
        {
          build,
          dryRun: dry,
          results: run.results,
          summary: s,
          newlyRegressed: run.newlyRegressed,
          skipped: run.skipped,
          ciFailures: values.ci ? failures : undefined,
          exitCode: exit,
        },
        null,
        2,
      ),
    );
    return exit;
  }
  ctx.out('');
  ctx.out(ctx.paint('bold', `Summary for build "${build}" (${plural(s.total, 'item')})`));
  const shown = rows.filter(([label, n]) => n > 0 || ['verified', 'newly regressed', 'still failing', 'claimed, no check', 'open'].includes(label));
  for (const [label, n, list] of shown) {
    const colour = n === 0 ? 'grey' : label === 'verified' ? 'green' : label.includes('regress') || label.includes('failing') ? 'red' : 'yellow';
    ctx.out(`  ${ctx.paint(colour, `${label.padEnd(30)} ${String(n).padStart(3)}`)}${n ? `   ${idList(list)}` : ''}`);
  }
  if (s.unchecked) ctx.out(ctx.paint('yellow', '  Items claimed without a check are NOT counted as done. Add one: fixledger check FB-xxx --cmd ...'));
  if (values.ci) ctx.out(failures.length && !dry ? ctx.paint('red', `CI: failing (${failures.join('; ')}). Exit 1.`) : 'CI: clean.');
  return exit;
}

// ---------------------------------------------------------------- report

async function cmdReport(args, ctx) {
  const { values } = parse('report', args, { md: { type: 'boolean' }, json: { type: 'boolean' } }, false);
  const e = early('report', values, ctx);
  if (e !== null) return e;
  if (values.md && values.json) throw new UserError('choose one of --md and --json');
  const { root } = locate(values, ctx);
  const doc = loadLedger(root);
  if (values.json) ctx.out(JSON.stringify(reportJson(doc), null, 2));
  else ctx.out(reportText(doc, { md: values.md }).replace(/\n$/, ''));
  return 0;
}

// ---------------------------------------------------------------- demo

async function cmdDemo(args, ctx) {
  const { values } = parse('demo', args, { keep: { type: 'boolean' }, port: { type: 'string' }, 'dry-run': { type: 'boolean' } }, false);
  const e = early('demo', values, ctx);
  if (e !== null) return e;
  const port = parseNumber('port', values.port ?? ctx.io.env.FIXLEDGER_DEMO_PORT ?? '47391', { min: 0, max: 65535, int: true });
  const dir = values.dir ? path.resolve(ctx.io.cwd, values.dir) : undefined;
  return runDemo({ out: ctx.out, err: ctx.err, keep: Boolean(values.keep), dir, port, env: ctx.io.env });
}

const COMMANDS = {
  init: cmdInit,
  add: cmdAdd,
  list: cmdList,
  ls: cmdList,
  show: cmdShow,
  check: cmdCheck,
  claim: cmdClaim,
  verify: cmdVerify,
  report: cmdReport,
  wontfix: cmdWontfix,
  reopen: cmdReopen,
  demo: cmdDemo,
};
