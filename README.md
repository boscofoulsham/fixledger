# fixledger

Track every fix you asked an AI agent for until a check proves it, and recheck every old one on every build, so nothing silently fails to land or comes back.

## Why

After each build I paste a 15-40 item feedback list to a coding agent. Some items are quietly not done ("you asked twice, it still only shows X"), some get re-raised the next week, and some fixes break again two builds later. Nothing recorded which items were asked, which the agent *claimed*, and which were ever *checked*. People hit the agent half of this regularly: [an agent claimed a change was already made three times when it never was](https://github.com/anthropics/claude-code/issues/39907), [a long-time user describes overclaiming completion and unverified fixes](https://github.com/anthropics/claude-code/issues/48059), and [another asks completion summaries to separate verified facts from inferred claims](https://github.com/anthropics/claude-code/issues/32296). fixledger is the missing record: each item becomes a tracked unit with a re-runnable check, and every check runs on every build.


## Real output

This is the output of `fixledger demo` (copied as it was printed; the middle is trimmed with `...`). The demo works on a tiny invented recipe web app in a temporary directory: it adds `examples/feedback-build-1.txt` (a plain list, one request per line), attaches checks, records the agent's claims, runs `verify`, then edits the app (one fix lands, one breaks), adds `examples/feedback-build-2.txt`, triages the borderline items with one compact listing and one decisions file, and verifies again.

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
      maybe FB-003 (score 0.371): "Make the "Add recipe" button bigger on phones, at least 44px tall" [shares only: button]
  ? FB-013  added, needs triage  Search should also match ingredient names  [home-screen]
      maybe FB-002 (score 0.32): "The search box needs the placeholder "Search recipes"" [shares only: search]
      maybe FB-005 (score 0.32): "Ingredient quantities should show units (g, ml)" [shares only: ingredient]
  ? FB-014  added, needs triage  Favourite star still doesn't save after reload  [recipe-page]
      maybe FB-007 (score 0.979): "The favourite star must save after reload" [negation ("doesnt")]
      likely a repeat: FB-007 would be raised 2nd time (now unchecked); confirm with "fixledger link FB-014 FB-007"
  ? FB-015  added, needs triage  Add a "Share recipe" button  [recipe-page]
      maybe FB-006 (score 0.699): "Add a "Print recipe" button" [different quoted text]
      maybe FB-003 (score 0.525): "Make the "Add recipe" button bigger on phones, at least 44px tall" [different quoted text]
  heading line 1: ## Home screen
  heading line 6: ## Recipe page
4 added, 1 re-raised, 4 of the new ones need triage (1 looks like a repeat of earlier items).
Next: run "fixledger triage --format compact" and decide each "?" item before working on any of them.

# Triage in one go: one compact line per item, then one decisions file. FB-014 is the favourite star again; the others are new requests.
$ fixledger triage --format compact
4 items to triage. Write one decision per line to a file, then: fixledger triage --decide <file>
  FB-xxx link FB-yyy | FB-xxx new | FB-xxx remove | FB-xxx supersedes FB-yyy | FB-xxx withdraws FB-yyy (one decision per item; lines starting # are ignored; "remove force" for an item that has a check, a claim or a marker)
FB-012  "Make the "Add recipe" button smaller on desktop"  =>  FB-006 0.611 failing [different quoted text]; FB-003 0.371 verified [shares only: button]
FB-013  "Search should also match ingredient names"  =>  FB-002 0.32 verified [shares only: search]; FB-005 0.32 verified [shares only: ingredient]
FB-014  "Favourite star still doesn't save after reload"  =>  FB-007 0.979 unchecked [negation ("doesnt")]
FB-015  "Add a "Share recipe" button"  =>  FB-006 0.699 failing [different quoted text]; FB-003 0.525 verified [different quoted text]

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

Things to notice: FB-007 was claimed with no check, so it is never counted as done. FB-002 passed on build 1 and is flagged as regressed on build 2. In the build 2 list one line was carried over word for word (FB-004, "Remove the debug banner at the top") and was merged on its own. Four others were added with a `?` and their closest candidates, because the wording was close to an existing item but not identical. Only the same sentence is merged automatically (byte-identical after trimming the line and a leading list marker, under the same heading; case, punctuation, accents, symbols and emoji all count); a reworded repeat such as "Please remove the debug banner, it's still there" is a triage candidate, not a merge. For the favourite star item `add` says "likely a repeat" (it contains "doesn't"), so the build 2 summary shows the repeat even though a decision is still required; the "smaller" Add recipe button, "Share recipe" and the search-by-ingredient items are new requests. `triage --format compact` prints one line per pending item and `triage --decide <file>` applies a whole file of decisions (`link`, `new`, `remove`, `supersedes`, `withdraws`) at once; `verify --ci` fails until every `?` item is decided.

## What goes in

`fixledger add` reads exactly two forms of input. It does not read chats, e-mails, quotes, headers or "works now" replies, because every round of reading those kept finding another layout that was read wrongly. Feedback in any other shape is converted first, by the coding agent (below).

**1. A plain list: one request per line.**

```text
## Home screen
- The page title should say "Recipe Box"
- Remove the debug banner at the top

## Recipe page
1. Add a "Print recipe" button
2. The favourite star must save after reload
```

A leading marker (`-`, `*`, `+`, `•`, `1.`, `1)`) and a `[ ]` or `[x]` box are taken off. Blank lines are ignored. A `## Section` heading (two to six `#`, then a space) is the place of the lines under it (a tag made from the heading with any e-mail address masked; a deeper `###` heading nests under it). Every other line is an item, whatever it says, including one that starts with a single `# ` ("# of sets resets to 3" is a request, not a heading), so a line you did not mean as a request has to be removed with `fixledger remove`. A line of only punctuation (`---`), or a marker with nothing after it (`1.`), is skipped and listed; a line of only an emoji is an item. `add` prints every line it read: each item, each skipped line with its reason, and each `##` heading (`heading line 6: ## ...`, with a warning when nothing is under it, because it may be a request typed as a heading); `--json` has the same in `headings` and `skipped`. With `--json`, a command that fails with a user error (an unknown id, a missing file) still exits 2 and prints `{"error": "...", "code": 2}` on stdout, with the message on stderr as well.

<!-- generated:pasted -->
If a line matches one of these layouts, it is still added, and `add` prints one warning saying the conversion step was skipped (a pasted chat, ticket or e-mail that uses none of them gets no warning):

- a bracketed or leading date and time: [07.12.26 19:04], 12/07/2026, 19:04
- a bracketed clock time: [19:04]
- a name before a bracketed date and time
- a name followed by a time on its own line (Slack, Teams, transcripts): Hollis Varga 10:42 AM
- a day name or Today/Yesterday with a time (Messages): Today 18:03, Tue 6:03 PM
- a delivery receipt: Delivered, Read 18:31
- a name and a date with a time (help desks): Noor Halvey - Dec 9, 2026 08:14
- a ticket header: Ticket #, Status:, Priority:, Requester:, Assignee:, Reporter:
- a GitHub issue copy: "opened this issue", "<name> commented", Labels, Assignees
- a bare clock line (Android Messages): 12:41 PM
- a name, a dot and a date or age (Intercom, Figma, forums): Wren Abara · 9 Dec 10:02, Bea Lund · 2d
- a comment footer or vote count: Reply · Resolve, ▲ 14 ▼
- a speaker label for you: You:
- a Zoom chat line: 10:02:15 From Name to Everyone:
- a Telegram line: Name, [9 Dec 2026 at 21:14]:
- a Mastodon footer: 2h · Reply · Boost, 45m · 2 boosts
- a comment time (Google Docs): 10:14 AM Dec 9
- a card line (Trello): Name  9 Dec at 14:02, Checklist 1/3
- an age line (Hacker News, Asana): 4 hours ago | next [–], Name  2 days ago
- a short-video comment footer: 2d  Reply, ♡ 214
- an e-mail reply line: On ... wrote:
- a forwarded or original message banner
- a > quote
- an e-mail header: From:, Sent:, To:, Cc:, Subject:, Date:, Reply-To:
- a mobile signature: Sent from my iPhone
- a Google Forms response view: Survey title - Response 4 of 9, Submitted 9 Dec 2026, 18:22
- a voting board: ▲ 31 Title, Planned · 9 comments (also Open, Under review, In progress)
- a spreadsheet pasted as tab-separated rows (a UAT sheet): four or more cells on one line
- a WebVTT transcript: WEBVTT, 00:00:01.000 --> 00:00:04.500, <v Name>
- a JSON export of comments: "comment": "...", "body": "...", "created_at": "..."
- a notes checklist: ☐ or ☑ before each line
- an AI meeting summary: Meeting summary for ..., Quick recap, Next steps, Summary, Action items
- a message board line with the month first: Name · Dec 10 · 9:14am
- an IRC log: 19:00 <nick> text, 19:00 -!- joins, --- Log opened
- a Word comments export: [MR1] Name, date, Anchored text:
- a Logseq or Roam outline: collapsed:: true, id:: ..., SCHEDULED:
- a newline-delimited JSON log: {"ts": ...}
- an Android SMS backup (XML): <sms ... body="...">
- a raw HTML e-mail: <br> twice or at an end of a line, <blockquote>
- an Org-mode outline: ** TODO, :PROPERTIES:
- a Confluence wiki table: ||Heading||Heading||
- a TestFlight or App Store Connect copy: Feedback, Comment, Screenshot, Dec 9, 2026 at 7:41 PM, iOS 18.2, Battery 64%, Connection Type
<!-- /generated:pasted -->

**2. A table, when each cell is already one request** (a tracker export with one title per row, say): a `.csv` or `.tsv` file, or any input with `--csv`. You name the column that holds requests; nothing is guessed. A table is only for cells that are already one request; a form or spreadsheet export whose answers can hold several requests ("The PDF cuts the last line. Also the cover page has the wrong date") is not read this way, because a cell is one item and the second request would be lost inside the first: the agent converts it to a plain list like a chat (below).

```sh
fixledger add form.csv --column "What went wrong?" --column "What should we add?"
fixledger add tracker.csv --column Title --status-column Status
```

Each non-empty cell is one item (a cell with line breaks is one item); an empty cell is skipped and listed. `--column` is repeatable and matches the whole header, ignoring capitals. With `--status-column`, a closed row is not added: it is noted as "closed in tracker" on the matching item. The rule, as the code states it:

<!-- generated:closed -->
A row whose status cell is Done, Closed, Fixed, Resolved, Complete, Completed, Won't fix, Won't do, Wontfix or Duplicate, and nothing else: the whole cell, ignoring capitals, spaces, quote marks and apostrophes of any kind (round the cell or a word; inside Won't exactly one apostrophe), brackets of any kind, the marks . ! : ; , and the positive marks ✅ ✔ ☑ ✓ 👍 🎉 🙌 (with skin tones) or a happy emoticon (:) :-) ;) ;-) =) :D (:) as a separate word beside the word. A hyphen or underscore inside a word, a lone skin tone or joiner, an emoticon that is not listed (glued to a word, doubled, or another face), and an empty box keep the row an item. Any other word, number, date, time or version, any other emoji or symbol, or a question mark in the cell keeps the row an item, flagged with that text.
<!-- /generated:closed -->

A status that starts with a closed word but is not plainly closed (`Done - not for me`, `Resolved?`) leaves the row an item, flagged with that text, so an uncertain status never closes a row. Any other status (`In progress`, `Not done`) leaves a plain item. A CSV separated by semicolons (a spreadsheet saved for a European locale) is read that way, and a CR-only file is read; `add` prints one warning for a semicolon file, for a quote that never closes and for rows with more cells than the header, and still adds what it read. Without `--column`, `add` stops and lists the headers.

**3. Everything else is the agent's job.** `fixledger init --agent` writes instructions for your coding agent ([the text is in `src/agent.js`](src/agent.js), and ends up in `.claude/skills/fixledger/SKILL.md` and `AGENTS.md`). They tell it to turn a chat export, an e-mail thread, a TestFlight or App Store Connect copy, a form export with compound answers or a message in the conversation into the plain list first: one request per line, a message that asks for two things split in two, greetings, thanks, names, time stamps, device lines and quoted text dropped, the tester's own wording kept, and the repeats left in (`add` finds them). For example, this chat paste (invented)

```text
[07.12.26 19:04] Pip: hi! loving the timer so far
[07.12.26 19:05] Pip: the pause button does nothing on my iPad and the sound is too quiet. also can you add a dark mode?
[07.12.26 19:09] Pip: sorry, ignore the pause thing, it works now
```

becomes

```text
The pause button does nothing on my iPad
The sound is too quiet
Can you add a dark mode?
```

and, once the pause item has an id, `fixledger confirm FB-001 --note "Pip: it works now"`. `confirm` writes the tester's note to the item's history and changes no status: only a passing check verifies. The agent writes the list to a new file with its file-writing tool, so pasted text never passes through a shell.

**The cost.** The conversion is done by a language model, so it can drop a request, merge two, or keep a line that is not one. `add` prints every line it read, so the list can be checked, and `remove` and `split` undo a wrong item or merge. Nothing in the tool can tell you that the agent left a request out of the list.

## Quickstart

Needs Node 22 or newer. No dependencies.

```sh
npx fixledger demo                 # a few seconds; works in a temp directory, changes nothing of yours
```

In your own project:

```sh
cd your-project
npx fixledger init --agent         # creates .fixledger/, plus a Claude Code skill and an AGENTS.md section
npx fixledger add feedback.txt     # a plain list, one request per line (see "What goes in")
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

Run `fixledger <command> --help` for every option. Global: `-C, --dir <path>` (before or after the command; it needs a directory), `-h`, `-V`. Only the ledger follows `-C`: a file you name (`add feedback.txt`, `triage --decide file`) is read from the current directory, so in `notes/` the command `fixledger -C ../app add feedback.txt` reads `notes/feedback.txt` and writes `../app/.fixledger`; a missing file is reported with the full path that was looked for. Commands that change the ledger (`add`, `confirm`, `link`, `new`, `remove`, `check`, `claim`, `wontfix`, `reopen`) refuse a ledger found above the current git repository unless you pass `--allow-outside`.

| Command | What it does |
| --- | --- |
| `init [--agent] [--force] [--dry-run]` | Create `.fixledger/ledger.json`. `--agent` also writes `.claude/skills/fixledger/SKILL.md` and an `AGENTS.md` section. Existing files are never overwritten without `--force`; `--dry-run` lists what would be written. |
| `add [file\|-] [--source s] [--tag t] [--csv --column h ... --status-column h] [--reimport] [--dry-run] [--json]` | Add a list of requests (the two input forms are under "What goes in"). A line that is the same sentence as an existing item (identical after trimming the line and a leading list marker and folding runs of spaces, tabs, no-break spaces and zero-width characters; case, punctuation, accents, symbols, emoji and digits all count) is recorded as re-raised, unless it sits under a different set of `##` headings than that item; every other plausible repeat is added with a `?` and its candidates for triage. A paste that is byte-identical to one imported earlier the same day is skipped (`--reimport` overrides); any other paste is processed and its items are raised again. Every line or table cell of the input leaves a trace in `ledger.json` and `LEDGER.md` (an item, a repeat, a closed-row note, or the "Lines that did not become items" list). A line that looks like a pasted chat or e-mail is still added, with one warning. Email addresses are masked before anything is stored or shown. |
| `triage [--more] [--format compact] [--decide file] [--json]` | The `?` items, each with its top 3 candidates, scores and the reason for any doubt ("possible opposite", "shares only: tuner"), and the commands to run. `--more` lists up to 10 candidates. `--format compact` prints one line per item. `--decide file` applies one decision per line, all or nothing: `FB-031 link FB-007`, `FB-032 new`, `FB-033 remove` (`FB-033 remove force` for an item that has a check, a claim or a marker), `FB-034 supersedes FB-010`, `FB-035 withdraws FB-010`. An item named twice is refused. A candidate that is probably the opposite, or an over-correction (the label is on the newer wording only) of the earlier request ("too big now" after "make it bigger"), is labelled `possible opposite` or `possible over-correction/opposite`, and is never merged automatically. |
| `split FB-007 --event 3` (or `split FB-007 "the wording"`) | Undo a wrong merge. `show FB-007` numbers each repeat (`#3`); `link` prints the command with that number, so pasted text is never part of a command you copy. The repeat was recorded by `add`, by a same-heading repeat in one list, or by `link`, but is a different request. The wording becomes an item of its own (open, tagged only with the headings it was raised under). FB-007 goes back exactly to what it was before that repeat: its raise count and aliases (a `link` brings back the linked item's whole raise count and aliases, and the linked item itself, with its own repeats, comes back as a new item), and its status (a verified item stays verified with its check, even if `verify` ran in between), unless a later claim or repeat changed it, and a check that now fails still shows as failing. The one exception is the report itself: an item that carries the `*` marker (`open*` or `regressed (reported)`) keeps it through a split, even when the repeat being split is the one that set it, and the item split off from it is marked too. Only a person clears it, with `check FB-007 --confirm`. Every command that changes an item (`add`, `link`, `claim`, `check`, `wontfix`, `supersede`, `withdraw`, `reopen`, `new`, `verify`, `split`) writes the item's state from before the change into its history event (`before`), and `link` and `remove` keep the whole item in `removed`. The two items are marked as different requests, so neither's wording is merged into the other automatically (each is only a triage candidate for the other). |
| `link FB-031 FB-007 [--force] [--confirm]` | FB-031 is the same request as FB-007: FB-031 is removed, FB-007 is recorded as raised again (its wording is kept as an alias). Works on any item, so a duplicate noticed later can be merged too. It warns when the target was verified (it is marked `regressed (reported)`) and prints the `split FB-007 --event N` command that undoes it. It refuses a target that is itself waiting for triage, and an FB-031 that has a check or whose status is anything but open (claimed, failing, verified, regressed, wontfix), unless `--force`. A marked FB-031 takes its `*` marker (and its report history) to the target. When either item is marked and FB-007 is not open, verified or regressed (claimed, failing, wontfix), the link is refused unless a person passes `--confirm`; a `triage --decide` link line is refused in that case too. |
| `new FB-031 [FB-032 ...]` | These are different requests: keep them, clear the `?`. |
| `supersede FB-050 FB-026 [--confirm]` | FB-050 asks for the opposite of FB-026 ("remove the round-end sound" after "add a round-end sound"). FB-026 is closed as `wontfix`, reason "superseded by FB-050" with the user's wording, so it stops failing every build. An item marked `*` is refused unless a person passes `--confirm` (agents never do). |
| `withdraw FB-007 --quote "..." [--confirm]` | The user took FB-007 back. It is closed as `wontfix` with their own words as the reason; `--from FB-msg` takes the quote from the item that holds the message and removes that item. |
| `remove FB-031... [--reason s] [--force] [--confirm] [--dry-run]` | Delete items that should never have been items (parse junk). The id, text and reason stay in the ledger's `removed` list; ids are not reused. An item that has a check, a claim, a verification, a re-raise marker or text kept under it is refused, and what would go with it is shown, unless you pass `--force`: removing it would delete that record. A marked item also needs a person's `--confirm`. |
| `list [--status a,b] [--tag t] [--json]` | One line per item. `*` after a status: re-raised by a human after its check passed. `?`: needs triage. |
| `show FB-007 [--json]` | Text, detail, aliases, check, last result, history. |
| `check FB-007 <type>` | Attach a check (below). A second check is refused unless you pass `--force`. `--try` runs it without saving (a failing command prints the failure lines it found, then the last lines), `--add` keeps the existing check and requires the new one too (all must pass), `--remove` deletes it, `--regex` makes `--contains`/`--not-contains` patterns. `--any-state` (with `--text-visible`) accepts the text in one state instead of all. `--allow-unknown-id` (with `--no-issue`) accepts a check id that fixledger and the report do not know. `--confirm` is for a person: it clears the `*` marker after you have reviewed the check. Attaching or replacing a check never clears the marker. |
| `confirm FB-007... [--note s]` | A tester said this works. The note goes into the item's history (the tester's words, with email addresses masked) and nothing else changes: no status moves and nothing is verified, because only a passing check verifies. Use it instead of putting "X works now" in a list. |
| `claim FB-007... [--note s]` | Record "the agent says it is done" with the git HEAD commit. Not verification. |
| `verify [--build label] [--only ids\|statuses] [--ci] [--allow-skips] [--allow-unchecked] [--timeout s] [-v] [--dry-run] [--allow-outside] [--json]` | Run every check, update statuses, print the summary. With `--dry-run` nothing runs and nothing is written, but `--ci` gives a verdict on what is recorded (no check runs: that is the point of a dry run before you verify a repository you did not write). It fails (exit 1) for a marked, regressed, failing or waiting item. A marked item or one waiting for triage fails a real run too, so a marked ledger always exits 1; a failing or regressed item may pass when its check runs, and a real run can find new failures, so the dry-run and real verdicts can differ in both directions. |
| `report [--md\|--json]` | Summary, items needing attention, one line per recorded build. |
| `wontfix FB-007 --reason s [--confirm]` / `reopen FB-007 [--note s]` | Human decisions. |
| `demo [--keep] [--dir d] [--port n]` | The scripted demo. |

**Check types**

| Type | Passes when |
| --- | --- |
| `--cmd "npm test -- -t star"` | the command exits 0 (default timeout 120 s, run in the ledger's directory) |
| `--grep "src/**/*.html" --contains "text"` / `--not-contains "text"` | the **literal text** is found in at least one matched file (`--all`: every file) / is absent from every matched file, so `"Price: $0.00"` and `"Save (draft)"` work as written. Add `--regex` to treat them as regular expressions (`--contains '\bml\b' --regex`). `-i` ignores case. A glob that matches no files **fails** (typo safety) unless `--allow-no-files` with `--not-contains`. |
| `--http URL --expect-status 200 --body-contains "ok"` | GET returns that status (default 200, `2xx` allowed) and the body contains (`--body-contains`, repeatable) or lacks (`--body-not-contains`) the text. Timeout 10 s. |
| `--screensweep /settings:dark --no-issue overflow` or `--text-visible "Save"` | the screensweep `report.json` has no such issue for that route (and state) / shows the text. `--text-visible` needs the text on **every** matching swept state that records page text (screensweep writes `visibleText` for each screen); `--any-state` accepts one state. It is **skipped**, never a silent pass, when the report is missing, lists no screens, does not cover that route or state, or records no page text for it. It is also skipped when screensweep lists a **note** of that kind there (things like a flicker, which it reports but doesn't judge), so `verify --ci` waits until someone has looked. `content` is reported once per route, on one state, so for it the requested state is ignored and the result says so. `--text-visible` also needs the text to be readable: when the report lists a `contrast` issue for that route and state whose `text` or `message` quotes the text, the check fails; when the report has no contrast data at all, the pass says "contrast not checked" (pair it with `--no-issue contrast`). A check id that is neither one of screensweep's (listed in the error) nor one the report itself contains (a typo such as `overflw`) is an error at `fixledger check` and a failure in `verify`, listing the valid ids, unless `--allow-unknown-id` is given. A pass says how old the report is, and `verify` warns when the report was written before the item's last claim. |

**Statuses**

| Status | Meaning |
| --- | --- |
| `open` | asked, nothing claimed |
| `claimed` | the agent says it is done; its check has not passed yet |
| `verified` | its check passed on a build |
| `regressed` | was verified, its check now fails; `regressed (reported)` when the user raised it again before `verify` ran (the check is run at the next `verify`: a failure confirms a new regression, a pass keeps the item open as `*`; it stays `regressed (reported)` until that run) |
| `failing` | open or claimed, and its check fails |
| `unchecked` | claimed but has no check: highlighted everywhere, never counted as done |
| `wontfix` | your decision, with a reason; its check is not run |

`(reported)` is the same marker spelled out for an item the user reported broken, so it can follow `open` and `unchecked` as well as `regressed`. Two markers can follow a status in `list`: `*` (the item was raised again by a human while its check passed, or while it was only claimed, so the check may be testing the wrong thing) and `?` (the item may be an earlier item raised again and needs `link` or `new`).

**Exit codes.** `0` ok. `1` findings: `verify --ci` found something regressed, failing, claimed without a check, open without a check (`--allow-unchecked` waives it), re-raised after verification, waiting for triage, or skipped (`--allow-skips` waives skipped); `check --try` did not pass. `2` usage or user error (bad flag, unknown item, locked ledger, missing ledger). `70` internal error. `129`, `130`, `143` fixledger was stopped by SIGHUP, SIGINT (Ctrl-C) or SIGTERM: it kills the check it was running, releases the lock and exits with that code.

## Configuration

Optional `.fixledger/config.json`:

```json
{ "matchThreshold": 0.75, "timeoutSeconds": 120 }
```

`matchThreshold` and `--threshold` are kept so old scripts keep working; automatic merging is now exact identity only, so neither changes anything.

Environment: `FIXLEDGER_BUILD` (default build label; otherwise today's date), `NO_COLOR`, `FORCE_COLOR`, `FIXLEDGER_DEBUG=1` (stack traces), `FIXLEDGER_DEMO_PORT`, `FIXLEDGER_NOW` (pins timestamps, used by tests).

Commit `.fixledger/ledger.json` and `LEDGER.md`; the lock file is git-ignored by `.fixledger/.gitignore`.

## How it works

- **Ledger.** `.fixledger/ledger.json` (version 1) holds items and a per-build history. Keys are in a fixed order and items are sorted by id so git diffs stay small. `LEDGER.md` is regenerated from it on every write. Writes go to a temp file and are renamed into place. Writers take `.fixledger/ledger.lock` and wait up to 5 seconds for a live holder before refusing. A lock whose process has died is taken over under a second lock file, so two processes cannot both take it; a 200-trial test with three concurrent writers over a stale lock checks that no write is lost. The ledger also keeps a list of imported lists (`imports`) and of removed items (`removed`), both omitted when empty.
- **Verify.** Every check of every non-wontfix item runs on every `verify`, including items verified long ago. Pass gives `verified`; fail gives `failing`, or `regressed` if it was verified before; no check keeps a claimed item `unchecked`. Runs with `--only` are not recorded as builds.
- **Re-raise matching, two tiers.** Each new item is ranked against every existing item (and the earlier wordings recorded as aliases). Texts are lower-cased and de-accented, stop words are dropped, spellings normalised (color/colour, phone/mobile), a few synonyms and phrases folded ("doesn't work" = broken), plurals and -ing/-ed lightly stemmed, and typos tolerated (edit distance). Rare words weigh more than common ones, and openers such as "add" or "fix" never weigh much. The score is half Dice and half containment of the word sets. Then two decisions:
  - **Automatic re-raise** only when the new line is the same sentence as an existing item or alias: the same characters after trimming the whitespace around the line and a leading list marker (`-`, `*`, `+`, `•`, `1.`, `1)`, and a `[ ]` or `[x]` box). Only spacing is folded: a run of spaces, tabs or other space characters (a no-break space included) counts as one space, and zero-width characters are removed, before the comparison. Nothing else is folded: case, accents, apostrophes, punctuation, every symbol, emoji, digit, sign and currency mark is part of the sentence, so "+" and "-", a thumbs-up and a thumbs-down, "10%" and "£10", "£ instead of $" and "$ instead of £", "the ? icon" and "the ! icon", "To Buy" and "To buy" are different requests. A pair that differs only in symbols is labelled `different symbols or emoji`, a difference of case inside quoted text `different case or spelling in quoted text`, and a difference of nothing but case or punctuation `differs only in case or punctuation`. Section context counts too: the line must sit under the same set of `## ` headings (generic ones such as "Still broken" or "New" left out). The same line under a different heading, or under none when the item had one, is not merged automatically, inside one list (two items, the second flagged "same text, different section: same request?") or across builds (a triage candidate). If two items carry the same wording and the same headings (after a `split`), the line is a candidate for both and is not merged. Nothing else is merged on its own, whatever the score: a candidate that differs by one word ("Safari" for "Firefox", "miles" for "kilometres", "show" for "hide") goes to triage. Candidates are ranked by the score above and carry labels for what looks different: different numbers or versions, different quoted phrases, opposite words (bigger/smaller, show/hide, add/remove, login/logout, on/off, light/dark, left/right ...), a negation on one side only, different platforms (phone vs desktop), different word order ("French users" vs "English users") and scope words ("only", "also", "instead"). A **reversal term** on one side only (stop, remove, skip, kill, disable, hide, without, fewer, less, prevent, exclude, forget, "get rid of", "no longer", "turn off", "instead of", non-x ...) is labelled `possible opposite`, and a text whose words are all contained in the other but which adds a real word of its own ("list" vs "list item") is labelled `possible narrower or broader request`. A complaint that a fix went too far, on the **newer** line only ("too big now", "bigger than it needs to be", "louder than I wanted", "is now huge", "back to", "revert") after a request for more of the same, is labelled `possible over-correction/opposite`; the older line saying "too big" and the newer asking for "bigger" does not get that label. Labels are hints for the person or agent deciding, not rules.
  - **Different spelling** ("dairy" and "diary", "trail" and "trial"): words matched only by edit distance may be different words, so a typo can make a candidate but never an automatic merge.
  - **Triage** for every other candidate with a score of at least 0.3, or when the new item shares a distinctive keyword (not a common or stop word, not a number or platform) with an existing item, whatever the score: those get candidates scored just above the floor and labelled `shares only: word`. The item is added as new, flagged `?`, and keeps its top 3 candidates with scores. A negation ("doesn't work") is shown as a label but does not lower the score. `fixledger triage` shows them; `link` merges, `new` confirms. The `?` flag fails `verify --ci` and is repeated in `LEDGER.md`, the report, and the generated agent instructions, which tell agents to triage before they start work. A repeat that shares no distinctive word with its original (a pure paraphrase) can still be added with no candidates and no `?`; the measured rate is below. A false automatic merge is the other risk, which is why only identical sentences merge.
- **Importing.** A paste that is byte-identical to a list imported earlier the same day is skipped, and `add` says so ("byte-identical ... already imported today"); `--reimport` records each of its items as raised again. Any other paste is processed normally: the same list on a later day, with a changed tick, with a "## Still broken" heading added above it, or with one line changed. The ledger keeps a hash of the raw paste and its date for this. Stdin pastes get unique default labels. An identical line repeated inside one list is merged into one item and counts as another raise, so a second tester's "+1" written as the same line shows in `raised`; the rule for a near repeat inside the same list is generated from the code, below.

<!-- generated:inpaste -->
A near repeat inside the same list is offered as a triage candidate, with the note "earlier in this list", only when the two lines share a word of four or more letters (after spellings, plurals and the synonyms of the built-in table are folded, so "fails" and "broken" are one word) that at most those two different lines of the paste use (words are counted over this paste only, never over the ledger, and an identical line counts once), and either their score is at least 0.43 or the later line points back ("+1", "same", "me too", "ditto", "agree", "likewise", with or without an @name first). These common words never count as shared: cant, cannot, doesnt, dont, wont, isnt, arent, didnt, couldnt, wouldnt, shouldnt, number, numbers, field, fields, date, dates, page, pages, button, buttons, screen, screens, app, apps, even, also, time, list, lists, name, names, items, item, text, show, shows, shown, when, with, that, this, from, should, would, could, again, still, make, need, needs, please, want, like, only, just, about, after, before, into, onto, over, under, then, than, more, most, some, does, doing, have, having, been, being, there, their, they, them, what, which, while, where, whenever, always, never, every, each, other, same, both, much, many, very, really, thing, things, user, users, menu, view, option, options, setting, settings, change, changes, changed. Two lines that name different quoted text are never paired. Three or more lines that follow one template ("Make the logo bigger on the X page") do not flag each other, because their template words are used by more than two lines; with only two such lines the template words are rare and the pair is offered.
<!-- /generated:inpaste -->

- **Pasted text and shells.** The generated agent instructions tell an agent never to pass your pasted list through a shell command (quotes, `$` and backticks in feedback would be interpreted). It writes the converted list to a new file with its file-writing tool (`.fixledger/inbox/<date>-<n>.txt`, a different name for each paste; `init` git-ignores the inbox) and runs `fixledger add <file>`; if it has no file tool, it uses a quoted heredoc, `cat <<'FIXLEDGER_EOF' | fixledger add -`, which the shell does not expand. Both forms are tested with lists containing quotes, `$(...)` and backticks. This depends on the agent following the instructions. The instructions also tell it to run `verify` before `add`, so a regression is recorded before a new list changes anything.
- **Re-raise effects.** The count goes up, the new wording is kept as an alias and the history records it. What happens to the status depends on what was recorded: an item the user reports broken after it was **verified** becomes `regressed (reported)` at once (the user's word is the evidence); the next `verify` runs its check, counts it in "newly regressed" and in the build history if the check fails too, and, if the check passes, says "check passes, but you reported it broken" and leaves the item `open` and marked `*`, whether or not it was claimed first: a passing check, the same one or a new one, is not evidence against the user's report. A claim you disagree with (claimed with a check, or claimed with none) goes back to `open`, marked `*` when it had a check. **Only a person can clear the marker**, with `check FB-xxx --confirm`, after reading the check. Until then the marker stays whatever the check does (a failing check confirms the report), `verify` says "a person must confirm", and `verify --ci` keeps failing with "re-raised after verification". Nothing an agent does to the check (re-saving it, adding it again, spelling it differently, adding a second check) clears it; `check --add` still refuses a check the item already has, only because that changes nothing. No other command clears it either: `link` moves the marker to the target, `split` leaves it on both items, and `supersede`, `withdraw`, `wontfix` and `remove` refuse a marked item unless a person passes `--confirm` (a `triage --decide` line has no `--confirm`, so it always refuses a marked item; a person runs the command itself); `link` into a target that is not open, verified or regressed needs it too; agents never pass it. `verify --ci` fails while any item carries the marker, whatever its status, and `list` and `LEDGER.md` show the `*` on every status. `show` and `LEDGER.md` say that only `check FB-xxx --confirm` clears the mark, and that replacing the check does not. After the person confirms, the item is claimed and verified as usual. Items already failing or regressed stay as they are. A reversal or a withdrawal is recorded with `supersede` or `withdraw`, which close the old item as `wontfix` with the user's own words as the reason.
- **Safety.** `cmd` checks are shell commands stored in the ledger, so **the ledger is code**: read `.fixledger/ledger.json` (or run `fixledger verify --dry-run`) before verifying a repository you did not write. `-v` prints each command before it runs. `verify` refuses a ledger found above the current git repository (or above the current directory if there is no repo) unless you pass `--allow-outside`; commands that change the ledger refuse one above the current git repository the same way. Nothing is sent anywhere: the only network access is the `http` check you configure.

## Matching quality

<!-- generated:tables -->
Measured by the current code on plain lists, one request per line (the labelled lists of earlier review rounds with the chat, e-mail and form text taken out, the tester's wording kept). Triage decisions are made by a script that links when the right item is a candidate and otherwise marks the item new, as a careful agent would:

|  | Requests | Requests lost | Repeats | Right item merged or among the top 3 (recall@3) | Silent duplicates (no candidate) | False automatic merges | Sent to triage | Sent to triage after the first build |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Round 4 lists | 298 | 0 of 298 | 113 | 112 of 113 (99.1%): 0 merged, 112 listed | 1 of 113 | 0 | 190 of 298 (63.8%) | 189 of 196 |
| Round 5 lists | 303 | 0 of 303 | 105 | 104 of 105 (99.0%): 3 merged, 101 listed | 1 of 105 | 0 | 191 of 303 (63.0%) | 189 of 200 |
| Round 6 lists | 154 | 0 of 154 | 63 | 60 of 63 (95.2%): 6 merged, 54 listed | 0 of 63 | 0 | 89 of 154 (57.8%) | 88 of 98 |
| Round 7 lists | 93 | 0 of 93 | 28 | 26 of 28 (92.9%): 1 merged, 25 listed | 1 of 28 | 0 | 53 of 93 (57.0%) | 48 of 54 |
| Round 8 lists | 71 | 0 of 71 | 26 | 25 of 26 (96.2%): 6 merged, 19 listed | 0 of 26 | 1 | 36 of 71 (50.7%) | 35 of 48 |
| Round 9 lists | 72 | 0 of 72 | 20 | 20 of 20 (100.0%): 5 merged, 15 listed | 0 of 20 | 0 | 39 of 72 (54.2%) | 39 of 46 |
| Round 10 lists | 67 | 0 of 67 | 29 | 29 of 29 (100.0%): 4 merged, 25 listed | 0 of 29 | 0 | 36 of 67 (53.7%) | 35 of 47 |
| Round 11 lists | 69 | 0 of 69 | 30 | 29 of 30 (96.7%): 3 merged, 26 listed | 0 of 30 | 0 | 39 of 69 (56.5%) | 39 of 44 |
| Round 12 lists | 71 | 0 of 71 | 30 | 30 of 30 (100.0%): 2 merged, 28 listed | 0 of 30 | 0 | 40 of 71 (56.3%) | 40 of 50 |
| Round 13 lists | 73 | 0 of 73 | 26 | 25 of 26 (96.2%): 4 merged, 21 listed | 1 of 26 | 0 | 38 of 73 (52.1%) | 38 of 51 |
| **All round lists** | 1271 | 0 of 1271 | 470 | 460 of 470 (97.9%): 34 merged, 426 listed | 4 of 470 | 1 | 751 of 1271 (59.1%) | 740 of 834 |
| Blind set 1 | 35 | 0 of 35 | 8 | 8 of 8 (100.0%): 1 merged, 7 listed | 0 of 8 | 0 | 18 of 35 (51.4%) | 16 of 20 |
| Blind set 2 | 29 | 0 of 29 | 7 | 7 of 7 (100.0%): 0 merged, 7 listed | 0 of 7 | 0 | 18 of 29 (62.1%) | 16 of 18 |
| Blind set 3 | 42 | 0 of 42 | 11 | 11 of 11 (100.0%): 2 merged, 9 listed | 0 of 11 | 0 | 23 of 42 (54.8%) | 23 of 27 |
| Blind set 4 | 40 | 0 of 40 | 14 | 14 of 14 (100.0%): 0 merged, 14 listed | 0 of 14 | 0 | 23 of 40 (57.5%) | 23 of 25 |
| Blind set 5 | 27 | 0 of 27 | 12 | 12 of 12 (100.0%): 1 merged, 11 listed | 0 of 12 | 0 | 16 of 27 (59.3%) | 15 of 18 |
| Blind set 6 | 59 | 0 of 59 | 19 | 19 of 19 (100.0%): 9 merged, 10 listed | 0 of 19 | 0 | 19 of 59 (32.2%) | 19 of 35 |
| Blind set 7 | 38 | 0 of 38 | 14 | 14 of 14 (100.0%): 12 merged, 2 listed | 0 of 14 | 0 | 4 of 38 (10.5%) | 4 of 26 |
| Edge set 10 | 50 | 0 of 50 | 10 | 9 of 10 (90.0%): 0 merged, 9 listed | 0 of 10 | 0 | 22 of 50 (44.0%) | 22 of 28 |
| Edge set 11 | 31 | 0 of 31 | 13 | 12 of 13 (92.3%): 10 merged, 2 listed | 1 of 13 | 0 | 5 of 31 (16.1%) | 5 of 18 |
| Edge set 12 | 31 | 0 of 31 | 16 | 14 of 16 (87.5%): 13 merged, 1 listed | 2 of 16 | 0 | 2 of 31 (6.5%) | 2 of 20 |
| Edge set 13 | 26 | 0 of 26 | 12 | 11 of 12 (91.7%): 6 merged, 5 listed | 1 of 12 | 0 | 6 of 26 (23.1%) | 6 of 17 |
<!-- /generated:tables -->

<!-- generated:notes -->
Across the 10 round lists (1271 requests), 0 were lost, 1 merged into the wrong item, the right item was merged or among the top 3 candidates for 460 of 470 repeats (97.9%), and 740 of 834 items (88.7%) added after the first build of an app went to triage.
<!-- /generated:notes -->

Read the table with these cautions: the lists are invented, the sets were used to tune the matching (the blind sets were tuned on after their first measurement), the one false merge is two different requests worded identically ("it crashes when I tap it" in two places), and a repeat is "silent" when it shares no distinctive word with its original. About half of all items went to triage, so budget for it.

## Limits

- **"Verified" means "its check passed", not "it works".** A grep proves text exists, not behaviour. Checks written by an agent can be wrong or too weak. `check --try` lets the author see a check fail before the fix; a check that passes before any change proves nothing. Items re-raised after passing are flagged for exactly this reason.
- **The ledger is a file in the repository.** `git checkout -- .fixledger` (or deleting the directory, or restoring an older copy) puts back an earlier ledger and so removes the re-report marker. That is outside fixledger: it cannot see it. Review changes to `.fixledger/` in version control, and treat a ledger that went backwards as a finding.
- **Re-raise matching is word-based, and only identical sentences merge.** "Identical" means the same characters after trimming the line and a leading list marker, under the same section headings: nothing is folded, so a repeat that differs by a full stop is a triage candidate. A wrong merge can still happen when two requests are worded identically and mean different things ("Make it bigger" in two places with no heading). `fixledger split` undoes one and marks the two items as different requests. Matching ranks by shared words, so a paraphrase with different key words may not appear among the candidates at all (see Matching quality), and a human still has to decide every `?` item. Only English stop words, synonyms and opposite-word pairs are built in. Use `add --dry-run` to see what would happen, `link`/`new` to decide, and `remove` to undo a wrong item.
- **Input.** `add` reads UTF-8 and UTF-16 (a BOM, or alternating NUL bytes in either byte order), refuses UTF-32 (a BOM of four bytes) with a message to save it as UTF-8, refuses a binary file (other NUL bytes or mostly invalid UTF-8) with exit 2, warns when some characters could not be read as UTF-8 (a Windows-1252 file), and refuses input over 5 MiB or over 20 000 non-blank lines in one paste. A paste of 20 000 items takes minutes (matching is not linear in the ledger size); the design target is 15 to 40 items per paste.
- **The conversion is the agent's, and fixledger cannot check it.** The plain list is only as good as the agent's reading of the feedback. A request it leaves out never reaches the ledger, and `add` has no way to know; one it merges with another is one item; a line it keeps that is not a request is an item until someone removes it. The tool lists every line it read and keeps the original line of every table row, but the original chat, e-mail or form stays outside the ledger. Whether a given agent follows the conversion instructions is up to that agent and has not been verified.
- **A plain list is read line by line.** A request that wraps over two lines is two items; a line that is not a request is an item; `add` does not judge what a line says. The measured numbers are on lists that were converted by hand from the earlier review fixtures (the tester's wording kept), not on lists converted by an agent.
- **Table mode needs the column named.** `add` never guesses which column holds requests, so a form with a different column name each time needs the header each time. A free-text column is items even when it is the same word in every row; that costs decisions, not requests. A status cell that is more than a closed word, or has a question mark, is kept as an item and flagged. A malformed CSV is only warned about, never rejected, so check the item list after `add`.
- **Triage is most of the work.** Only the same sentence merges, so nearly every repeat in different words is a decision, and so is any item that shares a distinctive word with an earlier one. The table under Matching quality shows how many items went to triage on each set; a decisions file (`triage --decide`) makes it one pass, and `verify --ci` fails until it is done.
- **Email addresses are masked, other personal data is not.** Every address in a list, a table, a `##` heading (and so in the tag made from it), a flag (`--source`, `--tag`, `--note`, `--reason`, `--quote`, `--build`) or the output is stored and printed as `a***@example.com` (the shape is any `local@domain`: plus tags, quoted local parts, letters of any script, sub-domains, a last label of letters or punycode, an IP literal in brackets, the full-width at sign; JSON output is masked before it is written, never after). The flags of `check` define code (a command, a pattern, a URL) and are stored as written, so do not put an address in one. Names, phone numbers and other text are not masked.
- **Tested on Linux only** (Node 22 and 24 in CI). The timeout kills the whole process group, which relies on POSIX behaviour; Windows and macOS are not verified. `cmd` checks use the platform shell.
- **Not a sandbox.** `cmd` checks run with your permissions. A catastrophic regex in a `--regex` grep check can hang `verify`; only `cmd` and `http` checks have timeouts. If fixledger is killed with SIGKILL (which cannot be caught) a running `cmd` check may keep running; SIGHUP, SIGINT and SIGTERM stop it.
- **Output is stored in the ledger.** The last error-looking line of a failing `cmd` check is saved in `ledger.json` and `LEDGER.md`, which you are asked to commit (`check --try` and `verify -v` print the lines around failure markers such as `not ok`, `AssertionError`, `expected:` and `Error:`, then the last lines, up to 2500 characters, on the terminal only). Values after `token=`, `secret:`, `password=`, `api_key=`, `AWS_SECRET_ACCESS_KEY=`, `Bearer ...`, and the password in `scheme://user:pass@host` URLs are replaced with `[redacted]`, but that is a pattern match, not a guarantee: do not make a check print secrets.
- **`http` checks** are plain GET: no headers, auth or cookies; redirects are followed; at most 2 MB of body is read; `HTTP_PROXY` is not used.
- **screensweep integration** reads a small subset of `report.json` (below). `--text-visible` can only judge contrast when the report has `contrast` issues; without them it says so and the text may still be too faint to read. It is tested against two real reports produced by running `screensweep demo` and `screensweep demo --fixed` from the screensweep repository at commit 657171d (`test/fixtures/screensweep/`, 49 and 52 screens, each with `visibleText`); other screensweep versions and other apps have not been tried.
- **Agent files.** `init --agent` follows the documented formats: [Claude Code skills](https://code.claude.com/docs/en/skills) (`.claude/skills/<name>/SKILL.md` with optional `name`/`description` frontmatter) and [AGENTS.md](https://agents.md) (plain Markdown at the repo root). Whether a given agent loads them and then follows the rules is up to that agent and has not been verified. Claude Code reads `CLAUDE.md` for project memory; fixledger does not write that file.
- **Locking** is advisory and uses a lock file; network file systems were not tested.
- Dates and default build labels come from the local clock.

### screensweep report.json subset

The fields fixledger reads (`notes` is in newer reports only, and is optional):

```json
{
  "screens": [{ "screen": "Profile", "path": "/profile", "state": "dark/small/default-text", "visibleText": ["Profile", "Member since 2024"] }],
  "issues":  [{ "check": "overflow", "path": "/profile", "state": "dark/small/default-text", "message": "..." }],
  "notes":   [{ "kind": "flicker", "path": "/profile", "state": "dark/small/default-text", "observed": "..." }]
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
