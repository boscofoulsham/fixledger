// Command-line interface. `main(argv, io)` returns an exit code and never calls process.exit,
// so tests can run it in-process; bin/fixledger.js is a thin wrapper.
//
// Exit codes: 0 ok | 1 findings (verify --ci, check --try failed) | 2 usage or user error
//             70 internal error | 129/130/143 interrupted (SIGHUP/SIGINT/SIGTERM)

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { applyAgentPlan, planAgentFiles } from './agent.js';
import { checkProblem, describeCheck, runCheck, unknownScreensweepId, reportCheckIds, CHECK_TYPES } from './checks.js';
import { runDemo } from './demo.js';
import { gitDirty, gitHead, gitTopLevel } from './git.js';
import { DIR_NAME, emptyLedger, findRoot, ledgerPaths, loadConfig, loadLedger, normaliseId, saveLedger, withLock, atomicWrite } from './ledger.js';
import { AUTO_THRESHOLD, TRIAGE_THRESHOLD } from './match.js';
import { addItems, ciFailures, claim, confirmItem, confirmNew, getItem, isMarked, linkItems, moreCandidates, pendingTriage, selectItems, reraiseNote, snap, removeCheck, removeItems, reopen, setCheck, splitItem, supersede, verify, withdraw, wontfix } from './ops.js';
import { parseList, parseTable } from './parser.js';
import { closedRule, maskDeep, maskEmails } from './tables.js';
import { renderLedgerMd, reportJson, reportText, statusText } from './render.js';
import { STATUSES } from './status.js';
import { UserError, colourEnabled, makePaint, nowIso, ordinal, plural, truncate } from './util.js';

const MAX_INPUT_BYTES = 5 * 1024 * 1024;
const MAX_INPUT_LINES = 20000;

