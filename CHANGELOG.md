# Changelog

## 0.1.0

First release.

- `init` (with `--agent`: Claude Code skill and AGENTS.md section, never overwriting without `--force`), `add`, `triage`, `link`, `new`, `remove`, `list`, `show`, `check`, `claim`, `verify`, `report`, `wontfix`, `reopen`, `demo`.
- Feedback list parser: bullets, numbering, checkboxes, plain lines, nested detail, headings as tags (markdown, bold, colon, ALL CAPS, emoji-prefixed, short title before a list), greeting, chatter, sign-off and "works now" filtering.
- Two-tier re-raise detection: a narrow automatic merge (score and contradiction rules), and a `?` triage flag with the top 3 candidates for everything plausible; `verify --ci` fails while items wait for triage. Measured recall@3 and automatic-merge precision are in the README.
- Lists are identified by content hash, so the same list is never imported twice and a reused label does not hide a new list.
- Check types: `cmd`, `grep` (literal text by default, `--regex` for patterns), `http`, `screensweep` (reads a report.json; skips rather than passes when the report does not cover the route or the check id is unknown).
- Re-attaching a check does not clear the `*` re-raise marker; replacing a check needs `--force`; only `check --confirm` (a person) clears it.
- `verify --ci` also fails on open items without a check (`--allow-unchecked`) and on items waiting for triage.
- Statuses: open, claimed, verified, regressed, failing, unchecked, wontfix. `verify` re-runs every check on every build.
- Ledger in `.fixledger/ledger.json` with a generated `LEDGER.md`; atomic writes; lock file with race-free stale-lock takeover and a 5 second wait; SIGHUP, SIGINT and SIGTERM release the lock and kill the running check (exit 129, 130, 143); secrets in stored command output are redacted.
- `verify --ci`, `--json`, `--dry-run`; refuses ledgers outside the current git repo without `--allow-outside` (as do the commands that change the ledger).
- Matching: reversals ("stop", "remove", "without", "fewer", ...) and narrower or broader wordings ("list" vs "list item") never merge automatically and are labelled "possible opposite" or "possible narrower or broader request" in triage; a shared distinctive keyword always yields a labelled candidate ("shares only: ..."); `link` works on any item (`--force` for items with a check or status); `triage --more` lists up to 10 candidates.
- Parser: title lines ("<App> build 2 notes"), sign-offs and "fixed 👍" confirmations are skipped (confirmations are reported); inverted index so very large pastes are fast.
- Agent instructions never pass pasted text through a shell: a file written with the agent's file tool, or a quoted heredoc. No date is baked in.
- screensweep: `--text-visible` needs the text in every matching state (`--any-state` for one); tested against real `screensweep demo` reports; `visibleText` is read.
- `check --try` and `verify -v` print the output tail of a failing command; a re-raised open item is not re-verified without a new claim; redaction also covers `AWS_SECRET_ACCESS_KEY=` and `scheme://user:pass@host`.
