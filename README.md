# fixledger

Track every fix you asked an AI agent for until a check proves it, and recheck every old one on every build, so nothing silently fails to land or comes back.

## Why

After each build I paste a 15-40 item feedback list to a coding agent. Some items are quietly not done ("you asked twice, it still only shows X"), some get re-raised the next week, and some fixes break again two builds later. Nothing recorded which items were asked, which the agent *claimed*, and which were ever *checked*. People hit the agent half of this regularly: [an agent claimed a change was already made three times when it never was](https://github.com/anthropics/claude-code/issues/39907), [a long-time user describes overclaiming completion and unverified fixes](https://github.com/anthropics/claude-code/issues/48059), and [another asks completion summaries to separate verified facts from inferred claims](https://github.com/anthropics/claude-code/issues/32296). fixledger is the missing record: each item becomes a tracked unit with a re-runnable check, and every check runs on every build.

## Real output

This is the output of `fixledger demo` (copied as it was printed; the middle is trimmed with `...`). The demo works on a tiny invented recipe web app in a temporary directory: it adds `examples/feedback-build-1.txt`, attaches checks, records the agent's claims, runs `verify`, then edits the app (one fix lands, one breaks), adds `examples/feedback-build-2.txt`, triages the borderline items and verifies again.

```text
$ fixledger verify --build build-1
Verifying 9 checks for build "build-1"
  PASS  FB-001  found in 1/1 file(s)  (claimed -> verified)
  PASS  FB-002  found in 1/1 file(s)  (claimed -> verified)
  PASS  FB-003  found in 1/1 file(s)  (claimed -> verified)
  FAIL  FB-004  forbidden text found at index.html:10  (claimed -> failing)
  PASS  FB-005  found in 1/1 file(s)  (claimed -> verified)
  FAIL  FB-006  text not found in 1 file(s)  (claimed -> failing)
  PASS  FB-008  exit 0  (claimed -> verified)
  FAIL  FB-009  text not found in 1 file(s)  (open -> failing)
  PASS  FB-011  status 200, body matches  (claimed -> verified)

Summary for build "build-1" (11 items)
  verified                         6   FB-001 FB-002 FB-003 FB-005 FB-008 FB-011
  newly regressed                  0
  still failing                    3   FB-004 FB-006 FB-009
  claimed, no check                1   FB-007
  open                             1   FB-010
  Items claimed without a check are NOT counted as done. Add one: fixledger check FB-xxx --cmd ...
  1 open item has no check yet, so nothing can prove it fixed.
...
# Build 2: the agent fixes the print button, but a refactor also shortens the search placeholder.
(edited index.html: placeholder is now "Search"; added <button id="print-btn">)

# The founder pastes the build 2 list. A clear repeat is merged; plausible repeats are added with a "?" for triage.
$ fixledger add feedback-build-2.txt
  ! FB-004 re-raised (2nd time) — still failing
      "Please remove the debug banner, it's still there" matches "Remove the debug banner at the top" (score 0.95)
  ? FB-012  added, needs triage  Make the "Add recipe" button smaller on desktop  [home-screen]
      maybe FB-006 (score 0.611): "Add a "Print recipe" button" [different quoted text]
      maybe FB-003 (score 0.425): "Make the "Add recipe" button bigger on phones" [opposite words (larg/smal); different platforms (mobile vs desktop)]
  ? FB-013  added, needs triage  Search should also match ingredient names  [home-screen]
      maybe FB-002 (score 0.32): "The search box needs the placeholder "Search recipes"" [shares only: search]
      maybe FB-005 (score 0.32): "Ingredient quantities should show units (g, ml)" [shares only: ingredient]
  ? FB-014  added, needs triage  Favourite star still doesn't save after reload  [recipe-page]
      maybe FB-007 (score 0.979): "The favourite star must save after reload" [negation ("doesnt")]
  ? FB-015  added, needs triage  Add a "Share recipe" button  [recipe-page]
      maybe FB-006 (score 0.699): "Add a "Print recipe" button" [different quoted text]
      maybe FB-003 (score 0.611): "Make the "Add recipe" button bigger on phones" [different quoted text]
4 added, 1 re-raised, 4 of the new ones need triage. Skipped 1 non-item line.
Next: run "fixledger triage" and decide each "?" item before working on any of them.

# Triage: FB-014 is the favourite star again (same request); the others are new requests.
$ fixledger triage
4 items to triage. Is each one a repeat of an earlier item?

? FB-012  Make the "Add recipe" button smaller on desktop
    FB-006 (score 0.611, failing)  Add a "Print recipe" button  [different quoted text]
    FB-003 (score 0.425, verified)  Make the "Add recipe" button bigger on phones  [opposite words (larg/smal); different platforms (mobile vs desktop)]
    same request:      fixledger link FB-012 FB-006
    different request: fixledger new FB-012
    not a request (greeting, title, "X works now", sign-off): fixledger remove FB-012 --reason "..."
    right item not listed? fixledger triage --more, or fixledger list, before choosing "new"

? FB-013  Search should also match ingredient names
    FB-002 (score 0.32, verified)  The search box needs the placeholder "Search recipes"  [shares only: search]
    FB-005 (score 0.32, verified)  Ingredient quantities should show units (g, ml)  [shares only: ingredient]
    same request:      fixledger link FB-013 FB-002
    different request: fixledger new FB-013
    not a request (greeting, title, "X works now", sign-off): fixledger remove FB-013 --reason "..."
    right item not listed? fixledger triage --more, or fixledger list, before choosing "new"

? FB-014  Favourite star still doesn't save after reload
    FB-007 (score 0.979, unchecked)  The favourite star must save after reload  [negation ("doesnt")]
    same request:      fixledger link FB-014 FB-007
    different request: fixledger new FB-014
    not a request (greeting, title, "X works now", sign-off): fixledger remove FB-014 --reason "..."
    right item not listed? fixledger triage --more, or fixledger list, before choosing "new"

? FB-015  Add a "Share recipe" button
    FB-006 (score 0.699, failing)  Add a "Print recipe" button  [different quoted text]
    FB-003 (score 0.611, verified)  Make the "Add recipe" button bigger on phones  [different quoted text]
    same request:      fixledger link FB-015 FB-006
    different request: fixledger new FB-015
    not a request (greeting, title, "X works now", sign-off): fixledger remove FB-015 --reason "..."
    right item not listed? fixledger triage --more, or fixledger list, before choosing "new"

$ fixledger link FB-014 FB-007
FB-014 merged into FB-007: raised 2nd time (claimed done with no check).

$ fixledger new FB-012
FB-012: kept as a separate item.

$ fixledger new FB-013
FB-013: kept as a separate item.

$ fixledger new FB-015
FB-015: kept as a separate item.

$ fixledger verify --build build-2 --ci
Verifying 9 checks for build "build-2"
  PASS  FB-001  found in 1/1 file(s)
  FAIL  FB-002  text not found in 1 file(s)  (verified -> regressed)
  PASS  FB-003  found in 1/1 file(s)
  FAIL  FB-004  forbidden text found at index.html:10
  PASS  FB-005  found in 1/1 file(s)
  PASS  FB-006  found in 1/1 file(s)  (failing -> verified)
  PASS  FB-008  exit 0
  FAIL  FB-009  text not found in 1 file(s)
  PASS  FB-011  status 200, body matches

Summary for build "build-2" (14 items)
  verified                         6   FB-001 FB-003 FB-005 FB-006 FB-008 FB-011
  newly regressed                  1   FB-002
  still failing                    2   FB-004 FB-009
  claimed, no check                0
  open                             5   FB-007 FB-010 FB-012 FB-013 FB-015
  5 open items have no check yet, so nothing can prove them fixed. (--allow-unchecked to ignore in CI)
CI: failing (1 regressed; 2 failing; 5 open without a check). Exit 1.

$ fixledger report
fixledger report: 14 item(s)

6 verified, 1 regressed, 2 failing, 0 claimed without a check, 0 claimed, 5 open, 0 wontfix

Needs attention
  FB-002  regressed   The search box needs the placeholder "Search recipes"  [build-2: text not found in 1 file(s)]
  FB-004  failing     Remove the debug banner at the top (raised 2nd)  [build-2: forbidden text found at index.html:10]
  FB-009  failing     Dark mode toggle is missing  [build-2: text not found in 1 file(s)]
  FB-007  open        The favourite star must save after reload (raised 2nd)
  FB-010  open        Footer year is 2024, should be current
  FB-012  open        Make the "Add recipe" button smaller on desktop
  FB-013  open        Search should also match ingredient names
  FB-015  open        Add a "Share recipe" button

Builds
  Build build-1: 6 verified, 3 failing, 1 claimed without a check, 1 open
  Build build-2: 6 verified, 1 regressed (new: FB-002), 2 failing, 5 open
```

Things to notice: FB-007 was claimed with no check, so it is never counted as done. FB-002 passed on build 1 and is flagged as regressed on build 2. In the build 2 list one item was an obvious repeat (FB-004) and was merged on its own. Four others were added with a `?` and their closest candidates, because the wording was close to an existing item but not close enough to be sure: the favourite star item is the same request as FB-007 (it contains "doesn't", which blocks an automatic merge), and the "smaller" Add recipe button, "Share recipe" and the search-by-ingredient items are new requests (the last one only shares the word "search" or "ingredient" with older items, which the output says). A person or agent decides each one with `link`, `new` or `remove`; `verify --ci` fails until they have.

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
npx fixledger triage               # only if add printed "?" items: link each to the item it repeats, or mark it new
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

Run `fixledger <command> --help` for every option. Global: `-C, --dir <path>`, `-h`, `-V`. Commands that change the ledger (`add`, `link`, `new`, `remove`, `check`, `claim`, `wontfix`, `reopen`) refuse a ledger found above the current git repository unless you pass `--allow-outside`.

| Command | What it does |
| --- | --- |
| `init [--agent] [--force] [--dry-run]` | Create `.fixledger/ledger.json`. `--agent` also writes `.claude/skills/fixledger/SKILL.md` and an `AGENTS.md` section. Existing files are never overwritten without `--force`; `--dry-run` lists what would be written. |
| `add [file\|-] [--source s] [--tag t] [--threshold n] [--reimport] [--dry-run] [--json]` | Parse a pasted list into items. A clear repeat of an existing item is recorded as re-raised; a plausible one is added with a `?` for triage. The same list (by content, whatever its label) is never imported twice; `--reimport` overrides. |
| `triage [--more] [--json]` | The `?` items, each with its top 3 candidates, scores and the reason for any doubt ("possible opposite", "shares only: tuner"), and the commands to run. `--more` lists up to 10 candidates. |
| `link FB-031 FB-007 [--force]` | FB-031 is the same request as FB-007: FB-031 is removed, FB-007 is recorded as raised again (its wording is kept as an alias). Works on any item, so a duplicate noticed later can be merged too. It refuses a target that is itself waiting for triage, and an FB-031 that has a check, a claim, a verification or `wontfix`, unless `--force`. |
| `new FB-031` | FB-031 is a different request: keep it, clear the `?`. |
| `remove FB-031... [--reason s] [--dry-run]` | Delete items that should never have been items (parse junk). The id, text and reason stay in the ledger's `removed` list; ids are not reused. |
| `list [--status a,b] [--tag t] [--json]` | One line per item. `*` after a status: re-raised by a human after its check passed. `?`: needs triage. |
| `show FB-007 [--json]` | Text, detail, aliases, check, last result, history. |
| `check FB-007 <type>` | Attach a check (below). A second check is refused unless you pass `--force`. `--try` runs it without saving, `--remove` deletes it, `--regex` makes `--contains`/`--not-contains` patterns. `--any-state` (with `--text-visible`) accepts the text in one state instead of all. `--confirm` is for a person: it clears the `*` marker after you have reviewed the check. Attaching or replacing a check never clears the marker. |
| `claim FB-007... [--note s]` | Record "the agent says it is done" with the git HEAD commit. Not verification. |
| `verify [--build label] [--only ids\|statuses] [--ci] [--allow-skips] [--allow-unchecked] [--timeout s] [-v] [--dry-run] [--allow-outside] [--json]` | Run every check, update statuses, print the summary. |
| `report [--md\|--json]` | Summary, items needing attention, one line per recorded build. |
| `wontfix FB-007 --reason s` / `reopen FB-007 [--note s]` | Human decisions. |
| `demo [--keep] [--dir d] [--port n]` | The scripted demo. |

**Check types**

| Type | Passes when |
| --- | --- |
| `--cmd "npm test -- -t star"` | the command exits 0 (default timeout 120 s, run in the ledger's directory) |
| `--grep "src/**/*.html" --contains "text"` / `--not-contains "text"` | the **literal text** is found in at least one matched file (`--all`: every file) / is absent from every matched file, so `"Price: $0.00"` and `"Save (draft)"` work as written. Add `--regex` to treat them as regular expressions (`--contains '\bml\b' --regex`). `-i` ignores case. A glob that matches no files **fails** (typo safety) unless `--allow-no-files` with `--not-contains`. |
| `--http URL --expect-status 200 --body-contains "ok"` | GET returns that status (default 200, `2xx` allowed) and the body contains (`--body-contains`, repeatable) or lacks (`--body-not-contains`) the text. Timeout 10 s. |
| `--screensweep /settings:dark --no-issue overflow` or `--text-visible "Save"` | the screensweep `report.json` has no such issue for that route (and state) / shows the text. `--text-visible` needs the text on **every** matching swept state that records page text (screensweep writes `visibleText` for each screen); `--any-state` accepts one state. It is **skipped**, never a silent pass, when the report is missing, lists no screens, does not cover that route or state, records no page text for it, or the check id is not one screensweep reports (a typo such as `overflw`). |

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

Two markers can follow a status in `list`: `*` (the item was verified or claimed with a check and then raised again by a human, so the check may be too weak) and `?` (the item may be an earlier item raised again and needs `link` or `new`).

**Exit codes.** `0` ok. `1` findings: `verify --ci` found something regressed, failing, claimed without a check, open without a check (`--allow-unchecked` waives it), re-raised after verification, waiting for triage, or skipped (`--allow-skips` waives skipped); `check --try` did not pass. `2` usage or user error (bad flag, unknown item, locked ledger, missing ledger). `70` internal error. `129`, `130`, `143` fixledger was stopped by SIGHUP, SIGINT (Ctrl-C) or SIGTERM: it kills the check it was running, releases the lock and exits with that code.

**Feedback list format.** Bullets (`-` `*` `+` `•` and friends), numbering (`1.` `1)` `(1)` `a.`), checkboxes (`[ ]`, `[x]`, `☐`), plain lines, and Windows line endings all work. Deeper-indented bullets become detail on the item above. A heading becomes a tag on the items below it: `## Heading`, `**Heading**`, `Heading:`, an ALL CAPS line, an emoji-prefixed section such as `🐛 BUGS`, or a short plain line (up to four words, no punctuation) directly followed by a list. Greetings, "here is my feedback:" and "build 3" title lines, chatter, sign-offs ("ta x", "thanks!! more next week") and "works now" or "favicon fixed 👍" confirmations (including ticked boxes and `✅`; `add` reports them as "confirmed working" notes) are skipped, and leading emoji, `1 -` and `#3` markers are stripped. `fixledger add --dry-run` shows exactly what was parsed and skipped; if something slipped through, `fixledger remove FB-xxx` deletes it.

## Configuration

Optional `.fixledger/config.json`:

```json
{ "matchThreshold": 0.75, "timeoutSeconds": 120 }
```

`matchThreshold` raises the bar for automatic re-raise merges (0.75 to 1; lower values have no effect, the automatic rules are stricter than that). `--threshold` on `add` does the same for one run.

Environment: `FIXLEDGER_BUILD` (default build label; otherwise today's date), `NO_COLOR`, `FORCE_COLOR`, `FIXLEDGER_DEBUG=1` (stack traces), `FIXLEDGER_DEMO_PORT`, `FIXLEDGER_NOW` (pins timestamps, used by tests).

Commit `.fixledger/ledger.json` and `LEDGER.md`; the lock file is git-ignored by `.fixledger/.gitignore`.

## How it works

- **Ledger.** `.fixledger/ledger.json` (version 1) holds items and a per-build history. Keys are in a fixed order and items are sorted by id so git diffs stay small. `LEDGER.md` is regenerated from it on every write. Writes go to a temp file and are renamed into place. Writers take `.fixledger/ledger.lock` and wait up to 5 seconds for a live holder before refusing. A lock whose process has died is taken over under a second lock file, so two processes cannot both take it; a 200-trial test with three concurrent writers over a stale lock checks that no write is lost. The ledger also keeps a list of imported lists (`imports`) and of removed items (`removed`), both omitted when empty.
- **Verify.** Every check of every non-wontfix item runs on every `verify`, including items verified long ago. Pass gives `verified`; fail gives `failing`, or `regressed` if it was verified before; no check keeps a claimed item `unchecked`. Runs with `--only` are not recorded as builds.
- **Re-raise matching, two tiers.** Each new item is ranked against every existing item (and the earlier wordings recorded as aliases). Texts are lower-cased and de-accented, stop words are dropped, spellings normalised (color/colour, phone/mobile), a few synonyms and phrases folded ("doesn't work" = broken), plurals and -ing/-ed lightly stemmed, and typos tolerated (edit distance). Rare words weigh more than common ones, and openers such as "add" or "fix" never weigh much. The score is half Dice and half containment of the word sets. Then two decisions:
  - **Automatic re-raise** only when the score is at least 0.75, at least three meaningful words are shared (or the texts are identical after normalising), one text is contained in the other with little left over, every meaningful word of the shorter text appears in the longer, and nothing contradicts it. Contradictions are different numbers or versions, different quoted phrases, opposite words (bigger/smaller, show/hide, add/remove, login/logout, on/off, light/dark, left/right ...), a negation on one side only, different platforms (phone vs desktop), different word order ("French users" vs "English users") and scope words ("only", "also", "instead"). Two further guards cover what a word list cannot: a **reversal term** on one side only (stop, remove, skip, kill, disable, hide, without, fewer, less, prevent, exclude, forget, "get rid of", "no longer", "turn off", "instead of", non-x ...) is flagged `possible opposite`, and a text whose words are all contained in the other but which adds a real word of its own ("list" vs "list item", "search bar" vs "search bar shortcut", "dark mode" vs "dark mode schedule") is flagged `possible narrower or broader request`. Neither is ever merged automatically; both stay as triage candidates with that label. Automatic merging is also off for anything that is not the top-ranked candidate.
  - **Triage** when the score is at least 0.3 but any rule above is not met, or when the new item shares a distinctive keyword (not a common or stop word, not a number or platform) with an existing item, whatever the score: those get candidates scored just above the floor and labelled `shares only: word`. The item is added as new, flagged `?`, and keeps its top 3 candidates with scores. A negation ("doesn't work") is shown as a label but does not lower the score. `fixledger triage` shows them; `link` merges, `new` confirms. The `?` flag fails `verify --ci` and is repeated in `LEDGER.md`, the report, and the generated agent instructions, which tell agents to triage before they start work. A repeat that shares no distinctive word with its original (a pure paraphrase) can still be added with no candidates and no `?`; the measured rate is below. A false automatic merge is the other risk, and the rules above are deliberately strict to avoid it.
- **Importing.** A pasted list is identified by a hash of its content, not by its label, so the same list is never imported twice, and a different list that reuses a label (or a file name) is imported normally. Stdin pastes get unique default labels. Duplicates inside one list are merged.
- **Pasted text and shells.** The generated agent instructions tell an agent never to pass your pasted list through a shell command (quotes, `$` and backticks in feedback would be interpreted). It writes the list to a file with its file-writing tool (`.fixledger/inbox/<date>.txt`) and runs `fixledger add <file>`; if it has no file tool, it uses a quoted heredoc, `cat <<'FIXLEDGER_EOF' | fixledger add -`, which the shell does not expand. Both forms are tested with lists containing quotes, `$(...)` and backticks. This depends on the agent following the instructions.
- **Re-raise effects.** The count goes up, the new wording is kept as an alias and the history records it. A claim or verification you disagree with is withdrawn (back to `open`) and the item is marked `*` ("check may be too weak"). The marker stays until a person runs `check FB-xxx --confirm`; attaching, replacing (`--force`) or re-attaching a check does not clear it. Items already failing or regressed stay as they are.
- **Safety.** `cmd` checks are shell commands stored in the ledger, so **the ledger is code**: read `.fixledger/ledger.json` (or run `fixledger verify --dry-run`) before verifying a repository you did not write. `-v` prints each command before it runs. `verify` refuses a ledger found above the current git repository (or above the current directory if there is no repo) unless you pass `--allow-outside`; commands that change the ledger refuse one above the current git repository the same way. Nothing is sent anywhere: the only network access is the `http` check you configure.

## Matching quality

Measured on hand-labelled lists, replayed through `add` with every `?` item resolved by an oracle that links to the right candidate if it is listed and otherwise marks the item new (`test/eval.test.js`, `test/round2.test.js`; floors are asserted in CI). All lists are invented.

| | Round 1 lists (4 lists, 29 repeats, 52 new) | Held-out lists (2 lists, 13 repeats, 23 new) | Round 2 reviewer lists (4 apps x 3 builds, 177 repeats, 152 new) |
| --- | --- | --- | --- |
| Right item among the top 3 candidates (recall@3) | 29 of 29 (100%) | 13 of 13 (100%) | 169 of 177 (95.5%) |
| Repeats with no candidate at all (a silent duplicate) | 0 | 0 | 3 of 177 (1.7%) |
| Merged automatically, and correct | 4 of 29 | 1 of 13 | 3 of 177 |
| False automatic merges | 0 | 0 | 0 |
| Items sent to triage | 46 of 81 (25 repeats, 21 new) | 18 of 36 (12 repeats, 6 new) | 209 of 329 (166 repeats with the right item listed, 5 repeats with only wrong candidates, 38 new) |
| Parser junk that became an item | 0 | 0 | 0 of 329 (plus 0 in two further messy lists of 11 and 8 items) |

Read this honestly. Automatic merging is now very narrow: any reversal ("stop", "remove", "without", "fewer"), narrowing ("list" vs "list item") or contradiction keeps an item out of it, and so do most plain paraphrases, so most repeats are *not* merged on their own and need a one-line `link`/`new` decision. On the round 2 lists, build 1 sends nothing to triage and builds 2 and 3 send 94% of their items (209 of 222), because most of those items are repeats; 166 of the 209 were real repeats whose right item was listed. An earlier version of this file said "roughly 4 in 10", which understated the load (the round 2 review measured 52% overall and 77% in builds 2 and 3 with the previous matcher). With the keyword rule that this version adds, to stop repeats being missed silently, it is 64% across all builds and 94% in builds 2 and 3. Plan on deciding most items after the first build, and on an agent doing it with `triage` and `link`. The look-alikes (bigger vs smaller, 10 vs 30 minutes, CSV vs PDF, show vs hide, with vs without, "list" vs "list item", "Stop autoplaying" vs "Autoplay") were never merged automatically. The 8 round 2 misses are paraphrases that share no distinctive word with the original ("my sorting preference is forgotten after logout" vs "remember my sort order") or whose candidates did not include it. The first two sets were used to tune the matcher, so their numbers are optimistic; the round 2 lists were written by someone else, and the matcher was tuned against them afterwards too, so treat 95% as an upper estimate for your own lists, which will differ.

## Limits

- **"Verified" means "its check passed", not "it works".** A grep proves text exists, not behaviour. Checks written by an agent can be wrong or too weak. `check --try` lets the author see a check fail before the fix; a check that passes before any change proves nothing. Items re-raised after passing are flagged for exactly this reason.
- **Re-raise matching is word-based.** It ranks by shared words, so a paraphrase with different key words may not appear among the candidates at all (see Matching quality), and a human still has to decide every `?` item. Only English stop words, synonyms and opposite-word pairs are built in. Use `add --dry-run` to see what would happen, `link`/`new` to decide, and `remove` to undo a bad parse.
- **Parser heuristics.** A plain line that merely looks like a greeting or sign-off ("Cheers, Sam") is skipped; wrapped plain-text lines that are not indented are read as separate items; a heading is recognised only in the forms listed above, and a short unmarked line followed by a list is always read as a heading. `remove` fixes a wrong guess.
- **Tested on Linux only** (Node 22 and 24 in CI). The timeout kills the whole process group, which relies on POSIX behaviour; Windows and macOS are not verified. `cmd` checks use the platform shell.
- **Not a sandbox.** `cmd` checks run with your permissions. A catastrophic regex in a `--regex` grep check can hang `verify`; only `cmd` and `http` checks have timeouts. If fixledger is killed with SIGKILL (which cannot be caught) a running `cmd` check may keep running; SIGHUP, SIGINT and SIGTERM stop it.
- **Output is stored in the ledger.** The last error-looking line of a failing `cmd` check is saved in `ledger.json` and `LEDGER.md`, which you are asked to commit (`check --try` and `verify -v` print the last 12 lines, up to 1500 characters, on the terminal only). Values after `token=`, `secret:`, `password=`, `api_key=`, `AWS_SECRET_ACCESS_KEY=`, `Bearer ...`, and the password in `scheme://user:pass@host` URLs are replaced with `[redacted]`, but that is a pattern match, not a guarantee: do not make a check print secrets.
- **`http` checks** are plain GET: no headers, auth or cookies; redirects are followed; at most 2 MB of body is read; `HTTP_PROXY` is not used.
- **screensweep integration** reads a small subset of `report.json` (below). It is tested against two real reports produced by running `screensweep demo` and `screensweep demo --fixed` from the screensweep repository at commit 657171d (`test/fixtures/screensweep/`, 49 and 52 screens, each with `visibleText`); other screensweep versions and other apps have not been tried.
- **Agent files.** `init --agent` follows the documented formats: [Claude Code skills](https://code.claude.com/docs/en/skills) (`.claude/skills/<name>/SKILL.md` with optional `name`/`description` frontmatter) and [AGENTS.md](https://agents.md) (plain Markdown at the repo root). Whether a given agent loads them and then follows the rules is up to that agent and has not been verified. Claude Code reads `CLAUDE.md` for project memory; fixledger does not write that file.
- **Locking** is advisory and uses a lock file; network file systems were not tested.
- Dates and default build labels come from the local clock.

### screensweep report.json subset

The fields fixledger reads, as written by screensweep 0.1.0 (confirmed against a real `screensweep demo` run, see above):

```json
{
  "screens": [{ "screen": "Profile", "path": "/profile", "state": "dark/small/default-text", "visibleText": ["Profile", "Member since 2024"] }],
  "issues":  [{ "check": "overflow", "path": "/profile", "state": "dark/small/default-text", "message": "..." }]
}
```

`screens` lets fixledger tell "no issue" from "not swept" (not swept is skipped). A requested state matches when all its words (split on `-` and `/`) appear in the report's state, so `dark` matches `dark/small/default-text` (note `large` matches both the large viewport and large text). `route` is accepted as an alias of `path`. `--text-visible` reads `visibleText` (`texts` and `text` are accepted too) and requires the text in every matching state that recorded page text, unless `--any-state` is given; if no matching screen recorded text the check is skipped. Default path `.screensweep/report.json`, override with `--report`.

## Contributing

```sh
git clone https://github.com/boscofoulsham/fixledger && cd fixledger
npm install        # dev dependencies: eslint only
npm run lint
npm test           # node --test; about a minute (the lock test runs 200 trials)
npm run coverage
```

Tests need no network beyond localhost (ports 47300-47399). Please add a test for any new parser or matching rule, including a case that must *not* match.

## License

MIT. Copyright (c) 2026 Bosco Foulsham.