export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const TOP_HELP = `fixledger ${VERSION}
Track every fix you asked an AI agent for until it is verified, and recheck every old one on every build.

Usage: fixledger <command> [options]

Commands:
  init [--agent]            create .fixledger/ (--agent also writes a Claude Code skill and an AGENTS.md section)
  add [file|-]              add a plain list (one request per line) or a table (--csv --column); merges obvious repeats, flags possible ones
  confirm FB-031            a tester said it works: note it on the item (no status change)
  triage                    list items that may be an earlier item raised again
  link FB-031 FB-007        FB-031 is the same request as FB-007: record it as raised again
  new FB-031                FB-031 is a different request: clear its triage flag
  split FB-007 --event 3    undo a wrong merge: that repeat becomes its own item again
  supersede FB-050 FB-026   FB-050 asks for the opposite of FB-026: close FB-026 as superseded
  withdraw FB-007 --quote   the user withdrew FB-007: close it with their own words as the reason
  remove FB-031...          delete items that should not exist (parse junk); --dry-run first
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
  -C, --dir <path>   use the ledger found at/above this directory (default: current directory). Only the ledger follows -C:
                     a file you name (add feedback.txt, triage --decide file) is read from the current directory
  -h, --help         help (also: fixledger <command> --help)
  -V, --version      print the version

Exit codes: 0 ok, 1 findings (verify --ci found problems; check --try did not pass),
            2 usage or user error, 70 internal error, 129/130/143 stopped by SIGHUP/SIGINT/SIGTERM.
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

Adds feedback to the ledger. It reads exactly two forms of input.

1. A plain list: one request per line. A leading marker (- * + \u2022 1. 1)) and a checkbox are taken off, blank lines are
   ignored, and "## Section" headings set the place (a tag) of the lines below them. Every other line is an item. There is
   no chat, email, quote or confirmation parsing: turn messy feedback (chats, emails, TestFlight, forms) into this list
   first, one request per line, in the tester's own words. The instructions from "fixledger init --agent" tell your coding
   agent how. A line that looks like a pasted chat or email is still added, with one warning.
2. A table, ONLY when each cell is already one request (a tracker export with one title per row): a .csv or .tsv file, or any
   input with --csv. Name the column(s) that hold requests with --column "<header>" (repeatable). Nothing is guessed. Each
   non-empty cell is an item; an empty cell is skipped with a trace; a cell with line breaks is one item. A form or
   spreadsheet whose answers can hold several requests ("The PDF cuts the last line. Also the cover page has the wrong
   date") must be converted to a plain list first, one request per line: the instructions from "fixledger init --agent"
   tell your coding agent how. With --status-column "<header>" a row whose status cell is ${closedRule()} is not added: it is noted as
   "closed in tracker (<status>)" on the item it matches.

Each new item is compared with the existing items in two tiers:
  - the same sentence is recorded as "re-raised": the same characters after trimming the line and a leading list marker and folding runs of spaces, tabs, no-break spaces and zero-width characters,
    under the same heading. Case, punctuation, accents, symbols and emoji all count;
  - a plausible repeat, or an exact match under another heading, is added as a new item marked "?" with its top 3
    candidates. Run "fixledger triage", then "fixledger link" or "fixledger new" for each. verify --ci fails while any item
    needs triage.
A tester who says something works is not a line of the list: run "fixledger confirm FB-007 --note ..." instead.
A paste that is byte-identical to one already imported the same day is not imported again; use --reimport to import it anyway.
Email addresses are masked (a***@example.com) before anything is stored or shown.

  --source <label>    where the list came from (default: the file name, or "paste <date>")
  --tag <tag>         add a tag to every new item (repeatable)
  --csv               read the input as a table (a .csv or .tsv file is read as one without it)
  --column <header>   a table column that holds requests (repeatable; the whole header, capitals do not matter)
  --status-column <header>   a table column that says whether the row is closed
  --reimport          import a paste even though a byte-identical one was imported today
  --threshold <0.75-1>  kept for old scripts: automatic merging is exact identity only, so it changes nothing
  --dry-run           show what would happen, write nothing
  --json              machine-readable output
`,
  confirm: `Usage: fixledger confirm FB-007 [FB-008 ...] [--note "<the tester's words>"]

A tester said this works. It is written to the item's history, with the note, and changes nothing else: no status moves
and nothing is verified (only a passing check verifies). Use it instead of putting "X works now" in a list.
`,
  supersede: `Usage: fixledger supersede FB-new FB-old

FB-new is a request that cancels FB-old (for example "remove the round-end sound" after "add a round-end
sound"). FB-old is closed as wontfix with the reason "superseded by FB-new" and the user's wording, so
it stops failing every build. FB-new stays as a normal item. Use it only when the user asked for the
change, and say so in the item text; if in doubt, ask them.
An item marked * (the user reported it broken again) is refused unless a PERSON passes --confirm; agents never do.
`,
  withdraw: `Usage: fixledger withdraw FB-old (--quote "<the user's words>" | --from FB-msg)

The user took back a request ("don't bother with negative marking"). FB-old is closed as wontfix with
their own words as the reason. --from FB-msg uses the text of the item that holds the withdrawal
message as the quote and removes that item (it is not work). Never invent a quote.
An item marked * (the user reported it broken again) is refused unless a PERSON passes --confirm; agents never do.
`,
  triage: `Usage: fixledger triage [--more] [--format compact] [--decide <file>] [--json]

Lists items added with a "?" because they may be an earlier item raised again, with the top 3
candidates and their scores. Decide each one:

  fixledger link FB-031 FB-007   same request: FB-031 is merged into FB-007 (raised one more time)
  fixledger new FB-031           different request: keep it as its own item
  fixledger remove FB-031        not a request at all (greeting, title line, "X works now", sign-off)

Candidates marked "possible opposite", "possible over-correction/opposite" or "possible narrower or
broader request" have almost the same words but may mean the opposite ("stop autoplaying X" vs
"autoplay X"), a complaint that a fix went too far ("too big now" vs "make it bigger") or a
different scope ("list" vs "list item"): read them before linking. If the right item is not among the 3 shown, --more shows
up to 10, and "fixledger list" shows everything.

  --format compact    one line per pending item, with its candidates and labels
  --decide <file>     apply decisions from a file, one per line, all or nothing:
                        FB-031 link FB-007
                        FB-032 new
                        FB-033 remove
                        FB-034 supersedes FB-010      (FB-034 cancels FB-010)
                        FB-035 withdraws FB-010       (FB-035 is the user's withdrawal of FB-010)

Items marked "check this one" are table rows whose status cell starts with a closed word but says more
("Done - not for me"): "new" keeps one as an open request, "remove" deletes it.

Exit code is 0; the list is empty when nothing is pending.
`,
  link: `Usage: fixledger link FB-new FB-existing [--force] [--confirm]

FB-new is the same request as FB-existing. FB-new can be waiting for triage or any plain open item
without a check (a duplicate you spot later). --force merges an item that has a check or is not open (claimed, failing, verified, regressed, wontfix). FB-new is removed and FB-existing
is recorded as raised again, with the new wording kept as an alias. If FB-existing was verified or
claimed with a check it is marked. A marked item that is linked into another leaves that one marked too; when either item is marked and FB-existing is not open, verified or regressed (claimed, failing, wontfix), a PERSON must pass --confirm (agents never do; decide lines never carry it, so they refuse). A verified item becomes "regressed (reported)" until verify runs its
check, and stays "open*" when the check passes (the check may be too weak).
`,
  split: `Usage: fixledger split FB-007 --event 3
       fixledger split FB-007 "the wording"

Undo a wrong merge. The wording was recorded as a repeat of FB-007 (by add, or by link) but is a different
request. --event takes the number "fixledger show FB-007" prints next to that repeat (the form to use for
anything that was pasted: nothing typed back is ever interpreted by a shell). What happens:
  - the wording becomes an item of its own (FB-0xx), open, tagged only with the headings it was raised under;
  - FB-007 goes back exactly to what it was before that repeat (verified stays verified, with its check),
    its raised count and wording are put back, unless a later claim or repeat changed it, and a check that now
    fails still shows as failing;
  - the two are marked as different requests: neither's wording is merged into the other automatically, they
    only appear as candidates for triage.
`,
  new: `Usage: fixledger new FB-031

FB-031 (waiting for triage) is a different request from its candidates. Clears the "?" flag.
`,
  remove: `Usage: fixledger remove FB-031 [FB-032 ...] [--reason "..."] [--dry-run] [--force] [--confirm]

Delete items that should never have been items (for example a heading or greeting the parser
took for a fix). The id, text and reason are kept in the ledger's "removed" list. Ids are not reused.

An item that has anything recorded on it (a check, a claim, a verification, a repeat or a
re-raise marker, or text kept under it) is refused unless you pass --force: removing it deletes that
record too. The refusal says what would go. With --force it is kept in "removed".

  --reason <text>   why (default "removed by hand")
  --dry-run         show what would be removed (or refused), change nothing
  --force           remove an item that has a check, a claim, a verification or a marker
  --confirm         for a PERSON only: also remove an item marked * (reported broken again); agents never pass it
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
      --contains "<text>"         text must be found (in at least one file; --all = every file)
      --not-contains "<text>"     text must be absent from every file
      --regex                     treat --contains/--not-contains as regular expressions
                                  (default: literal text, so "Price: $0.00" and "Save (draft)" work)
      -i, --ignore-case
      --allow-no-files            a glob matching nothing passes for --not-contains (default: fails)
  --http <url>                GET the URL
      --expect-status <200|2xx>   (default 200)
      --body-contains <text>      (repeatable)
      --body-not-contains <text>  (repeatable)
  --screensweep <route[:state]>   read screensweep's report.json
      --no-issue <checkId>        no issue with this check id on that route/state (a misspelt id is refused;
                                  --allow-unknown-id accepts an id from a newer screensweep)
      --text-visible <text>       the text appears on that route in EVERY swept state (or the one you name)
      --any-state                 with --text-visible: one state showing it is enough
      --report <path>             default ${'.screensweep/report.json'}

Other options:
  --timeout <seconds>   cmd: default 120; http: default 10
  --try                 run the check once and print the result, do not save it (exit 1 if it does not pass)
  --remove              remove the item's check
  --force               replace an existing check (without it, a second check is refused)
  --add                 keep the existing check and require this one too (all must pass)
  --confirm             for a HUMAN: you reviewed the check after a re-raise and it is right; clears the *
                        marker. Attaching or replacing a check never clears it. Agents must not run this.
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

  --build <label>     name of this build (default: today's date, then date-2, date-3 for later runs
                      the same day; or $FIXLEDGER_BUILD). Re-running an explicit label overwrites that build's summary. Runs with --only are not recorded as builds.
  --only <list>       item ids and/or statuses, comma separated or repeated: --only FB-003,failing
  --ci                exit 1 if anything is regressed, failing, claimed without a check, open without a
                      check, re-raised after verification, waiting for triage, or could not run (skipped)
  --allow-skips       with --ci: do not fail on skipped checks (e.g. no screensweep report)
  --allow-unchecked   with --ci: do not fail on open items that have no check yet
  --timeout <s>       default timeout for cmd checks (default 120, or timeoutSeconds in config.json)
  -v, --verbose       print each command / URL before running it
  --dry-run           list the checks that would run, execute nothing, write nothing
                      with --ci the verdict is on what is recorded, because no check runs (that is the point of a dry run): it
                      fails (exit 1) for a marked, regressed, failing or waiting item. A marked item or one waiting for triage
                      fails a real run too; a failing or regressed item may pass when its check runs, and a real run can find
                      new failures, so the two can differ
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
An item marked * (the user reported it broken again) is refused unless a PERSON passes --confirm; agents never do.
`,
  reopen: `Usage: fixledger reopen FB-007 [--note "..."]

Put a verified, claimed, failing or wontfix item back to open.
`,
  demo: `Usage: fixledger demo [--keep] [--dir <empty dir>] [--port <n>]

Runs a scripted walk-through on a bundled sample web project: add a feedback list, attach
checks, claim, verify, make a change that breaks one fix, add a second list (re-raised items are
detected, a borderline one goes to triage), verify again. Works in a temporary directory, which is deleted afterwards.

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
    const r = parseArgs({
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
    // Email addresses typed in a flag (--source, --tag, --note, --reason, --quote, --build ...) are masked before anything is
    // stored or printed. The flags of `check` define code (a command, a text to search for): they are stored as written.
    if (cmd !== 'check') {
      for (const [k, v] of Object.entries(r.values)) {
        // a file name or a header name is used as typed (anything printed is masked on the way out)
        if (k === 'dir' || k === 'decide' || k === 'column' || k === 'status-column') continue;
        if (typeof v === 'string') r.values[k] = maskEmails(v);
        else if (Array.isArray(v)) r.values[k] = v.map((x) => (typeof x === 'string' ? maskEmails(x) : x));
      }
    }
    return r;
  } catch (e) {
    const full = /** @type {Error} */ (e).message;
    const amb = /Option '(--[\w-]+)' argument is ambiguous/.exec(full);
    if (amb) throw new UserError(`${amb[1]} needs a value. If the value starts with "-", write it as ${amb[1]}=<value>.`);
    const msg = full.split('. To specify')[0].split('\n')[0].replace(/\.$/, '');
    throw new UserError(`${msg}. See "fixledger ${cmd} --help".`);
  }
}

/** Options every command that changes the ledger accepts. */
const WRITE_OPTS = { 'allow-outside': { type: 'boolean' } };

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
    throw new UserError(`cannot read ${file}: ${/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT' ? `no such file (looked for ${p}; a file name is relative to the current directory, not to -C)` : /** @type {Error} */ (e).message}`);
  }
  if (!st.isFile()) throw new UserError(`${file} is not a file`);
  if (st.size > MAX_INPUT_BYTES) throw new UserError(`${file} is larger than ${MAX_INPUT_BYTES / 1024 / 1024} MiB`);
  return decodeInput(fs.readFileSync(p), file);
}

