# Changelog

## 0.1.0 - 2026-12-26

First release.

- `fixledger add` turns a plain list or a CSV of requested fixes into tracked items. Exact repeats merge; anything that only looks similar waits for you, or your agent, to decide with `triage`.
- `fixledger check` attaches a check to an item: a command, a text search, an HTTP request or a screensweep report.
- `fixledger verify` reruns every check on every build. A fix that breaks again shows as regressed, and `verify --ci` fails the build for regressions, open items without a check and items waiting for triage.
- `split`, `supersede`, `withdraw`, `wontfix` and `reopen` correct the list without losing its history.
- `fixledger init --agent` writes instructions so a coding agent can keep the ledger for you.
- The ledger is a JSON file in your repo with a readable `LEDGER.md` beside it. Secrets that match known patterns are removed from stored command output.
