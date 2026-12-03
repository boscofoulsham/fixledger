# Changelog

## 0.1.0

First release.

- `init` (with `--agent`: Claude Code skill and AGENTS.md section, never overwriting without `--force`), `add`, `list`, `show`, `check`, `claim`, `verify`, `report`, `wontfix`, `reopen`, `demo`.
- Feedback list parser: bullets, numbering, checkboxes, plain lines, nested detail, headings as tags, greeting and sign-off filtering.
- Re-raise detection with a documented fuzzy match (threshold 0.75, number/quote/opposite-word vetoes).
- Check types: `cmd`, `grep`, `http`, `screensweep` (reads a report.json if present).
- Statuses: open, claimed, verified, regressed, failing, unchecked, wontfix. `verify` re-runs every check on every build.
- Ledger in `.fixledger/ledger.json` with a generated `LEDGER.md`; atomic writes; lock file with stale-lock handling.
- `verify --ci`, `--json`, `--dry-run`; refuses ledgers outside the current git repo without `--allow-outside`.