/**
 * Bytes to text. A UTF-16 file (a Windows PowerShell 5 redirect writes one) is decoded; a binary file is refused.
 * @param {Buffer} buf @param {string} name
 */
export function decodeInput(buf, name) {
  if (buf.length >= 4 && ((buf[0] === 0xff && buf[1] === 0xfe && buf[2] === 0 && buf[3] === 0) || (buf[0] === 0 && buf[1] === 0 && buf[2] === 0xfe && buf[3] === 0xff))) throw new UserError(`${name} is UTF-32, which fixledger does not read: save it as UTF-8 and add it again`);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  const sample = buf.subarray(0, 4096);
  let nuls = 0;
  let oddNuls = 0;
  for (let i = 0; i < sample.length; i++) if (sample[i] === 0) { nuls++; if (i % 2 === 1) oddNuls++; }
  // UTF-16 without a BOM: ASCII text has a zero byte in every second position (odd for little endian, even for big endian)
  if (nuls >= sample.length / 4 && oddNuls >= nuls * 0.9) return buf.toString('utf16le');
  if (nuls >= sample.length / 4 && nuls - oddNuls >= nuls * 0.9) return Buffer.from(buf.subarray(0, buf.length - (buf.length % 2))).swap16().toString('utf16le');
  const text = buf.toString('utf8');
  const bad = (text.match(/\uFFFD/g) ?? []).length;
  const lineCount = text.split('\n').reduce((n, l) => n + (l.trim() ? 1 : 0), 0);
  if (lineCount > MAX_INPUT_LINES) throw new UserError(`${name} has ${lineCount} non-blank lines; one paste is limited to ${MAX_INPUT_LINES} (a list of that size takes minutes to add). Split it into files and add them one at a time.`);
  if (nuls > 0 || bad > Math.max(8, text.length / 20)) throw new UserError(`${name} looks like a binary file, not text (${nuls > 0 ? 'it contains NUL bytes' : 'it is not valid UTF-8'}). Save the feedback as plain text and try again.`);
  return text;
}

