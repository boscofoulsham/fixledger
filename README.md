# fixledger

Track every fix you asked an AI agent for until a check proves it, and recheck every old one on every build, so nothing silently fails to land or comes back.

## Why

After each build I paste a 15-40 item feedback list to a coding agent. Some items are quietly not done ("you asked twice, it still only shows X"), some get re-raised the next week, and some fixes break again two builds later. Nothing recorded which items were asked, which the agent *claimed*, and which were ever *checked*. People hit the agent half of this regularly: [an agent claimed a change was already made three times when it never was](https://github.com/anthropics/claude-code/issues/39907), [a long-time user describes overclaiming completion and unverified fixes](https://github.com/anthropics/claude-code/issues/48059), and [another asks completion summaries to separate verified facts from inferred claims](https://github.com/anthropics/claude-code/issues/32296). fixledger is the missing record: each item becomes a tracked unit with a re-runnable check, and every check runs on every build.

## Real output

This is the output of `fixledger demo` (copied as it was printed; the middle is trimmed with `...`). The demo works on a tiny invented recipe web app in a temporary directory: it adds `examples/feedback-build-1.txt`, attaches checks, records the agent's claims, runs `verify`, then edits the app (one fix lands, one breaks), adds `examples/feedback-build-2.txt`, triages the borderline items with one compact listing and one decisions file, and verifies again.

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
      likely a repeat: FB-007 would be raised 2nd time (now unchecked); confirm with "fixledger link FB-014 FB-007"
  ? FB-015  added, needs triage  Add a "Share recipe" button  [recipe-page]
      maybe FB-006 (score 0.699): "Add a "Print recipe" button" [different quoted text]
      maybe FB-003 (score 0.611): "Make the "Add recipe" button bigger on phones" [different quoted text]
4 added, 1 re-raised, 4 of the new ones need triage (1 looks like a repeat of earlier items). Skipped 1 non-item line.
Next: run "fixledger triage --format compact" and decide each "?" item before working on any of them.

# Triage in one go: one compact line per item, then one decisions file. FB-014 is the favourite star again; the others are new requests.
$ fixledger triage --format compact
4 items to triage. Write one decision per line to a file, then: fixledger triage --decide <file>
  FB-031 link FB-007 | FB-031 new | FB-031 remove | FB-031 supersedes FB-010 | FB-031 withdraws FB-010 (one decision per item; lines starting # are ignored; "remove force" for an item with detail lines)
FB-012  "Make the "Add recipe" button smaller on desktop"  =>  FB-006 0.611 failing [different quoted text]; FB-003 0.425 verified [opposite words (larg/smal); different platforms (mobile vs desktop)]
FB-013  "Search should also match ingredient names"  =>  FB-002 0.32 verified [shares only: search]; FB-005 0.32 verified [shares only: ingredient]
FB-014  "Favourite star still doesn't save after reload"  =>  FB-007 0.979 unchecked [negation ("doesnt")]
FB-015  "Add a "Share recipe" button"  =>  FB-006 0.699 failing [different quoted text]; FB-003 0.611 verified [different quoted text]

(wrote decisions.txt: FB-012 new, FB-013 new, FB-014 link FB-007, FB-015 new)
$ fixledger triage --decide decisions.txt
FB-012 kept as a separate item
FB-013 kept as a separate item
FB-014 merged into FB-007: raised 2nd time (claimed done with no check)
FB-015 kept as a separate item
4 decisions applied.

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

Things to notice: FB-007 was claimed with no check, so it is never counted as done. FB-002 passed on build 1 and is flagged as regressed on build 2. In the build 2 list one item was an obvious repeat (FB-004) and was merged on its own. Four others were added with a `?` and their closest candidates, because the wording was close to an existing item but not close enough to be sure. For the favourite star item `add` already says "likely a repeat" (it contains "doesn't", which blocks an automatic merge), so the build 2 summary shows the repeat even though a decision is still required; the "smaller" Add recipe button, "Share recipe" and the search-by-ingredient items are new requests (the last one only shares the word "search" or "ingredient" with older items, which the output says). `triage --format compact` prints one line per pending item and `triage --decide <file>` applies a whole file of decisions (`link`, `new`, `remove`, `supersedes`, `withdraws`) at once; `verify --ci` fails until every `?` item is decided.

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
| `triage [--more] [--format compact] [--decide file] [--json]` | The `?` items, each with its top 3 candidates, scores and the reason for any doubt ("possible opposite", "shares only: tuner"), and the commands to run. `--more` lists up to 10 candidates. `--format compact` prints one line per item. `--decide file` applies one decision per line, all or nothing: `FB-031 link FB-007`, `FB-032 new`, `FB-033 remove` (`FB-033 remove force` for an item with detail lines), `FB-034 supersedes FB-010`, `FB-035 withdraws FB-010`. An item named twice is refused. Items marked "is this a request?" are lines the parser was unsure about. A candidate that is probably the opposite, or an over-correction of the earlier request ("too big now" after "make it bigger"), is labelled `possible opposite` or `possible over-correction/opposite`, and is never merged automatically. |
| `link FB-031 FB-007 [--force]` | FB-031 is the same request as FB-007: FB-031 is removed, FB-007 is recorded as raised again (its wording is kept as an alias). Works on any item, so a duplicate noticed later can be merged too. It refuses a target that is itself waiting for triage, and an FB-031 that has a check, a claim, a verification or `wontfix`, unless `--force`. |
| `new FB-031 [FB-032 ...]` | These are different requests: keep them, clear the `?`. |
| `supersede FB-050 FB-026` | FB-050 asks for the opposite of FB-026 ("remove the round-end sound" after "add a round-end sound"). FB-026 is closed as `wontfix`, reason "superseded by FB-050" with the user's wording, so it stops failing every build. |
| `withdraw FB-007 --quote "..."` | The user took FB-007 back. It is closed as `wontfix` with their own words as the reason; `--from FB-msg` takes the quote from the item that holds the message and removes that item. |
| `remove FB-031... [--reason s] [--force] [--dry-run]` | Delete items that should never have been items (parse junk). The id, text, detail lines and reason stay in the ledger's `removed` list; ids are not reused. An item that has detail lines (sub-bullets under it) is refused, and the lines are shown, unless you pass `--force`: a section label with sub-requests swallowed into it is the usual cause, and removing it would lose them. |
| `list [--status a,b] [--tag t] [--json]` | One line per item. `*` after a status: re-raised by a human after its check passed. `?`: needs triage. |
| `show FB-007 [--json]` | Text, detail, aliases, check, last result, history. |
| `check FB-007 <type>` | Attach a check (below). A second check is refused unless you pass `--force`. `--try` runs it without saving (a failing command prints the failure lines it found, then the last lines), `--add` keeps the existing check and requires the new one too (all must pass), `--remove` deletes it, `--regex` makes `--contains`/`--not-contains` patterns. `--any-state` (with `--text-visible`) accepts the text in one state instead of all. `--confirm` is for a person: it clears the `*` marker after you have reviewed the check. Attaching or replacing a check never clears the marker. |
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
| `--screensweep /settings:dark --no-issue overflow` or `--text-visible "Save"` | the screensweep `report.json` has no such issue for that route (and state) / shows the text. `--text-visible` needs the text on **every** matching swept state that records page text (screensweep writes `visibleText` for each screen); `--any-state` accepts one state. It is **skipped**, never a silent pass, when the report is missing, lists no screens, does not cover that route or state, or records no page text for it. `content` is reported once per route, on one state, so for it the requested state is ignored and the result says so. A check id fixledger does not know (a typo such as `overflw`) is still evaluated against the report (an id that appears in the report's own issues is accepted without a warning), and a pass says "WARNING" with the ids fixledger knows; `fixledger check` also prints the warning on stderr. It is never a permanent skip. |

**Statuses**

| Status | Meaning |
| --- | --- |
| `open` | asked, nothing claimed |
| `claimed` | the agent says it is done; its check has not passed yet |
| `verified` | its check passed on a build |
| `regressed` | was verified, its check now fails; `regressed (reported)` when the user raised it again before `verify` ran (the check is run at the next `verify`: a failure confirms a new regression, a pass keeps the item open as `*`) |
| `failing` | open or claimed, and its check fails |
| `unchecked` | claimed but has no check: highlighted everywhere, never counted as done |
| `wontfix` | your decision, with a reason; its check is not run |

Two markers can follow a status in `list`: `*` (the item was raised again by a human while its check passed, or while it was only claimed, so the check may be testing the wrong thing) and `?` (the item may be an earlier item raised again and needs `link` or `new`).

**Exit codes.** `0` ok. `1` findings: `verify --ci` found something regressed, failing, claimed without a check, open without a check (`--allow-unchecked` waives it), re-raised after verification, waiting for triage, or skipped (`--allow-skips` waives skipped); `check --try` did not pass. `2` usage or user error (bad flag, unknown item, locked ledger, missing ledger). `70` internal error. `129`, `130`, `143` fixledger was stopped by SIGHUP, SIGINT (Ctrl-C) or SIGTERM: it kills the check it was running, releases the lock and exits with that code.

**Feedback list format.** Bullets (`-` `*` `+` `•` and friends), numbering (`1.` `1)` `(1)` `a.` `ii.` `iv)`), checkboxes (`[ ]`, `[x]`, `☐`, `✓`), plain lines, and Windows line endings all work. Deeper-indented bullets become detail on the item above. Each line is decided three ways: an **item**, **not an item**, or **unsure**.

- **Nothing is dropped except three things.** A blank line, a line that is only punctuation, emoji or a tick, and an *exact plain confirmation*: "works", "fixed", "done" or "sorted", optionally with a subject ("login works", "the export is fixed") and a trailing "thanks". A confirmation with "again", "still", "but", a request verb (make, get, add, fix, change, please, should, can you), a question mark or an ALL-CAPS problem word (BROKEN, BUG, CRASH, AGAIN) is not one, and a trailing emoji never makes a line a confirmation. Every other non-empty line is kept as an item; when it is doubtful it is flagged `?` ("is this a request?") with its original text. `add` lists each skipped line with its reason, and `add --dry-run` shows exactly what was parsed and skipped.
- **Headings and sections.** A heading becomes a tag on the items below it: `## Heading`, `**Heading**`, `Heading:`, a short plain line directly followed by a list, an emoji-prefixed section such as `🐛 BUGS`, or an ALL CAPS line **that is followed by a list**. A short ALL-CAPS line with no list under it is an item, flagged. In a numbered, lettered or roman list a label line with sub-items ("1. Login", then "a) wrong error", "b) no spinner") is a tag and each sub-item is its own request; a lone sub-item is detail on its parent. A heading made only of filler ("couple more from me:") is not a tag.
- **Chat exports.** WhatsApp lines (`[03/12/2026, 09:14:02] Name: text` and `03/12/2026, 09:14 - Name: text`), Slack and Teams header lines (`Name  9:58 AM`), transcript timestamps (`[00:00:09]`) and the text prefixes are stripped, so the item text is the message and a repeat still matches. WhatsApp system lines (media omitted, deleted message, the encryption notice) are skipped. Email `>` quoted lines are kept as items flagged "quoted text from an earlier email". Short filler ("also", "hola! some from me", "Danke!", "cheers") is not an item.
- **Skipped without a question** are only lines that are clearly not requests: greetings, "here is my feedback:" and "build 3" or "v0.9 - notes" title lines, sign-offs ("that's all, cheers", "Thanks - Sam", "-- Marta"), the filler above, and plain confirmations (a ticked `[x]` or `✓` box too). An unticked `[ ]` box is never skipped.
- **Flagged `?`**: a greeting followed by a sentence, a title with a version number, "looks good now", "X is gone", a name on the last line, prose before the first bullet or after the last, the first and last line of a list with no bullets, quoted email text, and a short ALL-CAPS line. `fixledger new FB-xxx` keeps one and `fixledger remove FB-xxx` deletes it.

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
  - **Automatic re-raise** only when the score is at least 0.75, at least three meaningful words are shared (or the texts are identical after normalising), one text is contained in the other with little left over, every meaningful word of the shorter text appears in the longer, and nothing contradicts it. Contradictions are different numbers or versions, different quoted phrases, opposite words (bigger/smaller, show/hide, add/remove, login/logout, on/off, light/dark, left/right ...), a negation on one side only, different platforms (phone vs desktop), different word order ("French users" vs "English users") and scope words ("only", "also", "instead"). Two further guards cover what a word list cannot: a **reversal term** on one side only (stop, remove, skip, kill, disable, hide, without, fewer, less, prevent, exclude, forget, "get rid of", "no longer", "turn off", "instead of", non-x ...) is flagged `possible opposite`, and a text whose words are all contained in the other but which adds a real word of its own ("list" vs "list item", "search bar" vs "search bar shortcut", "dark mode" vs "dark mode schedule") is flagged `possible narrower or broader request`. Neither is ever merged automatically; both stay as triage candidates with that label. Direction and degree get the same treatment across comparative forms: "too big now" after "make it bigger" (a fix that went too far), "back to" or "revert" on one side only, "X should scroll" against the report "X scrolls", more/fewer and faster/slower are labelled `possible over-correction/opposite` or `possible opposite` and never merged automatically. Automatic merging is also off for anything that is not the top-ranked candidate.
  - **Different spelling** ("dairy" and "diary", "trail" and "trial"): words matched only by edit distance may be different words, so a typo can make a candidate but never an automatic merge.
  - **Triage** when the score is at least 0.3 but any rule above is not met, or when the new item shares a distinctive keyword (not a common or stop word, not a number or platform) with an existing item, whatever the score: those get candidates scored just above the floor and labelled `shares only: word`. The item is added as new, flagged `?`, and keeps its top 3 candidates with scores. A negation ("doesn't work") is shown as a label but does not lower the score. `fixledger triage` shows them; `link` merges, `new` confirms. The `?` flag fails `verify --ci` and is repeated in `LEDGER.md`, the report, and the generated agent instructions, which tell agents to triage before they start work. A repeat that shares no distinctive word with its original (a pure paraphrase) can still be added with no candidates and no `?`; the measured rate is below. A false automatic merge is the other risk, and the rules above are deliberately strict to avoid it.
- **Importing.** A pasted list is identified by a hash of its content, not by its label, so the same list is never imported twice, and a different list that reuses a label (or a file name) is imported normally. Stdin pastes get unique default labels. An identical line repeated inside one list is merged; a near repeat inside the same list ("+1 to the HEIC thing" under an item about HEIC) is offered as a triage candidate with the note "earlier in this list", but only when the two lines share a word the rest of the paste does not use, so lines that follow one template ("Make the logo bigger on the X page") do not flag each other.
- **Pasted text and shells.** The generated agent instructions tell an agent never to pass your pasted list through a shell command (quotes, `$` and backticks in feedback would be interpreted). It writes the list to a new file with its file-writing tool (`.fixledger/inbox/<date>-<n>.txt`, a different name for each paste; `init` git-ignores the inbox) and runs `fixledger add <file>`; if it has no file tool, it uses a quoted heredoc, `cat <<'FIXLEDGER_EOF' | fixledger add -`, which the shell does not expand. Both forms are tested with lists containing quotes, `$(...)` and backticks. This depends on the agent following the instructions. The instructions also tell it to run `verify` before `add`, so a regression is recorded before a new list changes anything.
- **Re-raise effects.** The count goes up, the new wording is kept as an alias and the history records it. What happens to the status depends on what was recorded: an item the user reports broken after it was **verified** becomes `regressed (reported)` at once (the user's word is the evidence); the next `verify` runs its check, counts it in "newly regressed" and in the build history if the check fails too, and, if the check passes, says "check passes but you reported it broken: the check may be testing the wrong thing" and leaves the item `open` and marked `*` until it is claimed again. A claim you disagree with (claimed with a check, or claimed with none) goes back to `open`, marked `*` when it had a check. The marker stays until a person runs `check FB-xxx --confirm`; attaching, replacing (`--force`) or re-attaching a check does not clear it. Items already failing or regressed stay as they are. A reversal or a withdrawal is recorded with `supersede` or `withdraw`, which close the old item as `wontfix` with the user's own words as the reason.
- **Safety.** `cmd` checks are shell commands stored in the ledger, so **the ledger is code**: read `.fixledger/ledger.json` (or run `fixledger verify --dry-run`) before verifying a repository you did not write. `-v` prints each command before it runs. `verify` refuses a ledger found above the current git repository (or above the current directory if there is no repo) unless you pass `--allow-outside`; commands that change the ledger refuse one above the current git repository the same way. Nothing is sent anywhere: the only network access is the `http` check you configure.

## Matching quality

Measured on hand-labelled lists, replayed through `add` with every `?` item resolved by an oracle that links to the right candidate if it is listed and otherwise marks the item new (`test/eval.test.js`, `test/round2.test.js`; floors are asserted in CI). All lists are invented.

| | Round 1 lists (4 lists, 29 repeats, 52 new) | Held-out lists (2 lists, 13 repeats, 23 new) | Round 2 reviewer lists (4 apps x 3 builds, 177 repeats, 152 new) | Round 3 reviewer lists (4 apps x 3 builds, 149 repeats, 168 new) | Round 4 reviewer lists (4 apps x 3 builds, 113 repeats, 303 request lines) |
| --- | --- | --- | --- | --- | --- |
| Right item among the top 3 candidates (recall@3) | 29 of 29 (100%) | 13 of 13 (100%) | 169 of 177 (95.5%) | 139 of 149 (93.3%) | 112 of 113 (99.1%) |
| Repeats with no candidate at all (a silent duplicate) | 0 | 0 | 3 of 177 (1.7%) | 3 of 149 (2.0%) | 1 of 113 (0.9%) |
| Merged automatically, and correct | 4 of 29 | 1 of 13 | 3 of 177 | 0 of 149 | 10 of 113 |
| False automatic merges | 0 | 0 | 0 | 0 | 0 |
| Items sent to triage | 46 of 81 (25 repeats, 21 new) | 18 of 36 (12 repeats, 6 new) | 209 of 329 (166 repeats with the right item listed, 5 with only wrong candidates, 38 new) | 215 of 325 (139 repeats with the right item listed, 7 with only wrong candidates, 61 new, 8 chat lines flagged "is this a request?") | 241 of 358 (186 requests, 55 chat lines of which 54 flagged "is this a request?") |
| Junk accepted without triage (a chat or title line added as a plain item) | 0 | 0 | 0 of 329 | 0 of 325 (the reviewer counted 22 of 338 with the previous parser) | 0 of 114 chat lines became plain items; 1 (0.9%) sat in triage without a flag ("thanks for removing the stars, much cleaner") |
| Requests lost by the parser | 0 | 0 | 0 | 0 (the previous parser lost 1) | 0 of 303 |

The round 1 and round 2 columns, and the round 3 column for the parser rules, were used to write the rules, so they are optimistic; the round 3 matching column is the first measurement of the matcher on those lists. Parser junk was also measured on four more lists I wrote for this (`test/fixtures/r3/m3` to `m6`, 22 chat lines and 36 requests between them): with the round 2 parser 9 of the 22 chat lines became plain items; the rules were then widened (prose outside the bullets, names and thanks on the last line, version-numbered titles), after which 0 did. The last of the four (`m6`, plain lines with no bullets) was written after those rules and was not tuned on: 0 of its 2 chat lines were accepted and none of its 7 requests were lost. No real request was flagged "is this a request?" on any of these lists, but a request that looks like chat will be, and costs one `new`.

Round 4 (`test/fixtures/r4/specs`, twelve labelled lists of WhatsApp, Slack, email and voice-transcript style from the round 4 review, replayed by `test/round4.test.js` and `test/eval-r4-lib.js`) is the column the round 4 rules were written against, so it is optimistic. What it measures: no request line is lost (0 of 303, asserted line by line for every labelled list); 0 of 114 chat lines became a plain item and 54 are flagged; 0 false automatic merges; 10 of 113 repeats merged on their own; builds 2 and 3 send 230 of 247 items (93%) to triage. The 16 "too big now" style over-correction pairs and the 41 opposite pairs from the review are asserted never to merge automatically, and the over-correction ones are labelled `possible over-correction/opposite`. Two lists I wrote afterwards in formats not seen before (`test/fixtures/r4/specs/m7.spec`, a Teams paste, and `m8.spec`, a voice-note transcript; 22 request lines and 28 chat lines between them) were measured once before any change: 0 of 22 requests lost, and 12 of the 28 chat lines became plain items (6 of 19 and 6 of 9). The chat rules were then widened for those formats, after which m7 has 0 plain chat items and m8 has 1 (a transcript fragment, "which is horrible at night", that continues the previous sentence). The "after" numbers are tuned and therefore optimistic; the first measurement is the honest one.

Read this honestly. Automatic merging is very narrow: any reversal ("stop", "remove", "without", "fewer"), narrowing ("list" vs "list item"), contradiction or differently spelled word keeps an item out of it, and so do most plain paraphrases. On the round 3 lists it merged nothing on its own (0 of 149 repeats), so the "re-raised (3rd time)" line of the demo does not appear for realistic lists; `add` instead prints "likely a repeat: FB-007 would be raised 2nd time" under a strong candidate that still needs your decision. Nearly every repeat is therefore a decision: on the round 3 lists build 1 sends 2 of 107 items to triage and builds 2 and 3 send 213 of 218 (98%), 61 of the 215 being new requests that only share a word with an older one. An earlier version of this file said "roughly 4 in 10", which understated the load (the round 2 review measured 52% overall and 77% in builds 2 and 3 with the previous matcher); with the keyword rule added since, the figures are 64% overall and 94% in builds 2 and 3 on the round 2 lists and 66% and 98% on the round 3 lists. Plan on deciding almost every item after the first build; `triage --format compact` and `triage --decide` exist so that an agent can do it in a few calls (roughly 27 decisions per build per app in the review). The look-alikes (bigger vs smaller, pin vs unpin, read vs unread, required vs optional, dairy vs diary, 10 vs 30 minutes, CSV vs PDF, show vs hide, with vs without, "list" vs "list item", "Stop autoplaying" vs "Autoplay") were never merged automatically. The misses are paraphrases that share no distinctive word with the original ("download size still enormous" vs "the app is 180MB") or whose candidates did not include it. The matcher was tuned on the first sets; treat 93 to 95% as an upper estimate for your own lists, which will differ.

## Limits

- **"Verified" means "its check passed", not "it works".** A grep proves text exists, not behaviour. Checks written by an agent can be wrong or too weak. `check --try` lets the author see a check fail before the fix; a check that passes before any change proves nothing. Items re-raised after passing are flagged for exactly this reason.
- **Re-raise matching is word-based.** It ranks by shared words, so a paraphrase with different key words may not appear among the candidates at all (see Matching quality), and a human still has to decide every `?` item. Only English stop words, synonyms and opposite-word pairs are built in. Use `add --dry-run` to see what would happen, `link`/`new` to decide, and `remove` to undo a bad parse.
- **Parser heuristics.** Rules, not understanding: they were written against invented lists, and a new way of writing a sign-off or a title can get through. Anything not clearly chat is kept, and anything doubtful is flagged "is this a request?" rather than dropped or accepted quietly, which costs one `new` or `remove` per flagged line (54 of the 358 items on the round 4 lists, 15%, most of them chat). Wrapped plain-text lines that are not indented are read as separate items; a heading is recognised only in the forms listed above. Chat export formats other than the ones named in the format section may leave a header or system line as an item (one such line out of 114 chat lines was unflagged on the round 4 lists, and 1 of 9 chat lines of the unseen voice transcript). A line that is a request but also looks like chat can still be flagged, never skipped; a line that only looks like a heading and has a list under it is read as one, so a request written as a short line above its own sub-bullets becomes a tag and the sub-bullets become items (`remove` refuses to delete an item that has detail lines for the same reason).
- **Tested on Linux only** (Node 22 and 24 in CI). The timeout kills the whole process group, which relies on POSIX behaviour; Windows and macOS are not verified. `cmd` checks use the platform shell.
- **Not a sandbox.** `cmd` checks run with your permissions. A catastrophic regex in a `--regex` grep check can hang `verify`; only `cmd` and `http` checks have timeouts. If fixledger is killed with SIGKILL (which cannot be caught) a running `cmd` check may keep running; SIGHUP, SIGINT and SIGTERM stop it.
- **Output is stored in the ledger.** The last error-looking line of a failing `cmd` check is saved in `ledger.json` and `LEDGER.md`, which you are asked to commit (`check --try` and `verify -v` print the lines around failure markers such as `not ok`, `AssertionError`, `expected:` and `Error:`, then the last lines, up to 2500 characters, on the terminal only). Values after `token=`, `secret:`, `password=`, `api_key=`, `AWS_SECRET_ACCESS_KEY=`, `Bearer ...`, and the password in `scheme://user:pass@host` URLs are replaced with `[redacted]`, but that is a pattern match, not a guarantee: do not make a check print secrets.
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

`screens` lets fixledger tell "no issue" from "not swept" (not swept is skipped). screensweep writes states as `theme/viewport/text`, for example `dark/small/default-text`. A requested state matches when each of its `/`-separated parts equals one whole part of the report's state, so `dark` and `dark/small` match `dark/small/default-text`, and `large-text` matches only the large-text states, not `large/default-text` (`large` alone is the large viewport). States written with other separators match by word. A failing `--no-issue` check names the states it found. `route` is accepted as an alias of `path`. `--text-visible` reads `visibleText` (`texts` and `text` are accepted too) and requires the text in every matching state that recorded page text, unless `--any-state` is given; if no matching screen recorded text the check is skipped. Default path `.screensweep/report.json`, override with `--report`.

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
