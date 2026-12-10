# Changelog

## 0.1.0

First release.

- `init` (with `--agent`: Claude Code skill and AGENTS.md section, never overwriting without `--force`), `add`, `triage`, `link`, `new`, `remove`, `list`, `show`, `check`, `claim`, `verify`, `report`, `wontfix`, `reopen`, `demo`.
- Two-tier re-raise detection: an automatic merge for the same sentence only (since round 7: byte-identical after trimming the line and a leading list marker, under the same headings; earlier rounds used score and contradiction rules, then a folded identity), and a `?` triage flag with the top 3 candidates for everything plausible; `verify --ci` fails while items wait for triage. Measured recall@3 and automatic-merge precision are in the README.
- Lists are identified by content hash: a paste byte-identical to one imported earlier the same day is not imported again (`--reimport` overrides), and a reused label does not hide a new list.
- Check types: `cmd`, `grep` (literal text by default, `--regex` for patterns), `http`, `screensweep` (reads a report.json; skips rather than passes when the report does not cover the route; an unknown check id is evaluated with a warning).
- Re-attaching a check does not clear the `*` re-raise marker; replacing a check needs `--force`; only `check --confirm` (a person) clears it.
- `verify --ci` also fails on open items without a check (`--allow-unchecked`) and on items waiting for triage.
- Statuses: open, claimed, verified, regressed, failing, unchecked, wontfix. `verify` re-runs every check on every build.
- Ledger in `.fixledger/ledger.json` with a generated `LEDGER.md`; atomic writes; lock file with race-free stale-lock takeover and a 5 second wait; SIGHUP, SIGINT and SIGTERM release the lock and kill the running check (exit 129, 130, 143); secrets in stored command output are redacted.
- `verify --ci`, `--json`, `--dry-run`; refuses ledgers outside the current git repo without `--allow-outside` (as do the commands that change the ledger).
- Matching: reversals ("stop", "remove", "without", "fewer", ...) and narrower or broader wordings ("list" vs "list item") never merge automatically and are labelled "possible opposite" or "possible narrower or broader request" in triage; a shared distinctive keyword always yields a labelled candidate ("shares only: ..."); `link` works on any item (`--force` for items with a check or status); `triage --more` lists up to 10 candidates.
- Agent instructions never pass pasted text through a shell: a file written with the agent's file tool, or a quoted heredoc. No date is baked in.
- screensweep: `--text-visible` needs the text in every matching state (`--any-state` for one); tested against real `screensweep demo` reports; `visibleText` is read.
- `check --try` and `verify -v` print the output tail of a failing command; a re-raised open item is not re-verified without a new claim; redaction also covers `AWS_SECRET_ACCESS_KEY=` and `scheme://user:pass@host`.
- `triage --format compact` and `triage --decide <file>` (`link`, `new`, `remove`, `supersedes`, `withdraws`, all or nothing); `new` takes several ids; `add` prints "likely a repeat" for a strong candidate that still needs a decision.
- A verified item the user reports broken is `regressed (reported)` at once; `verify` confirms it (newly regressed, build history) or says "check passes but you reported it broken". No more "check may be too weak" for a failing check.
- `supersede FB-new FB-old` and `withdraw FB-old --quote "..."` close an item the user cancelled, with their words as the reason; triage labels possible reversals and withdrawals.
- Matching: un-/de-/in- opposites and required/optional, keep/clear, ascending/descending, wider/narrower, faster/slower are labelled; words matched only by edit distance (dairy/diary) never merge automatically; the redundant scope-word rule is removed.
- screensweep states match by whole segment (`large-text` is not `large/default-text`); failing `--no-issue` checks name the states.
- Several checks per item (`check --add`, all must pass); `--try` and `verify -v` show the lines around the failure; the agent instructions use a new inbox file per paste (git-ignored) and verify before add; no Node warning when `NO_COLOR` and `FORCE_COLOR` are both set.
- Matching: direction and degree ("too big now" vs "bigger", too small/smaller, faster/slower, more/less/fewer, "back to", "X should scroll" vs "X scrolls") never merge automatically and are labelled `possible over-correction/opposite` or `possible opposite`.
- screensweep: check ids are no longer hard-coded as the only valid ones (`content` added; an unknown id passes with a warning, never a permanent skip); route-level checks ignore the state filter and say so; `check` warns on stderr.
- `add` prints every skipped and flagged line, also without `--dry-run`.
- screensweep: `--text-visible` fails when the report lists a contrast issue quoting the text; an unknown `--no-issue` id is an error listing the valid ids (`--allow-unknown-id` to accept); results say how old the report is, and `verify` warns when it is older than the last claim.
- `triage` shows candidate labels together with "shares only" for floor candidates.
- New `fixledger split FB-007 "wording"` undoes a wrong merge (restores the raise count, makes the wording its own item, and remembers it so it is not merged again); `link` onto a verified item warns and prints the split command. Round 7 rewrote it, see below.
- `add` decodes UTF-16 and refuses binary input; `verify --only` counts only the selected checks and says the run is not recorded; the unknown screensweep id warning leads the PASS line.
- Tests use port 0 and private temporary directories, so suites can run side by side.
- `split` takes `--event N` (the number `show` prints next to a repeat; `link` prints the command with it, so pasted text is never inside a printed command), restores the item's exact earlier state (a verified item stays verified, also when `verify` ran in between), gives the split-off item only the tags it was raised under, and marks the pair as different requests. `split --help` no longer lists `--dry-run`.
- `add` warns when characters could not be read as UTF-8 and reads UTF-16BE without a BOM. README tables that did not render on GitHub are fixed, and every claim in the README, SKILL.md and the code comments about what is merged was re-read against the code.
- Every command that changes an item records the item's state from before the change in its history event (`before`); `split --event N` restores exactly what the event added (a link brings back the linked item, its raise count and aliases), and clears the `*` marker when no repeat is left.
- README figures are generated by `npm run readme` from the current code and checked by `test/readme.test.js`; the limit is 5 MiB.
- Input narrowed to two forms. `add` reads a plain list (one request per line; list markers and checkboxes taken off; `## Section` headings set the place) or a table (`.csv`/`.tsv` or `--csv`, with the request column named by `--column`, optional `--status-column` for closed rows). Chats, e-mails, quotes, headers, confirmation headings, owner detection, CSV guessing and the CSV hint were removed; lines that look like a pasted chat are still added, with one warning.
- The instructions written by `init --agent` now begin with a conversion guide: the coding agent turns chats, e-mails, TestFlight copies and forms into the plain list (with examples) before `add`.
- New `fixledger confirm FB-007 [--note]`: a tester said it works. It writes the note into the item's history and changes no status.
- Email addresses are masked in every stored field and every printed line, including `--source`, `--tag`, `--note`, `--reason`, `--quote` and `--build`; the flags of `check` define code and are stored as written.
- `--owner` and the `owner` config key were removed. README figures are measured on plain lists (`test/fixtures/plain`), without the junk and flag rates that no longer apply.