async function readStdin(stdin) {
  const chunks = [];
  let size = 0;
  for await (const c of stdin) {
    size += c.length;
    if (size > MAX_INPUT_BYTES) throw new UserError(`input is larger than ${MAX_INPUT_BYTES / 1024 / 1024} MiB`);
    chunks.push(c);
  }
  return decodeInput(Buffer.concat(chunks), 'the input');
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
  // pasted text is shown as text: a control character (an escape sequence that sets the terminal title or clears the screen) is shown as U+FFFD; only our own colour codes pass
  // eslint-disable-next-line no-control-regex
  const safe = (s) => String(s).replace(/\r\n?/g, '\u21b5').replace(/\u001b(?!\[[0-9;]*m)|[\u0000-\u0008\u000b-\u001a\u001c-\u001f\u007f-\u009f]/g, '\ufffd');
  const out = (s = '') => io.stdout.write(`${safe(maskEmails(s))}\n`);
  const err = (s = '') => io.stderr.write(`${safe(maskEmails(s))}\n`);
  // JSON is built from values that are masked first; the serialised text is never searched for addresses
  const json = (v, indent) => io.stdout.write(`${safe(JSON.stringify(maskDeep(v), null, indent))}\n`);
  const ctx = { io, paint, out, err, json };
  const dashDash = argv.indexOf('--');
  const wantsJson = (dashDash < 0 ? argv : argv.slice(0, dashDash)).some((a) => a === '--json' || a.startsWith('--json='));
  try {
    // -C/--dir is a global option: accepted before the command as well as after it
    let args = argv;
    const lead = [];
    while (args.length && /^(?:-C|--dir)(?:=.*)?$|^-C.+/.test(args[0])) {
      if (args.length === 1 && !/^-C.+/.test(args[0]) && !args[0].includes('=')) throw new UserError(`${args[0]} needs a directory`);
      if (/^-C.+/.test(args[0]) || args[0].includes('=')) { lead.push(args[0]); args = args.slice(1); } else { lead.push(args[0], ...(args[1] === undefined ? [] : [args[1]])); args = args.slice(2); }
    }
    const [first, ...restArgs] = args;
    const rest = first !== undefined && COMMANDS[first] ? [...restArgs, ...lead] : restArgs;
    if (first === undefined || first === '-h' || first === '--help' || first === 'help') {
      const text = first === 'help' && rest[0] && HELP[rest[0]] ? HELP[rest[0]] : TOP_HELP;
      if (wantsJson) json({ help: text });
      else out(text);
      return first === undefined ? 2 : 0;
    }
    if (first === '-V' || first === '--version') {
      if (wantsJson) json({ version: VERSION });
      else out(VERSION);
      return 0;
    }
    const handler = COMMANDS[first];
    if (!handler) throw new UserError(`unknown command "${first}". Run "fixledger --help".`);
    return await handler(rest, ctx);
  } catch (e) {
    if (e instanceof UserError) {
      err(`fixledger: ${e.message}`);
      // with --json a script reads stdout: it gets an error object there (the message stays on stderr too)
      if (wantsJson) json({ error: e.message, code: e.code });
      return e.code;
    }
    err(`fixledger: internal error: ${/** @type {Error} */ (e).message}`);
    if (wantsJson) json({ error: `internal error: ${/** @type {Error} */ (e).message}`, code: 70 });
    if (io.env.FIXLEDGER_DEBUG) err(String(/** @type {Error} */ (e).stack));
    else err('(set FIXLEDGER_DEBUG=1 for a stack trace; please report this)');
    return 70;
  }
}

/** Handle --help/--version for a command; returns exit code or null. */
function early(cmd, values, ctx) {
  if (values.help) {
    if (values.json) ctx.json({ help: HELP[cmd] });
    else ctx.out(HELP[cmd]);
    return 0;
  }
  if (values.version) {
    if (values.json) ctx.json({ version: VERSION });
    else ctx.out(VERSION);
    return 0;
  }
  return null;
}

/** Start directory for locating the ledger. */
function startDir(values, ctx) {
  return values.dir ? path.resolve(ctx.io.cwd, values.dir) : ctx.io.cwd;
}

/**
 * Find the ledger. For commands that change it, refuse a ledger outside the current git
 * repository (a stray ledger in a parent directory would otherwise be modified silently).
 */
function locate(values, ctx, { write = false } = {}) {
  const start = startDir(values, ctx);
  const root = findRoot(start);
  if (!root) throw new UserError(`no ${DIR_NAME}/ledger.json found in ${start} or above. Run "fixledger init" first.`);
  if (write && !values['allow-outside'] && !assertLedgerInsideRepo(root, start, { lenient: true })) {
    throw new UserError(`the ledger at ${root} is outside the current git repository (${gitTopLevel(start) ?? start}), so this command will not change it. Run it from inside that project, or pass --allow-outside.`);
  }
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
    if (!fs.existsSync(gi)) atomicWrite(gi, 'ledger.lock\n*.tmp\ninbox/\n');
    ctx.out(`created ${DIR_NAME}/ledger.json`);
  }
  if (values.agent) {
    // pasted lists written for `fixledger add` are scratch files, not part of the record
    const gi = path.join(p.dir, '.gitignore');
    if (!dry && fs.existsSync(gi) && !/^inbox\/?$/m.test(fs.readFileSync(gi, 'utf8'))) atomicWrite(gi, `${fs.readFileSync(gi, 'utf8').replace(/\n*$/, '\n')}inbox/\n`);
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

/** A source label not yet used by an earlier import (default labels only). */
function uniqueSource(doc, label) {
  const used = new Set((doc.imports ?? []).map((i) => i.source).concat(doc.items.map((i) => i.source)));
  if (!used.has(label)) return label;
  let n = 2;
  while (used.has(`${label} (${n})`)) n += 1;
  return `${label} (${n})`;
}

async function cmdAdd(args, ctx) {
  const { values, positionals } = parse('add', args, {
    ...WRITE_OPTS,
    source: { type: 'string' },
    tag: { type: 'string', multiple: true },
    threshold: { type: 'string' },
    reimport: { type: 'boolean' },
    csv: { type: 'boolean' },
    column: { type: 'string', multiple: true },
    'status-column': { type: 'string' },
    'dry-run': { type: 'boolean' },
    json: { type: 'boolean' },
  });
  const e = early('add', values, ctx);
  if (e !== null) return e;
  if (positionals.length > 1) throw new UserError('add takes one file (or "-" for stdin)');
  const { root, config } = locate(values, ctx, { write: true });
  const [file] = positionals;
  let text;
  let defaultSource;
  const at = nowIso(ctx.io.env);
  if (file && file !== '-') {
    text = readInputFile(file, ctx.io.cwd);
    defaultSource = path.basename(file);
  } else {
    if (!file && ctx.io.stdin.isTTY) throw new UserError('nothing to read: give a file, pipe text in, or use "-" with stdin');
    text = await readStdin(ctx.io.stdin);
    defaultSource = `paste ${at.slice(0, 10)}`;
  }
  const threshold = values.threshold !== undefined ? parseNumber('threshold', values.threshold, { min: AUTO_THRESHOLD, max: 1 }) : Math.max(config.matchThreshold ?? AUTO_THRESHOLD, AUTO_THRESHOLD);
  const ext = file && file !== '-' ? /\.(csv|tsv)$/i.exec(file)?.[1]?.toLowerCase() : undefined;
  const asTable = Boolean(values.csv) || Boolean(ext);
  const columns = values.column ?? [];
  if (!asTable && (columns.length > 0 || values['status-column'])) throw new UserError('--column and --status-column read a table: add --csv, or give a .csv or .tsv file');
  const parsed = asTable ? parseTable(text, { sep: ext === 'tsv' ? '\t' : undefined, columns, statusColumn: values['status-column'] }) : parseList(text);
  const where = file && file !== '-' ? file : 'the input';
  if (parsed.lineCount === 0) throw new UserError(`no feedback items found in ${where}`);
  // Nothing became an item: the import is still written (every skipped line, as typed, is in the import record) and the exit is 2.
  const nothing = parsed.items.length === 0 && !parsed.skipped.some((x) => x.confirmed);
  const undecoded = (text.match(/�/g) ?? []).length;
  const dry = Boolean(values['dry-run']);
  const explicit = values.source?.trim();
  let source = explicit || defaultSource;
  const closedRows = parsed.skipped.filter((x) => x.closed).map((x) => ({ line: x.line, text: x.subject ?? x.text, raw: x.raw, closed: true, status: x.closedValue }));
  const opts = { source, at, autoThreshold: threshold, triageThreshold: TRIAGE_THRESHOLD, dryRun: dry, extraTags: values.tag, reimport: Boolean(values.reimport), rawText: text, confirmed: closedRows, trace: { lineCount: parsed.lineCount, skipped: parsed.skipped, headings: parsed.headings } };

  const run = (doc) => {
    if (!explicit) opts.source = source = uniqueSource(doc, defaultSource);
    return addItems(doc, parsed.items, opts);
  };
  const result = dry ? run(loadLedger(root)) : await mutate(root, ctx, run);
  const { outcomes, duplicateOf } = result;

  const counts = { added: 0, 're-raised': 0, 'needs-triage': 0, merged: 0, 'already-imported': 0 };
  for (const o of outcomes) counts[o.action] += 1;
  if (values.json) {
    ctx.json({ dryRun: dry, source, autoThreshold: threshold, outcomes, headings: parsed.headings, skipped: parsed.skipped, closedInTracker: result.confirmed ?? [], counts, duplicateOf, ...(parsed.warning ? { warning: parsed.warning } : {}) }, 2);
    return nothing && !duplicateOf ? 2 : 0;
  }
  if (duplicateOf) {
    ctx.out(ctx.paint('yellow', `Nothing added: this paste is byte-identical to "${duplicateOf.source}", already imported today (${plural(duplicateOf.items, 'item')}). If it was sent again, run it with --reimport to record each item as raised again.`));
    return 0;
  }
  if (undecoded) ctx.out(ctx.paint('yellow', `warning: ${plural(undecoded, 'character')} could not be read as UTF-8 and show as the replacement character (a Windows-1252 file turns £ and € into the same mark). Save the paste as UTF-8 and add it again if the text matters.`));
  if (dry) ctx.out(ctx.paint('bold', `Dry run: nothing written. Source "${source}".`));
  parsed.items.forEach((p, i) => {
    const o = outcomes[i];
    const tags = p.tags.length ? ctx.paint('grey', `  [${p.tags.join(', ')}]`) : '';
    const shown = truncate(p.text, 90);
    if (o.action === 'added') ctx.out(`  ${ctx.paint('green', '+')} ${o.id}  ${dry ? 'would add' : 'added'}      ${shown}${tags}`);
    else if (o.action === 'needs-triage') {
      if (o.unsure) {
        ctx.out(`  ${ctx.paint('yellow', '?')} ${o.id}  ${dry ? 'would add' : 'added'}, check this one (${o.unsure})  ${shown}${tags}`);
        for (const c of o.candidates) ctx.out(ctx.paint('grey', `      it may repeat ${c.id} (score ${c.score}): "${truncate(c.text, 70)}"${c.why ? ` [${c.why}]` : ''}`));
      } else {
        ctx.out(`  ${ctx.paint('yellow', '?')} ${o.id}  ${dry ? 'would add' : 'added'}, needs triage  ${shown}${tags}`);
        for (const c of o.candidates) ctx.out(ctx.paint('grey', `      maybe ${c.id} (score ${c.score}): "${truncate(c.text, 70)}"${c.why ? ` [${c.why}]` : ''}`));
        if (o.likely) ctx.out(ctx.paint('yellow', `      likely a repeat: ${o.likely.id} would be raised ${ordinal(o.likely.raised)} time (now ${o.likely.status}); confirm with "fixledger link ${o.id} ${o.likely.id}"`));
      }
    } else if (o.action === 're-raised') {
      ctx.out(`  ${ctx.paint('yellow', '!')} ${ctx.paint('yellow', dry ? `${o.message} (dry run)` : o.message)}`);
      ctx.out(ctx.paint('grey', `      "${truncate(p.text, 70)}" matches "${truncate(o.matchedText ?? '', 70)}" (score ${o.score})`));
    } else ctx.out(`  = ${o.message}: ${truncate(p.text, 70)}`);
  });
  // every line that was read is shown: a heading is not an item, so it is listed here (and one with nothing under it may be a request typed as a heading)
  for (const h of parsed.headings) ctx.out(ctx.paint('grey', `  heading line ${h.line}: ${truncate(h.text, 70)}${h.items === 0 ? ' (no items under it: if it is a request, write it as a line without "##")' : ''}`));
  const parts = [`${counts.added + counts['needs-triage']} ${dry ? 'to add' : 'added'}`, `${counts['re-raised']} re-raised`];
  const unsureN = outcomes.filter((o) => o.unsure).length;
  const likelyN = outcomes.filter((o) => o.likely).length;
  if (counts['needs-triage'] - unsureN > 0) parts.push(`${counts['needs-triage'] - unsureN} of the new ones need triage${likelyN ? ` (${likelyN} ${likelyN === 1 ? 'looks like a repeat' : 'look like repeats'} of earlier items)` : ''}`);
  if (unsureN) parts.push(`${unsureN} to check`);
  if (counts.merged) parts.push(`${counts.merged} merged within the list`);
  const skippedN = parsed.skipped.length;
  ctx.out(`${parts.join(', ')}.${skippedN ? ` Skipped ${plural(skippedN, 'line')}.` : ''}`);
  for (const c of result.confirmed ?? []) {
    const where = c.match ? `${c.match.id}, ${c.match.status}, status unchanged` : 'matches no item';
    ctx.out(ctx.paint('grey', `  closed in tracker${c.status ? ` (${truncate(c.status, 40)})` : ''} (not an item; the tracker marks it closed, nobody confirmed it; ${where}): "${truncate(c.text, 70)}"`));
  }
  if (parsed.warning) ctx.out(ctx.paint('yellow', `Warning: ${parsed.warning}.`));
  for (const k of parsed.skipped.filter((x) => !x.confirmed)) ctx.out(ctx.paint('grey', `  skipped line ${k.line} (${k.reason}): ${truncate(k.text, 70)}`));
  if (counts['needs-triage'] && !dry) ctx.out(ctx.paint('yellow', 'Next: run "fixledger triage --format compact" and decide each "?" item before working on any of them.'));
  if (nothing) throw new UserError(`no feedback items found in ${where}: ${parsed.lineCount === 1 ? 'the 1 line was' : `all ${parsed.lineCount} lines were`} skipped; ${parsed.lineCount === 1 ? 'it is' : 'they are'} listed above${dry ? '' : ' and written, as typed, to the import record (LEDGER.md, "Lines that did not become items")'}. If one of them is a request, add it again as its own line.`);
  return 0;
}

async function cmdConfirm(args, ctx) {
  const { values, positionals } = parse('confirm', args, { ...WRITE_OPTS, note: { type: 'string' }, json: { type: 'boolean' } });
  const e = early('confirm', values, ctx);
  if (e !== null) return e;
  if (positionals.length === 0) throw new UserError('confirm needs at least one item id, e.g. fixledger confirm FB-007 --note "works on my phone"');
  const { root } = locate(values, ctx, { write: true });
  const at = nowIso(ctx.io.env);
  const done = await mutate(root, ctx, (doc) => {
    for (const id of positionals) getItem(doc, id);
    return positionals.map((id) => confirmItem(doc, id, { at, note: values.note?.trim() || undefined }));
  });
  if (values.json) ctx.json(done.map((i) => ({ id: i.id, status: i.status })));
  else for (const i of done) ctx.out(`${i.id}: confirmed by the user, noted in its history. Status stays ${i.status}${i.status === 'verified' ? '' : ' (only a passing check verifies it)'}.`);
  return 0;
}

// ---------------------------------------------------------------- triage / link / new / remove

const WITHDRAWAL = /\b(?:don'?t bother|do not bother|forget (?:it|about|that)|never ?mind|scrap (?:it|that)|cancel(?:led)?|drop (?:it|that)|no need|not needed|after all|changed my mind|ignore (?:that|the earlier|my earlier))\b/i;

/** The command hints under one pending item. */
function triageHints(item, candidates, ctx, more) {
  const first = candidates[0];
  const unsure = item.triage?.unsure;
  const out = [];
  const opposite = candidates.find((c) => /possible (?:over-correction\/)?opposite/.test(c.why ?? ''));
  const withdrawal = WITHDRAWAL.test(item.text);
  // a row the status column flagged is never offered for removal
  const complaint = item.triage?.gated === true;
  if (unsure) {
    out.push(`    a request, keep it:    fixledger new ${item.id}`);
    if (!complaint) out.push(`    not a request:         fixledger remove ${item.id} --reason "..."`);
    else out.push('    it has a sign of a problem in it: keep it unless a person has read it and says it is not one');
    if (first) out.push(`    a request that repeats ${first.id}: fixledger link ${item.id} ${first.id}`);
  } else {
    out.push(`    same request:      fixledger link ${item.id} ${first ? first.id : 'FB-xxx'}`);
    out.push(`    different request: fixledger new ${item.id}`);
    if (!complaint) out.push(`    added by mistake (not a request): fixledger remove ${item.id} --reason "..."`);
  }
  if (opposite) out.push(`    asks for the opposite of ${opposite.id}: after "fixledger new ${item.id}", run fixledger supersede ${item.id} ${opposite.id}`);
  if (withdrawal) out.push(`    withdraws an earlier request: fixledger withdraw FB-xxx --quote "<their words>" --from ${item.id}`);
  if (!more && !unsure) out.push('    right item not listed? fixledger triage --more, or fixledger list, before choosing "new"');
  return out.map((l) => ctx.paint('grey', l));
}

async function cmdTriage(args, ctx) {
  const { values } = parse('triage', args, { json: { type: 'boolean' }, more: { type: 'boolean' }, format: { type: 'string' }, decide: { type: 'string' }, ...WRITE_OPTS }, false);
  const e = early('triage', values, ctx);
  if (e !== null) return e;
  if (values.format !== undefined && values.format !== 'compact' && values.format !== 'full') throw new UserError('--format must be "compact" or "full"');
  if (values.decide !== undefined) return triageDecide(values, ctx);
  const { root } = locate(values, ctx);
  const doc = loadLedger(root);
  const pending = pendingTriage(doc).map((p) => ({
    item: p.item,
    candidates: values.more
      ? moreCandidates(doc, p.item).map((c) => ({ ...c, target: doc.items.find((x) => x.id === c.id) }))
      : p.candidates.map((c) => ({ ...c, text: c.target.text, status: c.target.status })),
  }));
  if (values.json) {
    ctx.json(pending.map((p) => ({ id: p.item.id, text: p.item.text, unsure: p.item.triage?.unsure ?? null, original: p.item.triage?.original ?? null, candidates: p.candidates.map((c) => ({ id: c.id, score: c.score, text: c.text ?? c.target.text, status: c.status ?? c.target.status, why: c.why ?? '' })) })), 2);
    return 0;
  }
  if (pending.length === 0) {
    ctx.out('Nothing to triage.');
    return 0;
  }
  if (values.format === 'compact') {
    ctx.out(ctx.paint('bold', `${plural(pending.length, 'item')} to triage. Write one decision per line to a file, then: fixledger triage --decide <file>`));
    ctx.out(ctx.paint('grey', '  FB-xxx link FB-yyy | FB-xxx new | FB-xxx remove | FB-xxx supersedes FB-yyy | FB-xxx withdraws FB-yyy (one decision per item; lines starting # are ignored; "remove force" for an item that has a check, a claim or a marker)'));
    for (const { item, candidates } of pending) {
      const cands = candidates.map((c) => `${c.id} ${c.score} ${c.status ?? c.target.status}${c.why ? ` [${c.why}]` : ''}`).join('; ');
      const flags = [];
      if (item.triage?.unsure) flags.push(`UNSURE it is a request (${item.triage.unsure}); original line: "${item.triage.original ?? item.text}"`);
      if (WITHDRAWAL.test(item.text)) flags.push('possible withdrawal');
      ctx.out(`${item.id}  "${truncate(item.text.replace(/\s+/g, ' '), 100)}"${flags.length ? `  {${flags.join('; ')}}` : ''}  =>  ${cands || 'no candidates'}`);
    }
    return 0;
  }
  ctx.out(ctx.paint('bold', `${plural(pending.length, 'item')} to triage. Is each one a repeat of an earlier item?`));
  for (const { item, candidates } of pending) {
    ctx.out('');
    ctx.out(`${ctx.paint('yellow', '?')} ${item.id}  ${truncate(item.text.replace(/\s+/g, ' '), 100)}`);
    if (item.triage?.unsure) ctx.out(ctx.paint('yellow', `    check this one: ${item.triage.unsure}. Original cell: ${JSON.stringify(item.triage.original ?? item.text)}`));
    for (const c of candidates) {
      const text = c.text ?? c.target.text;
      const status = c.status ?? c.target.status;
      ctx.out(`    ${c.id} (score ${c.score}, ${status})  ${truncate(text.replace(/\s+/g, ' '), 90)}${c.why ? ctx.paint('grey', `  [${c.why}]`) : ''}`);
    }
    for (const l of triageHints(item, candidates, ctx, values.more)) ctx.out(l);
  }
  return 0;
}

const DECISION = /^(FB-?\d+|\d+)\s+(link|new|remove|supersedes?|withdraws?)(?:\s+(FB-?\d+|\d+|force))?\s*(?:#.*)?$/i;

/** `triage --decide <file>`: apply one decision per line, all or nothing. */
async function triageDecide(values, ctx) {
  const { root } = locate(values, ctx, { write: true });
  const text = readInputFile(values.decide, ctx.io.cwd);
  const at = nowIso(ctx.io.env);
  const steps = [];
  text.split(/\r\n|\r|\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const m = line.match(DECISION);
    if (!m) throw new UserError(`${values.decide}:${i + 1}: cannot read "${truncate(line, 60)}". Use: FB-031 link FB-007 | new | remove | supersedes FB-010 | withdraws FB-010`);
    const verb = m[2].toLowerCase().replace(/s$/, '');
    if (['link', 'supersede', 'withdraw'].includes(verb) && !m[3]) throw new UserError(`${values.decide}:${i + 1}: "${verb}" needs a second id`);
    if (verb === 'new' && m[3]) throw new UserError(`${values.decide}:${i + 1}: "new" takes no second id`);
    if (verb === 'remove' && m[3] && m[3].toLowerCase() !== 'force') throw new UserError(`${values.decide}:${i + 1}: "remove" takes no second id (only "remove force", for an item that has a check, a claim or a marker)`);
    if (verb !== 'remove' && m[3]?.toLowerCase() === 'force') throw new UserError(`${values.decide}:${i + 1}: "force" only goes with "remove"`);
    const id = normaliseId(m[1]);
    const dup = steps.find((x) => x.id === id);
    if (dup) throw new UserError(`${values.decide}:${i + 1}: ${id} already has a decision on line ${dup.line} (one decision per item; nothing was changed)`);
    steps.push({ line: i + 1, id, verb, other: verb === 'remove' ? undefined : m[3], force: verb === 'remove' && Boolean(m[3]) });
  });
  if (steps.length === 0) throw new UserError(`${values.decide} holds no decisions`);
  const results = await mutate(root, ctx, (doc) => {
    const res = [];
    for (const st of steps) {
      try {
        if (st.verb === 'link') {
          const { target, wasStatus } = linkItems(doc, st.id, st.other, at, { decide: true });
          res.push(`${normaliseId(st.id)} merged into ${target.id}: raised ${ordinal(target.raised)} time (${reraiseNote(target, wasStatus)})`);
        } else if (st.verb === 'new') {
          res.push(`${confirmNew(doc, st.id, at).id} kept as a separate item`);
        } else if (st.verb === 'remove') {
          const [it] = removeItems(doc, [st.id], { at, reason: 'not a request (triage)', force: st.force, decide: true });
          res.push(`${it.id} removed`);
        } else if (st.verb === 'supersede') {
          const { old, fresh } = supersede(doc, st.id, st.other, at, { decide: true });
          res.push(`${old.id} closed: superseded by ${fresh.id}`);
        } else {
          const { item } = withdraw(doc, st.other, undefined, at, st.id, { decide: true });
          res.push(`${item.id} closed: withdrawn by the user (their words: ${item.wontfixReason.replace(/^withdrawn by the user: /, '')})`);
        }
      } catch (e) {
        if (e instanceof UserError) throw new UserError(`${values.decide}:${st.line}: ${e.message} (nothing was changed)`);
        throw e;
      }
    }
    return res;
  });
  if (values.json) {
    ctx.json({ decisions: results, applied: results.length });
    return 0;
  }
  for (const r of results) ctx.out(r);
  ctx.out(`${plural(results.length, 'decision')} applied.`);
  return 0;
}

async function cmdLink(args, ctx) {
  const { values, positionals } = parse('link', args, { ...WRITE_OPTS, force: { type: 'boolean' }, confirm: { type: 'boolean' } });
  const e = early('link', values, ctx);
  if (e !== null) return e;
  if (positionals.length !== 2) throw new UserError('link needs two ids: fixledger link FB-031 FB-007 (the new item, then the existing one)');
  const { root } = locate(values, ctx, { write: true });
  const at = nowIso(ctx.io.env);
  const { target, wasStatus, removed, willRegress, eventNo } = await mutate(root, ctx, (doc) => linkItems(doc, positionals[0], positionals[1], at, { force: Boolean(values.force), confirm: Boolean(values.confirm) }));
  ctx.out(`${removed.id} merged into ${target.id}: raised ${ordinal(target.raised)} time (${reraiseNote(target, wasStatus)}).`);
  if (willRegress) ctx.out(ctx.paint('yellow', `warning: ${target.id} was verified, so this marks it "regressed (reported)": the user is saying it is broken again. If ${removed.id} was praise or a different request, undo it with: fixledger split ${target.id} --event ${eventNo}`));
  if (isMarked(target)) ctx.out(ctx.paint('yellow', `(${target.id} is marked *: the mark stays on it after a split until a person runs "fixledger check ${target.id} --confirm")`));
  return 0;
}

async function cmdSplit(args, ctx) {
  const { values, positionals } = parse('split', args, { ...WRITE_OPTS, event: { type: 'string' } });
  const e = early('split', values, ctx);
  if (e !== null) return e;
  const byEvent = values.event !== undefined;
  if (positionals.length !== (byEvent ? 1 : 2)) throw new UserError('split needs an item id and the repeat to split off: fixledger split FB-007 --event 3 (the number "fixledger show FB-007" prints), or fixledger split FB-007 "the wording"');
  const eventNo = byEvent ? Number(String(values.event).replace(/^#/, '')) : undefined;
  if (byEvent && !(Number.isInteger(eventNo) && eventNo > 0)) throw new UserError(`--event needs the number of a repeat, like 3 (got "${values.event}")`);
  const { root } = locate(values, ctx, { write: true });
  const at = nowIso(ctx.io.env);
  const { item, fresh } = await mutate(root, ctx, (doc) => splitItem(doc, positionals[0], positionals[1], at, { event: eventNo }));
  ctx.out(`${fresh.id} created from the wording merged into ${item.id}: "${fresh.text}". ${item.id} is now ${item.status}, raised ${ordinal(item.raised)} time. ${item.id} and ${fresh.id} are now marked as different requests: neither is merged into the other automatically.`);
  return 0;
}

async function cmdNew(args, ctx) {
  const { values, positionals } = parse('new', args, { ...WRITE_OPTS });
  const e = early('new', values, ctx);
  if (e !== null) return e;
  if (positionals.length < 1) throw new UserError('new needs an item id: fixledger new FB-031 [FB-032 ...]');
  const { root } = locate(values, ctx, { write: true });
  const at = nowIso(ctx.io.env);
  const done = await mutate(root, ctx, (doc) => positionals.map((id) => confirmNew(doc, id, at)));
  for (const item of done) ctx.out(`${item.id}: kept as a separate item.`);
  return 0;
}

async function cmdSupersede(args, ctx) {
  const { values, positionals } = parse('supersede', args, { ...WRITE_OPTS, confirm: { type: 'boolean' } });
  const e = early('supersede', values, ctx);
  if (e !== null) return e;
  if (positionals.length !== 2) throw new UserError('supersede needs two ids: fixledger supersede FB-050 FB-026 (the new request, then the earlier item it cancels)');
  const { root } = locate(values, ctx, { write: true });
  const at = nowIso(ctx.io.env);
  const { old, fresh } = await mutate(root, ctx, (doc) => supersede(doc, positionals[0], positionals[1], at, { confirm: Boolean(values.confirm) }));
  ctx.out(`${old.id} closed (wontfix): superseded by ${fresh.id}. It stays in the ledger with that reason and its check is no longer run.`);
  return 0;
}

async function cmdWithdraw(args, ctx) {
  const { values, positionals } = parse('withdraw', args, { ...WRITE_OPTS, confirm: { type: 'boolean' }, quote: { type: 'string' }, from: { type: 'string' } });
  const e = early('withdraw', values, ctx);
  if (e !== null) return e;
  if (positionals.length !== 1) throw new UserError('withdraw needs one item id: fixledger withdraw FB-007 --quote "<what the user said>"');
  if (values.quote === undefined && values.from === undefined) throw new UserError('withdraw needs the user\'s own words: --quote "..." (or --from FB-xxx, the item that holds their message)');
  const { root } = locate(values, ctx, { write: true });
  const at = nowIso(ctx.io.env);
  const { item, from } = await mutate(root, ctx, (doc) => withdraw(doc, positionals[0], values.quote, at, values.from, { confirm: Boolean(values.confirm) }));
  ctx.out(`${item.id} closed (wontfix): ${item.wontfixReason}`);
  if (from) ctx.out(`${from.id} removed: it was the withdrawal message, not new work.`);
  return 0;
}

async function cmdRemove(args, ctx) {
  const { values, positionals } = parse('remove', args, { ...WRITE_OPTS, confirm: { type: 'boolean' }, reason: { type: 'string' }, 'dry-run': { type: 'boolean' }, force: { type: 'boolean' } });
  const e = early('remove', values, ctx);
  if (e !== null) return e;
  if (positionals.length === 0) throw new UserError('remove needs at least one item id: fixledger remove FB-031');
  const { root } = locate(values, ctx, { write: true });
  const at = nowIso(ctx.io.env);
  const dry = Boolean(values['dry-run']);
  const run = (doc) => removeItems(doc, positionals, { at, reason: values.reason, dryRun: dry, force: Boolean(values.force), confirm: Boolean(values.confirm) });
  const items = dry ? run(loadLedger(root)) : await mutate(root, ctx, run);
  for (const it of items) ctx.out(`${dry ? 'would remove' : 'removed'} ${it.id}  ${truncate(it.text.replace(/\s+/g, ' '), 80)}${it.check ? '  (it has a check, which is deleted too)' : ''}`);
  if (dry) ctx.out('dry run: nothing changed.');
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
    ctx.json(items, 2);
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
    ctx.json(item, 2);
    return 0;
  }
  ctx.out(`${ctx.paint('bold', item.id)}  ${colourStatus(ctx.paint, item.status, statusText(item))}`);
  ctx.out(`  ${item.text}`);
  for (const d of item.detail) ctx.out(`    - ${d}`);
  ctx.out(`source: ${item.source}   created: ${item.created}   raised: ${item.raised}x${item.tags.length ? `   tags: ${item.tags.join(', ')}` : ''}`);
  if (item.triage?.unsure) ctx.out(`needs triage: check this one (${item.triage.unsure}). Original cell: ${JSON.stringify(item.triage.original ?? item.text)}. "fixledger new ${item.id}" keeps it as an open request.`);
  else if (item.triage) ctx.out(`needs triage: possibly a re-raise of ${item.triage.candidates.map((c) => `${c.id} (${c.score})`).join(', ')}. See "fixledger triage".`);
  if (item.aliases?.length) ctx.out(`also phrased as: ${item.aliases.map((a) => JSON.stringify(a)).join('; ')}`);
  if (item.reported) ctx.out(`note: reported broken by the user after it was verified. Run "fixledger verify": a failing check confirms the regression; a passing one means the check may be testing the wrong thing, and the item stays open, marked *, until a person runs "check ${item.id} --confirm" (a passing check, new or not, does not clear it).`);
  if (item.suspect) ctx.out(`note: raised again by a human while its check passed or was only claimed; the check may be testing the wrong thing. Strengthen the check if it is weak; either way only a person clears the mark, with "fixledger check ${item.id} --confirm".`);
  if (item.wontfixReason) ctx.out(`wontfix reason: ${item.wontfixReason}`);
  ctx.out(`check: ${item.check ? describeCheck(item.check) : 'none'}${item.check?.timeout ? ` (timeout ${item.check.timeout}s)` : ''}`);
  if (item.lastCheck) ctx.out(`last run: build ${item.lastCheck.build}: ${item.lastCheck.outcome}: ${item.lastCheck.detail}`);
  if (item.verifiedBuild) ctx.out(item.suspect || item.reported ? `last check passed on build: ${item.verifiedBuild} (not counted as verified: the item was reported broken after it)` : `last verified on build: ${item.verifiedBuild}`);
  ctx.out('history:');
  for (const h of item.history) {
    const move = h.from ? ` (${h.from} -> ${h.to})` : '';
    ctx.out(`  ${h.at}  ${h.no ? `#${h.no} ` : ''}${h.event}${h.build ? ` [${h.build}]` : ''}${move}${h.commit ? ` @${h.commit.slice(0, 12)}` : ''}${h.note ? `: ${truncate(h.note, 100)}` : ''}`);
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
      if (v.regex) c.regex = true;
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
      if (v['any-state']) c.anyState = true;
      if (v['allow-unknown-id']) c.allowUnknownId = true;
      if (v.report !== undefined) c.report = v.report;
    }
  }
  if (timeout !== undefined) c.timeout = timeout;
  return c;
}

async function cmdCheck(args, ctx) {
  const { values, positionals } = parse('check', args, {
    ...WRITE_OPTS,
    cmd: { type: 'string' },
    grep: { type: 'string' },
    contains: { type: 'string' },
    'not-contains': { type: 'string' },
    'ignore-case': { type: 'boolean', short: 'i' },
    all: { type: 'boolean' },
    'allow-no-files': { type: 'boolean' },
    regex: { type: 'boolean' },
    force: { type: 'boolean' },
    add: { type: 'boolean' },
    http: { type: 'string' },
    'expect-status': { type: 'string' },
    'body-contains': { type: 'string', multiple: true },
    'body-not-contains': { type: 'string', multiple: true },
    screensweep: { type: 'string' },
    'no-issue': { type: 'string' },
    'text-visible': { type: 'string' },
    'any-state': { type: 'boolean' },
    'allow-unknown-id': { type: 'boolean' },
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
  const { root } = locate(values, ctx, { write: !values.try });
  const at = nowIso(ctx.io.env);
  const [idArg] = positionals;

  if (values.remove) {
    const item = await mutate(root, ctx, (doc) => removeCheck(doc, idArg, at));
    if (values.json) ctx.json({ id: item.id, removed: true, status: item.status });
    else ctx.out(`${item.id}: check removed (status now ${item.status}).`);
    return 0;
  }
  if (values.confirm) {
    const item = await mutate(root, ctx, (doc) => {
      const it = getItem(doc, idArg);
      if (!it.suspect && it.reported) throw new UserError(`${it.id} was reported broken and verify has not run since: run "fixledger verify" first, then "check ${it.id} --confirm" if its check is right`);
      if (!it.suspect) throw new UserError(`${it.id} is not marked as re-raised after verification`);
      const before = snap(it);
      delete it.suspect;
      it.history.push({ at, event: 'check-confirmed', before, note: 'human reviewed the check after a re-raise' });
      return it;
    });
    if (values.json) ctx.json({ id: item.id, confirmed: true, status: item.status });
    else ctx.out(`${item.id}: marked as reviewed. Claim it and run verify again.`);
    return 0;
  }
  const check = checkFromFlags(values);
  // a misspelt id would pass for ever, so it is refused here (and fails in verify) unless the report lists it or --allow-unknown-id is given
  const shapeProblem = checkProblem(check);
  if (shapeProblem) throw new UserError(shapeProblem);
  const idProblem = check.type === 'screensweep' && check.noIssue !== undefined && !check.allowUnknownId ? unknownScreensweepId(check.noIssue, reportCheckIds(root, check.report)) : null;
  if (idProblem) throw new UserError(idProblem);
  if (values.try) {
    const tryId = getItem(loadLedger(root), idArg).id;
    const problem = checkProblem(check);
    if (problem) throw new UserError(problem);
    const res = await runCheck(check, { root, log: (l) => ctx.err(l) });
    if (values.json) ctx.json({ id: tryId, outcome: res.outcome, detail: res.detail, output: res.output });
    else ctx.out(`${tryId}: ${res.outcome === 'pass' ? ctx.paint('green', 'PASS') : res.outcome === 'skip' ? ctx.paint('yellow', 'SKIP') : ctx.paint('red', 'FAIL')}: ${res.detail} (not saved)`);
    if (!values.json && res.output && res.outcome === 'fail') {
      ctx.out('output (failure lines, then the last lines):');
      for (const l of res.output.split('\n')) ctx.out(`  | ${truncate(l, 160)}`);
    }
    return res.outcome === 'pass' ? 0 : 1;
  }
  const { item, replaced } = await mutate(root, ctx, (doc) => setCheck(doc, idArg, check, at, { force: Boolean(values.force), add: Boolean(values.add) }));
  if (values.json) ctx.json({ id: item.id, check, status: item.status, replaced });
  else ctx.out(`${item.id}: check ${replaced ? 'replaced' : values.add && item.check.type === 'all' ? 'added (all checks must pass)' : 'set'}: ${describeCheck(item.check)}`);
  return 0;
}

// ---------------------------------------------------------------- claim / wontfix / reopen

async function cmdClaim(args, ctx) {
  const { values, positionals } = parse('claim', args, { ...WRITE_OPTS, note: { type: 'string' }, json: { type: 'boolean' } });
  const e = early('claim', values, ctx);
  if (e !== null) return e;
  if (positionals.length === 0) throw new UserError('claim needs at least one item id, e.g. fixledger claim FB-007');
  const { root } = locate(values, ctx, { write: true });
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
    ctx.json(results.map((r) => ({ id: r.item.id, status: r.item.status, noop: r.noop })));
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
  const { values, positionals } = parse('wontfix', args, { ...WRITE_OPTS, confirm: { type: 'boolean' }, reason: { type: 'string' } });
  const e = early('wontfix', values, ctx);
  if (e !== null) return e;
  if (positionals.length !== 1) throw new UserError('wontfix needs one item id');
  const { root } = locate(values, ctx, { write: true });
  const at = nowIso(ctx.io.env);
  const item = await mutate(root, ctx, (doc) => wontfix(doc, positionals[0], values.reason ?? '', at, { confirm: Boolean(values.confirm) }));
  ctx.out(`${item.id}: wontfix (${item.wontfixReason}).`);
  return 0;
}

async function cmdReopen(args, ctx) {
  const { values, positionals } = parse('reopen', args, { ...WRITE_OPTS, note: { type: 'string' } });
  const e = early('reopen', values, ctx);
  if (e !== null) return e;
  if (positionals.length !== 1) throw new UserError('reopen needs one item id');
  const { root } = locate(values, ctx, { write: true });
  const at = nowIso(ctx.io.env);
  const item = await mutate(root, ctx, (doc) => reopen(doc, positionals[0], at, values.note));
  ctx.out(`${item.id}: reopened.`);
  return 0;
}

// ---------------------------------------------------------------- verify

/** Refuse to run a ledger that is not inside the current git repository (or directory). */
export function assertLedgerInsideRepo(root, start, { lenient = false } = {}) {
  let realRoot;
  let realStart;
  try {
    realRoot = fs.realpathSync(root);
    realStart = fs.realpathSync(start);
  } catch {
    return false;
  }
  const found = gitTopLevel(realStart);
  if (!found && lenient) return true; // not inside any repository: nothing to compare against
  const top = found ?? realStart;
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
      'allow-unchecked': { type: 'boolean' },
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
  const explicitBuild = (values.build ?? ctx.io.env.FIXLEDGER_BUILD)?.trim();
  if (explicitBuild === '') throw new UserError('--build must not be empty');
  let build = explicitBuild;
  const timeoutS = values.timeout !== undefined ? parseNumber('timeout', values.timeout, { min: 0.001, max: 86400 }) : config.timeoutSeconds;
  const dry = Boolean(values['dry-run']);
  const json = Boolean(values.json);
  const lines = [];
  const say = (s) => (json ? lines.push(s) : ctx.out(s));

  const body = async (doc) => {
    // Without a label each run is its own build: today's date, then date-2, date-3 (runs on one day must not
    // overwrite or merge each other's record).
    if (build === undefined) {
      const day = at.slice(0, 10);
      const taken = new Set((doc.builds ?? []).map((b) => b.label));
      build = day;
      for (let n = 2; taken.has(build); n += 1) build = `${day}-${n}`;
    }
    const total = selectItems(doc, values.only).filter((i) => i.check && i.status !== 'wontfix').length;
    const partial = values.only?.length ? ' (--only: not recorded as a build)' : '';
    if (!json) ctx.out(ctx.paint('bold', `${dry ? 'Dry run: ' : ''}Verifying ${plural(total, 'check')} for build "${build}"${partial}${dry ? ' (nothing will run)' : ''}`));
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
        if (values.verbose && r.output && r.outcome === 'fail') for (const l of r.output.split('\n')) say(ctx.paint('grey', `        | ${truncate(l, 140)}`));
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
    ['needs triage', s.triage, ids((i) => Boolean(i.triage))],
    ['re-raised after verification', s.suspect, ids((i) => Boolean(i.suspect || (i.reported && i.status !== 'regressed')))],
    ['wontfix', s.wontfix, ids((i) => i.status === 'wontfix')],
  ];
  const failures = ciFailures(s, run, { allowSkips: values['allow-skips'], allowUnchecked: values['allow-unchecked'] });
  const exit = values.ci && failures.length > 0 ? 1 : 0;
  if (json) {
    ctx.json({ build, dryRun: dry, results: run.results, summary: s, newlyRegressed: run.newlyRegressed, skipped: run.skipped, ciFailures: values.ci ? failures : undefined, exitCode: exit }, 2);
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
  if (s.openNoCheck) ctx.out(ctx.paint('yellow', `  ${plural(s.openNoCheck, 'open item')} ha${s.openNoCheck === 1 ? 's' : 've'} no check yet, so nothing can prove ${s.openNoCheck === 1 ? 'it' : 'them'} fixed.${values.ci && !values['allow-unchecked'] ? ' (--allow-unchecked to ignore in CI)' : ''}`));
  if (values.ci) ctx.out(failures.length ? ctx.paint('red', `CI: failing (${failures.join('; ')}). Exit 1.${dry ? ' (dry run: no check ran, so this is the verdict on what is recorded. A marked item or one waiting for triage fails a real run too; a failing or regressed item may pass when its check runs, and a real run can find new failures)' : ''}`) : `CI: clean.${dry ? ' (dry run: no check ran; a real run can still fail)' : ''}`);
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
  if (values.json) ctx.json(reportJson(doc), 2);
  else ctx.out(reportText(doc, { md: values.md }).replace(/\n$/, ''));
  return 0;
}

// ---------------------------------------------------------------- demo

async function cmdDemo(args, ctx) {
  const { values } = parse('demo', args, { keep: { type: 'boolean' }, port: { type: 'string' } }, false);
  const e = early('demo', values, ctx);
  if (e !== null) return e;
  const port = parseNumber('port', values.port ?? ctx.io.env.FIXLEDGER_DEMO_PORT ?? '47391', { min: 0, max: 65535, int: true });
  const dir = values.dir ? path.resolve(ctx.io.cwd, values.dir) : undefined;
  return runDemo({ out: ctx.out, err: ctx.err, keep: Boolean(values.keep), dir, port, env: ctx.io.env });
}

const COMMANDS = {
  init: cmdInit,
  add: cmdAdd,
  confirm: cmdConfirm,
  list: cmdList,
  ls: cmdList,
  show: cmdShow,
  check: cmdCheck,
  claim: cmdClaim,
  verify: cmdVerify,
  report: cmdReport,
  wontfix: cmdWontfix,
  reopen: cmdReopen,
  triage: cmdTriage,
  supersede: cmdSupersede,
  withdraw: cmdWithdraw,
  link: cmdLink,
  new: cmdNew,
  split: cmdSplit,
  remove: cmdRemove,
  demo: cmdDemo,
};
