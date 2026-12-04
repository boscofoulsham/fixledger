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

# The founder pastes the build 2 list. A line carried over word for word is merged; plausible repeats are added with a "?" for triage.
$ fixledger add feedback-build-2.txt
  ! FB-004 re-raised (2nd time) — still failing
      "Remove the debug banner at the top" matches "Remove the debug banner at the top" (score 1)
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
  skipped line 1 (intro): Build 2 notes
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

Things to notice: FB-007 was claimed with no check, so it is never counted as done. FB-002 passed on build 1 and is flagged as regressed on build 2. In the build 2 list one line was carried over word for word (FB-004, "Remove the debug banner at the top") and was merged on its own. Four others were added with a `?` and their closest candidates, because the wording was close to an existing item but not identical. Only the same sentence is merged automatically (byte-identical after trimming the line and a leading list marker, under the same heading; case, punctuation, accents, symbols and emoji all count); a reworded repeat such as "Please remove the debug banner, it's still there" is a triage candidate, not a merge. For the favourite star item `add` says "likely a repeat" (it contains "doesn't"), so the build 2 summary shows the repeat even though a decision is still required; the "smaller" Add recipe button, "Share recipe" and the search-by-ingredient items are new requests (the last one only shares the word "search" or "ingredient" with older items, which the output says). `triage --format compact` prints one line per pending item and `triage --decide <file>` applies a whole file of decisions (`link`, `new`, `remove`, `supersedes`, `withdraws`) at once; `verify --ci` fails until every `?` item is decided.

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
| `add [file\|-] [--source s] [--tag t] [--owner name] [--reimport] [--dry-run] [--json]` | Parse a pasted list into items. A line that is the same sentence as an existing item (byte-identical after trimming the line and a leading list marker; case, punctuation, accents, symbols, emoji and digits all count) is recorded as re-raised, unless it sits under a different set of section headings than that item; every other plausible repeat is added with a `?` and its candidates for triage. A line that does not clearly read as a request or a problem (a name, a title, a reply, a bare remark) is added with a `?` too. Lines under a confirmation heading (`Fixed:`, `Done`, `Working now:`, `✅ Fixed`, `Sorted`), `~~struck~~` lines and praise are confirmations only when they have no sign of a problem in them (no negation, "now", "still", "again", "twice", "wrong", "broken", count with "x" or "times", question mark or request verb): a confirmation is written to the history of the item it matches, with the line as typed, and changes no status. A paste that is byte-identical to one imported earlier the same day is skipped (`--reimport` overrides); any other paste, a list sent again later or with "Still broken:" above it included, is processed and its items are raised again. Every pasted line leaves a trace in `ledger.json` and `LEDGER.md` (item, repeat, confirmation note, or the "Lines that did not become items" list). `--owner` skips chat lines sent by the list owner. |
| `triage [--more] [--format compact] [--decide file] [--json]` | The `?` items, each with its top 3 candidates, scores and the reason for any doubt ("possible opposite", "shares only: tuner"), and the commands to run. `--more` lists up to 10 candidates. `--format compact` prints one line per item. `--decide file` applies one decision per line, all or nothing: `FB-031 link FB-007`, `FB-032 new`, `FB-033 remove` (`FB-033 remove force` for an item with detail lines), `FB-034 supersedes FB-010`, `FB-035 withdraws FB-010`. An item named twice is refused. Items marked "is this a request?" are lines the parser was unsure about. A candidate that is probably the opposite, or an over-correction (the label is on the newer wording only) of the earlier request ("too big now" after "make it bigger"), is labelled `possible opposite` or `possible over-correction/opposite`, and is never merged automatically. |
| `split FB-007 --event 3` (or `split FB-007 "the wording"`) | Undo a wrong merge. `show FB-007` numbers each repeat (`#3`); `link` prints the command with that number, so pasted text is never part of a command you copy. The repeat was recorded by `add`, by a same-heading repeat in one list, or by `link`, but is a different request. The wording becomes an item of its own (open, tagged only with the headings it was raised under). FB-007 goes back exactly to what it was before that repeat: its raise count, aliases and detail lines (a `link` brings back the linked item's whole raise count and aliases, and the linked item itself, with its own repeats, comes back as a new item), and its status (a verified item stays verified with its check, even if `verify` ran in between), unless a later claim or repeat changed it, and a check that now fails still shows as failing. When no repeat is left on FB-007, its `*` marker goes too. Every command that changes an item (`add`, `link`, `claim`, `check`, `wontfix`, `supersede`, `withdraw`, `reopen`, `new`, `verify`, `split`) writes the item's state from before the change into its history event (`before`), and `link` and `remove` keep the whole item in `removed`. The two items are marked as different requests, so neither's wording is merged into the other automatically (each is only a triage candidate for the other). |
| `link FB-031 FB-007 [--force]` | FB-031 is the same request as FB-007: FB-031 is removed, FB-007 is recorded as raised again (its wording is kept as an alias). Works on any item, so a duplicate noticed later can be merged too. It warns when the target was verified (it is marked `regressed (reported)`) and prints the `split FB-007 --event N` command that undoes it. It refuses a target that is itself waiting for triage, and an FB-031 that has a check, a claim, a verification or `wontfix`, unless `--force`. |
| `new FB-031 [FB-032 ...]` | These are different requests: keep them, clear the `?`. |
| `supersede FB-050 FB-026` | FB-050 asks for the opposite of FB-026 ("remove the round-end sound" after "add a round-end sound"). FB-026 is closed as `wontfix`, reason "superseded by FB-050" with the user's wording, so it stops failing every build. |
| `withdraw FB-007 --quote "..."` | The user took FB-007 back. It is closed as `wontfix` with their own words as the reason; `--from FB-msg` takes the quote from the item that holds the message and removes that item. |
| `remove FB-031... [--reason s] [--force] [--dry-run]` | Delete items that should never have been items (parse junk). The id, text, detail lines and reason stay in the ledger's `removed` list; ids are not reused. An item that has detail lines (sub-bullets under it) is refused, and the lines are shown, unless you pass `--force`: a section label with sub-requests swallowed into it is the usual cause, and removing it would lose them. |
| `list [--status a,b] [--tag t] [--json]` | One line per item. `*` after a status: re-raised by a human after its check passed. `?`: needs triage. |
| `show FB-007 [--json]` | Text, detail, aliases, check, last result, history. |
| `check FB-007 <type>` | Attach a check (below). A second check is refused unless you pass `--force`. `--try` runs it without saving (a failing command prints the failure lines it found, then the last lines), `--add` keeps the existing check and requires the new one too (all must pass), `--remove` deletes it, `--regex` makes `--contains`/`--not-contains` patterns. `--any-state` (with `--text-visible`) accepts the text in one state instead of all. `--allow-unknown-id` (with `--no-issue`) accepts a check id that fixledger and the report do not know. `--confirm` is for a person: it clears the `*` marker after you have reviewed the check. Attaching or replacing a check never clears the marker. |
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
| `--screensweep /settings:dark --no-issue overflow` or `--text-visible "Save"` | the screensweep `report.json` has no such issue for that route (and state) / shows the text. `--text-visible` needs the text on **every** matching swept state that records page text (screensweep writes `visibleText` for each screen); `--any-state` accepts one state. It is **skipped**, never a silent pass, when the report is missing, lists no screens, does not cover that route or state, or records no page text for it. `content` is reported once per route, on one state, so for it the requested state is ignored and the result says so. `--text-visible` also needs the text to be readable: when the report lists a `contrast` issue for that route and state whose `text` or `message` quotes the text, the check fails; when the report has no contrast data at all, the pass says "contrast not checked" (pair it with `--no-issue contrast`). A check id that is neither one of screensweep's (listed in the error) nor one the report itself contains (a typo such as `overflw`) is an error at `fixledger check` and a failure in `verify`, listing the valid ids, unless `--allow-unknown-id` is given. A pass says how old the report is, and `verify` warns when the report was written before the item's last claim. |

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

- **Nothing is dropped without a trace.** Every non-blank pasted line ends up as an item (possibly flagged `?`), a repeat recorded on an item (history event `re-raised` or `repeated`, with the line as typed), a confirmation note on the item it is about (history event `confirmed`), a heading (listed in the import record), or a skipped line with its reason (also in the import record). `LEDGER.md` shows the confirmation notes under their items and ends with "Lines that did not become items"; `ledger.json` keeps them in `imports`. A test replays all the fixture lists and checks that every input line can be found in `ledger.json`. What is skipped: a blank line, a line that is only punctuation, emoji or a tick, an *exact plain confirmation* ("works", "fixed", "done" or "sorted", optionally with a subject, "now" and a trailing "thanks"; it is recorded on the matching item or in the import record), a line under a confirmation heading that is the same sentence as an item already tracked, or a bare "fixed" or "works" reply (below), a `~~struck-through~~` line, and metadata (below). An exact confirmation may carry "now" ("search works now"); any other line with "now", and any with "again", "still", "but", "twice", a negation, a count with "x" or "times", a request verb (make, get, add, fix, change, please, should, can you), a question mark or an ALL-CAPS problem word (BROKEN, BUG, CRASH, AGAIN) is not one, and a trailing emoji never makes a line a confirmation. A line is an unflagged item only when it clearly reads as a request or a problem (a request word, a trouble word, a verb about the app, or a full sentence that does not open like a chat reply); every other line, a name, a title, a reply, a bare noun phrase such as "Dark mode", is flagged `?` ("is this a request?") with its original text, so expect real feature requests written as noun phrases to be flagged too (the "real requests flagged" row of the table under Matching quality gives the rate on each set). `add` lists each skipped line with its reason (a plain `add` as well as `add --dry-run`). If every line of a paste is skipped, `add` still writes the import record (each line as typed) and then exits 2 with the lines listed, so nothing is lost silently.
- **Confirmations.** A line under `Fixed:`, `Done`, `**Done**`, `## Done`, `Working now:`, `Done ✅`, `✅ Fixed`, `Fixed, thanks:`, `Fixed (checked on my phone):` or `Sorted` is a confirmation only if, after its list marker and a trailing punctuation mark or emoji are taken off, it is the same sentence as an item already in the ledger (its text or one of its aliases; capitals do not matter), or a bare "fixed", "works", "done" or ✅ reply, and nothing else is left over. Every other line under such a heading is kept as an item flagged `under "Fixed:" — confirmation or still a problem?` (no list of qualifier words is involved: "login, at least for me" and "upload most of the time" are kept the same way as "almost"), and `triage` never suggests `remove` for it. The block ends at any blank line, at any heading-like line (a short line that ends in a colon or starts with `#`, a bold line, a plain line of heading shape after a bulleted list), at any line that starts with a negation or status word (`not`, `still`, `no`, `open`, `outstanding`, `problems`, `new`, `❌`) and at any change of chat sender; a plain status heading such as `Still open` or `Outstanding` is not an item. `~~Struck-through~~` lines say that something works too. A confirmation is never an item, never a re-raise and never a regression: `add` prints it as "confirmed working" with the id it matches, writes a `confirmed` note into that item's history (with the line as typed), and no status changes; a bare reply that matches nothing is listed in the import record. A line of praise with no sign of a problem in it (`dark mode 😍😍`, `paid ✅ ... 🙌🙌`, `price on the class list 👌`) that matches a verified or claimed item is treated the same way and never offered as a repeat; if it matches nothing it is kept and flagged "looks like a confirmation". **One gate.** A line stops being an item only when the whole line matches a narrow shape for its class and nothing is left over (the shapes are data, in `src/shapes.js`): a title is "<App> build 4 feedback" with nothing after it (a dash, a colon or a bracket followed by more words is content: "Build 4 feedback - search returns last year's results" is an item); an introduction, a greeting and a sign-off are made only of their own words ("Thanks, Sam", "Hi all,"); a heading is a tag only when it is a short noun phrase with no verb, number or comparison ("Settings page" is a tag; "Checkout takes 40 seconds" and "Calendar starts on Sunday:" are items, flagged, and still the section context of the lines below them); the list owner's line is skipped only when it is an acknowledgement; a confirmation is a line under an explicit confirmation heading that is the same sentence as a tracked item or a bare "fixed"/"works" reply, or an exact "works now" outside such a heading, with nothing else in it. A line that does not match stays an item, flagged at most, whatever else it looks like; it is never labelled a confirmation, and `triage` never suggests `remove` for it (the item records that the gate kept it, and `triage`, `triage --more` and `show` read that). There is no part-of-speech tagger: a verb is recognised by a list of verbs and by position, and a digit or a comparison also means the line says something. Lines judged by something other than their words are exempt: a separator, a timestamp, a chat header, a system line in its exact shape (`Replying to Ana`, `Liked by Sam`, `Read 09:20`, a WhatsApp group notice), a `~~struck-through~~` line and a closed row of a status column; the same words with text after them (`Replying to Ana: prices in dollars`) are an item. Any sign of a problem makes a line a flagged item instead: a negation, "now", "still", "again", "twice", "wrong", "broken", "bug", "error", "crash", "missing", `doesn't`/`can't`/`won't`, a number with "x" or "times", a question mark, or a request verb ("VAT is now added twice on parts" is a report, not praise).
- **Headings and sections.** A line becomes a tag only when it is explicit and is a short noun phrase (no verb, number or comparison; the gate above): `## Heading`, `**Heading**`, `Heading:` (whose sub-items are full requests), an ALL CAPS label, an emoji-prefixed section such as `🐛 BUGS`, or a numbered section whose lettered or numbered sub-items are each a full request ("1. Login", then "a) wrong error message on a bad password", "b) no spinner while logging in"). A plain `Heading:` label tags the lines under it until the next heading or a blank line. Anything else is an item: a short line with sub-bullets ("Photo upload size", then "- still full size on mobile data") is an item whose sub-bullets are its detail, and when the sub-bullets all read as requests the parent is an item **and** the children are items flagged "detail or separate request?". A short plain line directly above a list is kept as an item flagged "a short line above a list: a heading, or a request of its own?". A heading made only of filler ("couple more from me:") or of status words (`Still broken:`, `Not working`, `Still open`, `Outstanding`, `Open issues:`, `Problems:`) is not a tag. A heading that says something (`## Checkout takes 40 seconds`) is an item flagged "a heading that reads as content", its sub-bullets are its detail when they read as detail, and otherwise it is their section context.
- **Chat exports.** WhatsApp lines (`[03/12/2026, 09:14:02] Name: text` and `03/12/2026, 09:14 - Name: text`), Slack and Teams header lines (`Name  9:58 AM`), transcript timestamps (`[00:00:09]`) and the text prefixes are stripped, so the item text is the message and a repeat still matches. WhatsApp system lines (media omitted, deleted message, the encryption notice, `created group`, `added`, `removed`, `left`, `changed the subject`, `changed this group's icon`, `joined using this group's invite link`, `security code changed`, also when the group's own name is shown as the sender, as in iOS exports where the notice starts with an invisible mark, and the German, Spanish and French notices) are skipped. In an email, a quoted line (after an `On ... wrote:` line, after an Outlook `From: ... Sent: ...` block that is not at the top of the paste, or starting with `>`) is skipped only when the same text is already earlier in the paste or in the ledger; any other quoted line is kept as an item flagged "quoted in an email — request?", because an unrecorded complaint may be in it (the `From:`, `Sent:`, `To:` and `Subject:` lines themselves are skipped as email headers). Short filler ("also", "hola! some from me", "Danke!", "cheers") is not an item.
- **Metadata lines** of exports are skipped with a reason: name-and-time stamps (`Ana Brook — Today at 10:14`, `Name  9:58 AM`), bare timestamps and dates, tapbacks and reactions (`Loved “...”`, `👍 2`, `React: 👍`), delivery words (`Delivered`, `Read 09:20`), tracker status words (`Open`, `In Progress`, `Done`), TestFlight and crash-report fields (`Device: iPhone, iOS 18.1`, `OS:`, `Build:`, `App Version:`, `Locale:`, `Battery:`, `Connection:`, `Timestamp:`, `Tester:`, only when the value is short and says nothing that sounds like a problem; a `Comment:` label is taken off the text), the `New beta feedback - Kettlebook 1.2 (31)` header of a TestFlight mail, Slack thread lines (`3 replies`, `Last reply 2 hours ago`, `View thread`), CSV header rows (every free-text column of a form export that starts with `Timestamp` (a question that is not about the person, the device or a rating: `What do you like?`, `What should we fix?`, `Anything else?`) and every `Summary`, `Title`, `Description` or `Name` column of a tracker export is read: each non-empty answer is a separate item with the question kept as its detail, an answer to a praise question (`What do you like?`) is flagged, and a `Description` cell is flagged as detail or a request; a row with no free-text answer is skipped with its reason and an empty answer does not end the table; a quoted cell that runs over several lines is one answer; a row the tracker marks closed (Status `Done`, `Completed`, `Closed`; a non-empty `Completed At`) is not an open request: it is skipped, recorded as a closed row with its trace, and noted on the item it matches in words that say "closed", not "confirmed working"; a row closed as Won't Do or a duplicate is recorded as closed and is not a confirmation), lines that are only a URL, media placeholders (`[Photo]`, `[Sticker]`, `[Voice message]`, `<Media omitted>`), Messenger and Slack system lines (`You sent`, `Liked a message`, `Dana reacted 👍 to ...`, `Active now`), an en or em dash and a name (`— Dana`), chat lines sent by the list owner that are acknowledgements (`--owner` or `owner` in `config.json`; the owner's name is read from WhatsApp lines, `[hh:mm] name: text`, and the header line above a message in Teams (`Name  09:16`, `Name  9:16 AM`, `Name, 04/12/2026 14:10`, `[08:49] Name`), Slack (`Name  9:58 AM`) and Discord (`Name — 03/12/2026 10:40`, with a role or note in brackets allowed); the attribution lasts only until the next line that looks like ANY header or timestamp, recognised or not (a short name, handle or initials with a time, a bare name, a date), or a blank line, so a tester whose header the parser does not know is not taken for the owner; an owner line is skipped only when it is a narrow acknowledgement ("thanks", "on it", "fixed in build 14", "will look", an emoji), and any other owner line is kept as an item flagged "from the list owner — request?"), and document-comment pane labels (`Comment`, `Reply`, `Resolved`). A sign-off that ends a chat line (`ok that's enough for tonight cheers all 🍻`, `night all`) and a title that names a build (`⚽ Kickabout – build 3 feedback`) are skipped. An emoji-prefixed one or two word line starting with a capital (`✨ New`, `🐛 Bugs`) is a heading. A leading emoji that is not a bullet glyph (`👍 button ...`, `👎 should ask why ...`) stays in the item text.
- **Skipped without a question** are only lines whose whole text is one of the narrow shapes above, with nothing left over: greetings (`Hi all,`), "here is my feedback:" and "<App> build 3 feedback" title lines, sign-offs ("that's all, cheers", "Thanks - Sam", "-- Marta"), the filler above, the list owner's acknowledgements, and plain confirmations (a ticked `[x]` or `✓` box too). An unticked `[ ]` box is never skipped.
- **Flagged `?`**: a line with no clear request or problem in it (a name, a title, a reply such as "ok will look at it tonight", a bare noun phrase), a greeting followed by a sentence, a title with a version number, "looks good now", "X is gone", a line with "now" and a problem word, a name on the last line, prose before the first bullet or after the last, the first and last line of a list with no bullets, quoted email text, a short ALL-CAPS line, a short label with a bracketed note (`STUDIO iPAD (front desk mode)`), a short line above a list (also the section context of the lines below it, so the same line under "iPhone" and "Android" is never merged), and a short remark with an emoji and nothing that asks for anything (`😂 it's fate`, `cloudvault toggle stays on 👍`). `fixledger new FB-xxx` keeps one and `fixledger remove FB-xxx` deletes it.

## Configuration

Optional `.fixledger/config.json`:

```json
{ "matchThreshold": 0.75, "timeoutSeconds": 120, "owner": "Dana" }
```

`matchThreshold` and `--threshold` are kept so old scripts keep working; automatic merging is now exact identity only, so neither changes anything. `owner` is the list owner's name: chat lines sent by that name (WhatsApp exports, `[hh:mm] name: text`, and the header-line formats of Teams, Slack and Discord listed under Metadata lines) that are acknowledgements are skipped as replies, not requests (any other line from the owner is kept as an item, flagged "from the list owner — request?"); the attribution ends at the next header-like line or blank line, recognised or not, so that a tester whose header is not recognised is not taken for the owner; `add --owner` overrides it. The name must match exactly (`Sam` does not match `Sam Okafor`).

Environment: `FIXLEDGER_BUILD` (default build label; otherwise today's date), `NO_COLOR`, `FORCE_COLOR`, `FIXLEDGER_DEBUG=1` (stack traces), `FIXLEDGER_DEMO_PORT`, `FIXLEDGER_NOW` (pins timestamps, used by tests).

Commit `.fixledger/ledger.json` and `LEDGER.md`; the lock file is git-ignored by `.fixledger/.gitignore`.

## How it works

- **Ledger.** `.fixledger/ledger.json` (version 1) holds items and a per-build history. Keys are in a fixed order and items are sorted by id so git diffs stay small. `LEDGER.md` is regenerated from it on every write. Writes go to a temp file and are renamed into place. Writers take `.fixledger/ledger.lock` and wait up to 5 seconds for a live holder before refusing. A lock whose process has died is taken over under a second lock file, so two processes cannot both take it; a 200-trial test with three concurrent writers over a stale lock checks that no write is lost. The ledger also keeps a list of imported lists (`imports`) and of removed items (`removed`), both omitted when empty.
- **Verify.** Every check of every non-wontfix item runs on every `verify`, including items verified long ago. Pass gives `verified`; fail gives `failing`, or `regressed` if it was verified before; no check keeps a claimed item `unchecked`. Runs with `--only` are not recorded as builds.
- **Re-raise matching, two tiers.** Each new item is ranked against every existing item (and the earlier wordings recorded as aliases). Texts are lower-cased and de-accented, stop words are dropped, spellings normalised (color/colour, phone/mobile), a few synonyms and phrases folded ("doesn't work" = broken), plurals and -ing/-ed lightly stemmed, and typos tolerated (edit distance). Rare words weigh more than common ones, and openers such as "add" or "fix" never weigh much. The score is half Dice and half containment of the word sets. Then two decisions:
  - **Automatic re-raise** only when the new line is the same sentence as an existing item or alias: the same characters after trimming the whitespace around the line and a leading list marker (`-`, `*`, `•`, `1.`). Nothing is folded: case, accents, apostrophes, punctuation, spacing inside the line, every symbol, emoji, digit, sign and currency mark is part of the sentence, so "+" and "-", a thumbs-up and a thumbs-down, "10%" and "£10", "£ instead of $" and "$ instead of £", "the ? icon" and "the ! icon", "To Buy" and "To buy" are different requests. A pair that differs only in symbols is labelled `different symbols or emoji`, a difference of case inside quoted text `different case or spelling in quoted text`, and a difference of nothing but case or punctuation `differs only in case or punctuation`. Section context counts too: the line must sit under the same set of place headings (any heading the parser recognises, generic ones such as "Still broken:" or "New" left out, and a short line above a list that the parser flags as a probable heading included). The same line under a different heading, or under none when the item had one, is not merged automatically, inside one list (two items, the second flagged "same text, different section: same request?") or across builds (a triage candidate). If two items carry the same wording and the same headings (after a `split`), the line is a candidate for both and is not merged. Nothing else is merged on its own, whatever the score: a candidate that differs by one word ("Safari" for "Firefox", "miles" for "kilometres", "show" for "hide") goes to triage. Candidates are ranked by the score above and carry labels for what looks different: different numbers or versions, different quoted phrases, opposite words (bigger/smaller, show/hide, add/remove, login/logout, on/off, light/dark, left/right ...), a negation on one side only, different platforms (phone vs desktop), different word order ("French users" vs "English users") and scope words ("only", "also", "instead"). A **reversal term** on one side only (stop, remove, skip, kill, disable, hide, without, fewer, less, prevent, exclude, forget, "get rid of", "no longer", "turn off", "instead of", non-x ...) is labelled `possible opposite`, and a text whose words are all contained in the other but which adds a real word of its own ("list" vs "list item") is labelled `possible narrower or broader request`. A complaint that a fix went too far, on the **newer** line only ("too big now", "bigger than it needs to be", "louder than I wanted", "is now huge", "back to", "revert") after a request for more of the same, is labelled `possible over-correction/opposite`; the older line saying "too big" and the newer asking for "bigger" does not get that label. Labels are hints for the person or agent deciding, not rules.
  - **Different spelling** ("dairy" and "diary", "trail" and "trial"): words matched only by edit distance may be different words, so a typo can make a candidate but never an automatic merge.
  - **Triage** for every other candidate with a score of at least 0.3, or when the new item shares a distinctive keyword (not a common or stop word, not a number or platform) with an existing item, whatever the score: those get candidates scored just above the floor and labelled `shares only: word`. The item is added as new, flagged `?`, and keeps its top 3 candidates with scores. A negation ("doesn't work") is shown as a label but does not lower the score. `fixledger triage` shows them; `link` merges, `new` confirms. The `?` flag fails `verify --ci` and is repeated in `LEDGER.md`, the report, and the generated agent instructions, which tell agents to triage before they start work. A repeat that shares no distinctive word with its original (a pure paraphrase) can still be added with no candidates and no `?`; the measured rate is below. A false automatic merge is the other risk, which is why only identical sentences merge.
- **Importing.** A paste that is byte-identical to a list imported earlier the same day is skipped, and `add` says so ("byte-identical ... already imported today"); `--reimport` records each of its items as raised again. Any other paste is processed normally: the same list on a later day, with a changed tick, with "Still broken:" added above it, or with one line changed. The ledger keeps a hash of the raw paste and its date for this. Stdin pastes get unique default labels. An identical line repeated inside one list is merged; a near repeat inside the same list ("+1 to the HEIC thing" under an item about HEIC) is offered as a triage candidate with the note "earlier in this list", but only when the two lines share a word the rest of the paste does not use, so lines that follow one template ("Make the logo bigger on the X page") do not flag each other.
- **Pasted text and shells.** The generated agent instructions tell an agent never to pass your pasted list through a shell command (quotes, `$` and backticks in feedback would be interpreted). It writes the list to a new file with its file-writing tool (`.fixledger/inbox/<date>-<n>.txt`, a different name for each paste; `init` git-ignores the inbox) and runs `fixledger add <file>`; if it has no file tool, it uses a quoted heredoc, `cat <<'FIXLEDGER_EOF' | fixledger add -`, which the shell does not expand. Both forms are tested with lists containing quotes, `$(...)` and backticks. This depends on the agent following the instructions. The instructions also tell it to run `verify` before `add`, so a regression is recorded before a new list changes anything.
- **Re-raise effects.** The count goes up, the new wording is kept as an alias and the history records it. What happens to the status depends on what was recorded: an item the user reports broken after it was **verified** becomes `regressed (reported)` at once (the user's word is the evidence); the next `verify` runs its check, counts it in "newly regressed" and in the build history if the check fails too, and, if the check passes, says "check passes but you reported it broken: the check may be testing the wrong thing" and leaves the item `open` and marked `*` until it is claimed again. A claim you disagree with (claimed with a check, or claimed with none) goes back to `open`, marked `*` when it had a check. The marker stays until a person runs `check FB-xxx --confirm`; attaching, replacing (`--force`) or re-attaching a check does not clear it. Items already failing or regressed stay as they are. A reversal or a withdrawal is recorded with `supersede` or `withdraw`, which close the old item as `wontfix` with the user's own words as the reason.
- **Safety.** `cmd` checks are shell commands stored in the ledger, so **the ledger is code**: read `.fixledger/ledger.json` (or run `fixledger verify --dry-run`) before verifying a repository you did not write. `-v` prints each command before it runs. `verify` refuses a ledger found above the current git repository (or above the current directory if there is no repo) unless you pass `--allow-outside`; commands that change the ledger refuse one above the current git repository the same way. Nothing is sent anywhere: the only network access is the `http` check you configure.

## Matching quality

Measured on hand-labelled lists, replayed through `add` with every `?` item resolved by an oracle that links to the right candidate if it is listed and otherwise marks the item new (`test/eval.test.js`, `test/round2.test.js`, `test/round4.test.js` to `test/round8.test.js`; floors are asserted in CI). All lists are invented. Every measured figure on this page sits in a generated block: `npm run readme` writes them from the current code and the fixture lists, and `test/readme.test.js` fails when the README differs from that output or when a measured figure appears outside a generated block. The only figures that are not recomputed are the first measurement of each blind set, which describe an older build and are read from `test/fixtures/blind-first-measurements.json`.

<!-- generated:tables -->
Measured by the current code on the labelled lists:

|  | Round 1 lists (4 lists, 29 repeats) | Held-out lists (2 lists, 13 repeats) | Round 2 lists (4 apps x 3 builds, 177 repeats) | Round 3 lists (4 apps x 3 builds, 149 repeats) | Round 4 lists (4 apps x 3 builds, 113 repeats) | Round 5 lists (4 apps x 3 builds, 105 repeats) | Round 6 lists (3 apps x 3 builds, 63 repeats) | Round 7 lists (3 apps x 3 builds, 28 repeats) | Round 8 lists (3 apps x 3 builds, 26 repeats) | Round 9 lists (3 apps x 3 builds, 20 repeats) | Round 10 lists (3 apps x 3 builds, 29 repeats) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Right item among the top 3 candidates, or merged correctly (recall@3) | 29 of 29 (100.0%): 0 merged, 29 listed | 13 of 13 (100.0%): 0 merged, 13 listed | 169 of 177 (95.5%): 0 merged, 169 listed | 139 of 149 (93.3%): 0 merged, 139 listed | 112 of 113 (99.1%): 0 merged, 112 listed | 102 of 105 (97.1%): 3 merged, 99 listed | 63 of 63 (100.0%): 8 merged, 55 listed | 27 of 28 (96.4%): 4 merged, 23 listed | 26 of 26 (100.0%): 6 merged, 20 listed | 20 of 20 (100.0%): 6 merged, 14 listed | 29 of 29 (100.0%): 4 merged, 25 listed |
| Repeats with no candidate at all (a silent duplicate) | 0 of 29 | 0 of 13 | 3 of 177 | 3 of 149 | 1 of 113 | 2 of 105 | 0 of 63 | 1 of 28 | 0 of 26 | 0 of 20 | 0 of 29 |
| Merged automatically, and correct | 0 of 29 | 0 of 13 | 0 of 177 | 0 of 149 | 0 of 113 | 3 of 105 | 8 of 63 | 4 of 28 | 6 of 26 | 6 of 20 | 4 of 29 |
| False automatic merges | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 |
| Items sent to triage | 52 of 81 | 19 of 36 | 226 of 340 | 240 of 348 | 255 of 358 | 248 of 353 | 114 of 175 | 67 of 110 | 62 of 95 | 71 of 102 | 62 of 93 |
| Items sent to triage after the first build | not measured | not measured | not measured | not measured | 240 of 247 | 229 of 238 | 106 of 116 | 61 of 69 | 54 of 66 | 63 of 71 | 56 of 67 |
| Chat lines flagged "is this a request?" | not measured | not measured | 11 | 31 | 55 | 42 | 20 | 17 | 24 | 30 | 26 |
| Real requests flagged "is this a request?" | not measured | not measured | 32 of 329 (9.7%) | 12 of 317 (3.8%) | 6 of 303 (2.0%) | 21 of 310 (6.8%) | 12 of 155 (7.7%) | 3 of 93 (3.2%) | 3 of 71 (4.2%) | 8 of 72 (11.1%) | 2 of 69 (2.9%) |
| Junk accepted without triage (a chat or title line added as a plain item, or sitting in triage unflagged) | not measured | not measured | 0 of 340 | 0 of 348 | 0 of 358 | 1 of 353 | 0 of 175 | 0 of 110 | 0 of 95 | 0 of 102 | 0 of 93 |
| Requests lost by the parser | not measured | not measured | 0 of 329 | 0 of 317 | 0 of 303 | 0 of 310 | 0 of 155 | 0 of 93 | 0 of 71 | 0 of 72 | 0 of 69 |

The blind sets, first measured once with the build named, and again with the current code (the second line of each pair is tuned, so it is not blind):

| | Items | Request lines | Repeats: recall@3 | False automatic merges | Junk accepted without triage | Real requests flagged | Requests lost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Blind set 1, first measurement (82fc3be, never re-run) | 49 | 35 | 5 of 8: 4 merged, 1 listed | 9 (the same line under another heading, + for -, thumbs, £ for $, percent for pounds) | 6 of 49 (12.2%) | not measured | 0 of 35 (and 9 request lines merged into another item) |
| Blind set 1, current code (tuned: the failures were seen) | 45 | 35 | 8 of 8: 1 merged, 7 listed | 0 | 1 of 45 (2.2%) | 3 of 35 (8.6%) | 0 of 35 |
| Blind set 2, first measurement (a7a3e2e, never re-run) | 44 | 29 | 7 of 7: 4 merged, 3 listed | 3 (1 request line (a "!" icon into a "?" icon item) and 2 junk lines (a name into a name)) | 8 of 44 (18.2%) | 4 of 29 (13.8%) | 0 of 29 (and 1 request line merged into another item) |
| Blind set 2, current code (tuned: the failures were seen) | 40 | 29 | 7 of 7: 0 merged, 7 listed | 0 | 0 of 40 (0.0%) | 4 of 29 (13.8%) | 0 of 29 |
| Blind set 3, first measurement (056d948, never re-run) | 45 | 42 | 6 of 8: 0 merged, 6 listed | 0 | 7 of 45 (15.6%) | 8 of 42 (19.0%) | 11 of 42 |
| Blind set 3, current code (tuned: the failures were seen) | 49 | 42 | 11 of 11: 1 merged, 10 listed | 0 | 0 of 49 (0.0%) | 16 of 42 (38.1%) | 0 of 42 |
| Blind set 4, first measurement (7dc8951, never re-run) | 44 | 36 | 13 of 14: 0 merged, 13 listed | 0 | 0 of 44 (0.0%) | 10 of 36 (27.8%) | 4 of 36 |
| Blind set 4, current code (tuned: the failures were seen) | 57 | 40 | 14 of 14: 0 merged, 14 listed | 0 | 0 of 57 (0.0%) | 9 of 40 (22.5%) | 0 of 40 |
| Blind set 5, first measurement (3e4c431, never re-run) | 51 | 30 | 10 of 11: 0 merged, 10 listed | 0 | 4 of 51 (7.8%) | 5 of 30 (16.7%) | 2 of 30 |
| Blind set 5, current code (tuned: the failures were seen) | 48 | 30 | 11 of 12: 1 merged, 10 listed | 0 | 0 of 48 (0.0%) | 4 of 30 (13.3%) | 0 of 30 |
<!-- /generated:tables -->

Rounds 1 to 3 were used to write the rules, and each later round's reviewer lists are the set the rules of that round were written against, so those columns are optimistic; the first measurement of each set, before its fixes, was worse and is in `BUILD_REPORT.md`. A blind set is a group of lists written before any code was changed for the round after it, run once through the build before that round, and never re-run on that build: the "first measurement" lines are the honest ones. The "current code" lines under them are tuned (the failures were seen and fixed), so they must not be quoted as blind. The review-5 lists (`test/fixtures/r5/specs`, twelve labelled lists in Discord, Glint Docs comment, iMessage, Trackr CSV and Linear paste formats among others) are asserted line by line: no request line is lost and no false automatic merge. The "too big now" style over-correction pairs and the opposite pairs from the review are asserted never to merge automatically, and the over-correction ones are labelled `possible over-correction/opposite`. Parser junk was also measured on lists written after the rules (round 3 `m3` to `m6`, round 4 `m7` and `m8`): the first measurement on a new format was always worse than the table above, so expect more unflagged chat lines on a format that is not named in the format section.

The lines that end with "thanks" or "cheers", and the lines under a `Fixed:` heading that are not the same sentence as a tracked item (since round 10), are the reason the "real requests flagged" row goes up: a line with any sign of a problem in it is kept as a flagged item whatever else it looks like, so a real request is now flagged more often than it was, and a request is not silently dropped.

Read this honestly. <!-- generated:notes -->
Automatic merging is only for byte-identical sentences under the same heading, so on realistic lists it merges little (3 of 105 repeats on the round 5 lists, 4 of 28 on the round 7 lists, 6 of 26 on the round 8 lists, 6 of 20 on the round 9 lists, 4 of 29 on the round 10 lists). Nearly every repeat is therefore a decision: after the first build, 229 of 238 items on the round 5 lists went to triage, 61 of 69 on the round 7 lists, 54 of 66 on the round 8 lists and 63 of 71 on the round 9 lists and 56 of 67 on the round 10 lists (the "after the first build" row).
<!-- /generated:notes --> Plan on deciding almost every item after the first build; `triage --format compact` and `triage --decide` exist so that an agent can do it in a few calls. A line whose only difference from an earlier item is case, a full stop, a `!` or a `?` is a candidate, not a repeat: that is deliberate, because a `?` and a `!` can be two different icons. The look-alikes (+ vs -, a thumbs-up vs a thumbs-down, 10% vs £10, $ vs £, bigger vs smaller, pin vs unpin, read vs unread, required vs optional, dairy vs diary, 10 vs 30 minutes, CSV vs PDF, show vs hide, with vs without, "list" vs "list item", Safari vs Firefox, miles vs kilometres, "To Buy" vs "To buy", "?" vs "!") were never merged automatically. The misses are paraphrases that share no distinctive word with the original ("download size still enormous" vs "the app is 180MB") or whose candidates did not include it. Treat the recall@3 row as an upper estimate for your own lists, which will differ.

## Limits

- **"Verified" means "its check passed", not "it works".** A grep proves text exists, not behaviour. Checks written by an agent can be wrong or too weak. `check --try` lets the author see a check fail before the fix; a check that passes before any change proves nothing. Items re-raised after passing are flagged for exactly this reason.
- **Re-raise matching is word-based, and only identical sentences merge.** "Identical" means the same characters after trimming the line and a leading list marker, under the same section headings: nothing is folded, so a repeat that differs by a full stop is a triage candidate. A wrong merge can still happen when two requests are worded identically and mean different things ("Make it bigger" in two places with no heading). `fixledger split` undoes one and marks the two items as different requests. Matching ranks by shared words, so a paraphrase with different key words may not appear among the candidates at all (see Matching quality), and a human still has to decide every `?` item. Only English stop words, synonyms and opposite-word pairs are built in. Use `add --dry-run` to see what would happen, `link`/`new` to decide, and `remove` to undo a bad parse.
- **Input.** `add` reads UTF-8 and UTF-16 (a BOM, or alternating NUL bytes in either byte order), refuses a binary file (other NUL bytes or mostly invalid UTF-8) with exit 2, warns when some characters could not be read as UTF-8 (a Windows-1252 file), and refuses input over 5 MiB. A paste of 20 000 items takes minutes (matching is not linear in the ledger size); the design target is 15 to 40 items per paste.
- **Parser heuristics.** Rules, not understanding: they were written against invented lists, and a new way of writing a sign-off, a title or a metadata line can get through. Anything not clearly chat is kept, and anything that does not clearly read as a request or a problem is flagged "is this a request?" rather than dropped or accepted quietly, which costs one `new` or `remove` per flagged line (the "flagged" and "junk accepted" rows of the table above give the rates on each set). Known gaps: a real feature request written as a bare noun phrase ("Dark mode") is flagged, not trusted; a chat reply that states a result with a trailing emoji can stay in triage unflagged; a request written as a sub-bullet of another item is kept as that item's detail and is not a separate item (listed by `show`; `remove` refuses to delete an item that has detail lines so nothing is swallowed silently); wrapped plain-text lines that are not indented are read as separate items; a heading is recognised only in the forms listed above. A reply such as "Looking into it" or "Will check tomorrow" is flagged, not dropped. Under a bare `Done` heading (no colon) a line is a confirmation only if it matches something in the ledger, so a confirmation of something you never recorded appears as a flagged item.
- **Tested on Linux only** (Node 22 and 24 in CI). The timeout kills the whole process group, which relies on POSIX behaviour; Windows and macOS are not verified. `cmd` checks use the platform shell.
- **Not a sandbox.** `cmd` checks run with your permissions. A catastrophic regex in a `--regex` grep check can hang `verify`; only `cmd` and `http` checks have timeouts. If fixledger is killed with SIGKILL (which cannot be caught) a running `cmd` check may keep running; SIGHUP, SIGINT and SIGTERM stop it.
- **Output is stored in the ledger.** The last error-looking line of a failing `cmd` check is saved in `ledger.json` and `LEDGER.md`, which you are asked to commit (`check --try` and `verify -v` print the lines around failure markers such as `not ok`, `AssertionError`, `expected:` and `Error:`, then the last lines, up to 2500 characters, on the terminal only). Values after `token=`, `secret:`, `password=`, `api_key=`, `AWS_SECRET_ACCESS_KEY=`, `Bearer ...`, and the password in `scheme://user:pass@host` URLs are replaced with `[redacted]`, but that is a pattern match, not a guarantee: do not make a check print secrets.
- **`http` checks** are plain GET: no headers, auth or cookies; redirects are followed; at most 2 MB of body is read; `HTTP_PROXY` is not used.
- **screensweep integration** reads a small subset of `report.json` (below). `--text-visible` can only judge contrast when the report has `contrast` issues; without them it says so and the text may still be too faint to read. It is tested against two real reports produced by running `screensweep demo` and `screensweep demo --fixed` from the screensweep repository at commit 657171d (`test/fixtures/screensweep/`, 49 and 52 screens, each with `visibleText`); other screensweep versions and other apps have not been tried.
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
npm test           # node --test; one to three minutes (the lock test runs 200 trials)
npm run coverage
```

Tests need no network beyond localhost. They use port 0 and their own temporary directories, so two runs (Node 22 and 24, say) can share a machine. Please add a test for any new parser or matching rule, including a case that must *not* match.

## License

MIT. Copyright (c) 2026 Bosco Foulsham.
