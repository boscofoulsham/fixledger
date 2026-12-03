# fixledger

Track every fix you asked an AI agent for until a check proves it, and recheck every old one on every build, so nothing silently fails to land or comes back.

## Why

After each build I paste a 15-40 item feedback list to a coding agent. Some items are quietly not done ("you asked twice, it still only shows X"), some get re-raised the next week, and some fixes break again two builds later. Nothing recorded which items were asked, which the agent *claimed*, and which were ever *checked*. People hit the agent half of this regularly: [an agent claimed a change was already made three times when it never was](https://github.com/anthropics/claude-code/issues/39907), [a long-time user describes overclaiming completion and unverified fixes](https://github.com/anthropics/claude-code/issues/48059), and [another asks completion summaries to separate verified facts from inferred claims](https://github.com/anthropics/claude-code/issues/32296). fixledger is the missing record: each item becomes a tracked unit with a re-runnable check, and every check runs on every build.

## Real output

This is the output of `fixledger demo` (copied as it was printed; the middle is trimmed with `...`). The demo works on a tiny invented recipe web app in a temporary directory: it adds `examples/feedback-build-1.txt`, attaches checks, records the agent's claims, runs `verify`, then edits the app (one fix lands, one breaks), adds `examples/feedback-build-2.txt` and verifies again.

```text
$ fixledger verify --build build-1
Verifying 9 checks for build "build-1"
  PASS  FB-001  found in 1/1 file(s)  (claimed -> verified)
  PASS  FB-002  found in 1/1 file(s)  (claimed -> verified)
  PASS  FB-003  found in 1/1 file(s)  (claimed -> verified)
  FAIL  FB-004  forbidden pattern found at index.html:10  (claimed -> failing)
  PASS  FB-005  found in 1/1 file(s)  (claimed -> verified)
  FAIL  FB-006  pattern not found in 1 file(s)  (claimed -> failing)
  PASS  FB-008  exit 0  (claimed -> verified)
  FAIL  FB-009  pattern not found in 1 file(s)  (open -> failing)
  PASS  FB-011  status 200, body matches  (claimed -> verified)

Summary for build "build-1" (11 items)
  verified                         6   FB-001 FB-002 FB-003 FB-005 FB-008 FB-011
  newly regressed                  0
  still failing                    3   FB-004 FB-006 FB-009
  claimed, no check                1   FB-007
  open                             1   FB-010
  Items claimed without a check are NOT counted as done. Add one: fixledger check FB-xxx --cmd ...
...
# Build 2: the agent fixes the print button, but a refactor also shortens the search placeholder.
(edited index.html: placeholder is now "Search"; added <button id="print-btn">)

# The founder pastes the build 2 list. Items raised before are matched, not duplicated.
$ fixledger add feedback-build-2.txt
  ! FB-004 re-raised (2nd time) — still failing
      "Please remove the debug banner, it's still there" matches "Remove the debug banner at the top" (similarity 0.857)
  + FB-012  added      Make the "Add recipe" button smaller on desktop  [home-screen]
  + FB-013  added      Search should also match ingredient names  [home-screen]
  ! FB-007 re-raised (2nd time) — claimed done with no check
      "Favourite star still doesn't save after reload" matches "The favourite star must save after reload" (similarity 0.909)
  + FB-014  added      Add a "Share recipe" button  [recipe-page]
3 added, 2 re-raised. Skipped 1 non-item line.

$ fixledger verify --build build-2 --ci
Verifying 9 checks for build "build-2"
  PASS  FB-001  found in 1/1 file(s)
  FAIL  FB-002  pattern not found in 1 file(s)  (verified -> regressed)
  PASS  FB-003  found in 1/1 file(s)
  FAIL  FB-004  forbidden pattern found at index.html:10
  PASS  FB-005  found in 1/1 file(s)
  PASS  FB-006  found in 1/1 file(s)  (failing -> verified)
  PASS  FB-008  exit 0
  FAIL  FB-009  pattern not found in 1 file(s)
  PASS  FB-011  status 200, body matches

Summary for build "build-2" (14 items)
  verified                         6   FB-001 FB-003 FB-005 FB-006 FB-008 FB-011
  newly regressed                  1   FB-002
  still failing                    2   FB-004 FB-009
  claimed, no check                0
  open                             5   FB-007 FB-010 FB-012 FB-013 FB-014
CI: failing (1 regressed; 2 failing). Exit 1.

$ fixledger report
fixledger report: 14 item(s)

6 verified, 1 regressed, 2 failing, 0 claimed without a check, 0 claimed, 5 open, 0 wontfix

Needs attention
  FB-002  regressed   The search box needs the placeholder "Search recipes"  [build-2: pattern not found in 1 file(s)]
  FB-004  failing     Remove the debug banner at the top (raised 2nd)  [build-2: forbidden pattern found at index.html:10]
  FB-009  failing     Dark mode toggle is missing  [build-2: pattern not found in 1 file(s)]
  FB-007  open        The favourite star must save after reload (raised 2nd)
  FB-010  open        Footer year is 2024, should be current
  FB-012  open        Make the "Add recipe" button smaller on desktop
  FB-013  open        Search should also match ingredient names
  FB-014  open        Add a "Share recipe" button

Builds
  Build build-1: 6 verified, 3 failing, 1 claimed without a check, 1 open
  Build build-2: 6 verified, 1 regressed (new: FB-002), 2 failing, 5 open
```

Things to notice: FB-007 was claimed with no check, so it is never counted as done. FB-002 passed on build 1 and is flagged as regressed on build 2. The build 2 list re-raised two items (FB-004, FB-007) and they were matched to the existing items instead of being duplicated, while two similar-looking requests ("smaller" vs "bigger" Add recipe button, a "Share" vs "Print" button) were correctly kept as new items.

## Quickstart

Needs Node 22 or newer. No dependencies.

```sh
npx fixledger demo                 # a few seconds; works in a temp directory, changes nothing of yours
```

In your own project:

```sh
cd your-project
npx fixledger init --agent         # creates .fixledger/, plus a Claude Code skill and an AGENTS.md section
npx fixledger add feedback.txt     # or: pbpaste | npx fixledger add
npx fixledger check FB-001 --grep "src/**/*.tsx" --contains "Save changes"
npx fixledger claim FB-001         # the agent runs this after implementing
npx fixledger verify --ci          # runs every check of every item; exit 1 if anything is not proven
```

> **Try it before it is published.** fixledger is not on npm yet. From a clone:
> ```sh
> npm pack && npm install -g ./fixledger-0.1.0.tgz
> fixledger demo
> ```

## Usage

Run `fixledger <command> --help` for every option. Global: `-C, --dir <path>`, `-h`, `-V`.

| Command | What it does |
| --- | --- |
| `init [--agent] [--force] [--dry-run]` | Create `.fixledger/ledger.json`. `--agent` also writes `.claude/skills/fixledger/SKILL.md` and an `AGENTS.md` section. Existing files are never overwritten without `--force`; `--dry-run` lists what would be written. |
| `add [file\|-] [--source s] [--tag t] [--threshold n] [--dry-run] [--json]` | Parse a pasted list into items. Items matching an existing item are recorded as re-raised, not duplicated. Re-adding the same file is a no-op. |
| `list [--status a,b] [--tag t] [--json]` | One line per item. `*` after a status: re-raised by a human after its check passed. |
| `show FB-007 [--json]` | Text, detail, check, last result, history. |
| `check FB-007 <type>` | Attach or replace a check (below). `--try` runs it without saving, `--remove` deletes it, `--confirm` clears the `*` marker once you have reviewed the check. |
| `claim FB-007... [--note s]` | Record "the agent says it is done" with the git HEAD commit. Not verification. |
| `verify [--build label] [--only ids\|statuses] [--ci] [--allow-skips] [--timeout s] [-v] [--dry-run] [--allow-outside] [--json]` | Run every check, update statuses, print the summary. |
| `report [--md\|--json]` | Summary, items needing attention, one line per recorded build. |
| `wontfix FB-007 --reason s` / `reopen FB-007 [--note s]` | Human decisions. |
| `demo [--keep] [--dir d] [--port n]` | The scripted demo. |

**Check types**

| Type | Passes when |
| --- | --- |
| `--cmd "npm test -- -t star"` | the command exits 0 (default timeout 120 s, run in the ledger's directory) |
| `--grep "src/**/*.html" --contains "re"` / `--not-contains "re"` | the regex is found in at least one matched file (`--all`: every file) / is absent from every matched file. `-i` ignores case. A glob that matches no files **fails** (typo safety) unless `--allow-no-files` with `--not-contains`. |
| `--http URL --expect-status 200 --body-contains "ok"` | GET returns that status (default 200, `2xx` allowed) and the body contains (`--body-contains`, repeatable) or lacks (`--body-not-contains`) the text. Timeout 10 s. |
| `--screensweep /settings:dark --no-issue overflow` or `--text-visible "Save"` | the screensweep `report.json` has no such issue for that route (and state) / shows the text (needs a report that records page text; screensweep's does not, so that form is skipped). A missing or non-covering report is **skipped**, never a silent pass. |

**Statuses**

| Status | Meaning |
| --- | --- |
| `open` | asked, nothing claimed |
| `claimed` | the agent says it is done; its check has not passed yet |
| `verified` | its check passed on a build |
| `regressed` | was verified, its check now fails |
| `failing` | open or claimed, and its check fails |
| `unchecked` | claimed but has no check: highlighted everywhere, never counted as done |
| `wontfix` | your decision, with a reason; its check is not run |

**Exit codes.** `0` ok. `1` findings: `verify --ci` found something regressed, failing, claimed without a check, re-raised after verification, or skipped (`--allow-skips` waives skipped); `check --try` did not pass. `2` usage or user error (bad flag, unknown item, locked ledger, missing ledger). `70` internal error.

**Feedback list format.** Bullets (`-` `*` `+` `•` and friends), numbering (`1.` `1)` `(1)` `a.`), checkboxes (`[ ]`, `[x]`, `☐`), plain lines, and Windows line endings all work. Deeper-indented bullets become detail on the item above. `## Heading`, `**Heading**` or a short `Heading:` line becomes a tag on the items below. Greetings, "here is my feedback:" lines and sign-offs are skipped. `fixledger add --dry-run` shows exactly what was parsed and skipped.

## Configuration

Optional `.fixledger/config.json`:

```json
{ "matchThreshold": 0.75, "timeoutSeconds": 120 }
```

Environment: `FIXLEDGER_BUILD` (default build label; otherwise today's date), `NO_COLOR`, `FORCE_COLOR`, `FIXLEDGER_DEBUG=1` (stack traces), `FIXLEDGER_DEMO_PORT`, `FIXLEDGER_NOW` (pins timestamps, used by tests).

Commit `.fixledger/ledger.json` and `LEDGER.md`; the lock file is git-ignored by `.fixledger/.gitignore`.

## How it works

- **Ledger.** `.fixledger/ledger.json` (version 1) holds items and a per-build history. Keys are in a fixed order and items are sorted by id so git diffs stay small. `LEDGER.md` is regenerated from it on every write. Writes go to a temp file and are renamed into place. Writers take `.fixledger/ledger.lock`; a lock whose process has died is removed, a live one makes the command refuse.
- **Verify.** Every check of every non-wontfix item runs on every `verify`, including items verified long ago. Pass gives `verified`; fail gives `failing`, or `regressed` if it was verified before; no check keeps a claimed item `unchecked`. Runs with `--only` are not recorded as builds.
- **Re-raise matching.** Both texts are lower-cased and de-accented, stop words (including "still", "again", "please") are dropped, spellings are normalised (color/colour, phone/mobile) and plurals/-ing/-ed are lightly stemmed. The score is the Dice coefficient of the word sets. If each side has words the other lacks (a substitution rather than extra detail) the score is multiplied by 0.85. A match needs 0.75 or more. A match is vetoed outright when the texts contain different numbers, different quoted phrases, or opposite words (bigger/smaller, show/hide, add/remove, login/logout, ...). The settings lean towards not merging: a missed re-raise gives you a duplicate you can see, a false merge would hide a new request.
- **Re-raise effects.** The count goes up and the history records it. A claim or verification you disagree with is withdrawn (back to `open`) and the item is marked `*` ("check may be too weak") until you replace or `--confirm` its check. Items already failing or regressed stay as they are.
- **Safety.** `cmd` checks are shell commands stored in the ledger, so **the ledger is code**: read `.fixledger/ledger.json` (or run `fixledger verify --dry-run`) before verifying a repository you did not write. `-v` prints each command before it runs. `verify` refuses a ledger found above the current git repository (or above the current directory if there is no repo) unless you pass `--allow-outside`. Nothing is sent anywhere: the only network access is the `http` check you configure.

## Limits

- **"Verified" means "its check passed", not "it works".** A grep proves text exists, not behaviour. Checks written by an agent can be wrong or too weak. `check --try` lets the author see a check fail before the fix; a check that passes before any change proves nothing. Items re-raised after passing are flagged for exactly this reason.
- **Re-raise matching is word-based.** It will miss paraphrases that change the key words ("star forgets after reload" vs "star must save after reload" scores below the threshold) and can still merge two genuinely different requests that share almost every word. Use `add --dry-run` to see the matches, `--threshold` to tune, and `fixledger show` to correct by hand. Only English stop words and opposite-word pairs are built in.
- **Parser heuristics.** A plain line that merely looks like a greeting or sign-off ("Cheers, Sam") is skipped; wrapped plain-text lines that are not indented are read as separate items; a heading is only recognised in the three forms above.
- **Tested on Linux only** (Node 22 and 24 in CI). The timeout kills the whole process group, which relies on POSIX behaviour; Windows and macOS are not verified. `cmd` checks use the platform shell.
- **Not a sandbox.** `cmd` checks run with your permissions. A catastrophic regex in a `grep` check can hang `verify`; only `cmd` and `http` checks have timeouts.
- **`http` checks** are plain GET: no headers, auth or cookies; redirects are followed; at most 2 MB of body is read; `HTTP_PROXY` is not used.
- **screensweep integration** reads a small subset of `report.json` (below). It has been tested against fixtures shaped like screensweep's report, not against a real screensweep run.
- **Agent files.** `init --agent` follows the documented formats: [Claude Code skills](https://code.claude.com/docs/en/skills) (`.claude/skills/<name>/SKILL.md` with optional `name`/`description` frontmatter) and [AGENTS.md](https://agents.md) (plain Markdown at the repo root). Whether a given agent loads them and then follows the rules is up to that agent and has not been verified. Claude Code reads `CLAUDE.md` for project memory; fixledger does not write that file.
- **Locking** is advisory and uses a lock file; network file systems were not tested.
- Dates and default build labels come from the local clock.

### screensweep report.json subset

The fields fixledger reads, in the shape written by screensweep 0.1.0 (taken from its source, not from a run of the published tool):

```json
{
  "screens": [{ "screen": "Settings", "path": "/settings", "state": "dark/small/default-text" }],
  "issues":  [{ "check": "overflow", "path": "/settings", "state": "dark/small/default-text", "message": "Title is clipped" }]
}
```

`screens` lets fixledger tell "no issue" from "not swept" (not swept is skipped). A requested state matches when all its words (split on `-` and `/`) appear in the report's state, so `dark` matches `dark/small/default-text` (note `large` matches both the large viewport and large text). `route` is accepted as an alias of `path`. `--text-visible` needs a `texts` array on the screens; screensweep does not write one, so with its reports that check is skipped. Default path `.screensweep/report.json`, override with `--report`.

## Contributing

```sh
git clone https://github.com/boscofoulsham/fixledger && cd fixledger
npm install        # dev dependencies: eslint only
npm run lint
npm test           # node --test, about 20 seconds
npm run coverage
```

Tests need no network beyond localhost (ports 47300-47399). Please add a test for any new parser or matching rule, including a case that must *not* match.

## License

MIT. Copyright (c) 2026 Bosco Foulsham.
