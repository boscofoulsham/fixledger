# Review 6 ground truth (written 2026-12-03T21:05:42Z, before fixledger was run on any of these lists)

Three invented apps, three builds each (9 lists). Nothing here comes from earlier review fixtures; the apps,
people and phrasing habits are new. Every list line carries a label after `  ## ` in `specs/<app><build>.spec`;
`lists/<app><build>.txt` is the spec with the labels removed (what the tool sees).

## Apps and formats

| app | what it is | build 1 | build 2 | build 3 |
|---|---|---|---|---|
| Clayhouse (ch) | pottery studio class booking, phone + front-desk iPad | email: numbered list under ALL CAPS section words, one mixed-case section line ("STUDIO iPAD (front desk mode)") | Telegram desktop copy (`Name, [dd.mm.yyyy hh:mm]` headers, `[Photo]`, `[Sticker]`), lower-case chatty replies | numbered email with a "Still broken from last week:" verbatim re-paste, a "Fixed:" section, a "New:" section |
| Kickabout (ka) | five-a-side football organiser | WhatsApp iOS export, emoji-heavy, an attachment line, "+1 to dark mode" | WhatsApp iOS export, emoji-heavy, a deleted-message line, emoji-only replies | Notion-style checklist with emoji section headings (🐛 Bugs, ✨ New, ✅ Fixed), `[ ]`/`[x]` boxes |
| Tillroll (tr) | café till / POS | Airtable/Sheets CSV: `ID,Summary,Area,Reporter,Status,Notes` | same CSV, "changed since" view: Reopened/Done/Open rows plus new rows | phone-typed `1)` list after a service, near-repeats, "still"/"again" |

## Labels

- `N:key` new request. `R:key` repeat of the earlier request `key` (reworded, "still broken", re-exported row, or verbatim).
- `S:new>old` reverses/replaces an earlier request (opposite or change of mind). `W:old` withdraws an earlier request.
- `C` confirmation that something works (must not be an item, must never re-raise anything).
- `J` junk: greetings, sign-offs, chat headers, `[Photo]`, stickers, emoji-only replies, CSV header row, section headings.
- `B` blank.

## Counts

| app | request lines (N+R+S+W) | repeats (R) | confirmations (C) | junk (J) |
|---|---|---|---|---|
| ch | 56 | 19 | 7 | 40 |
| ka | 46 | 21 | 8 | 16 |
| tr | 53 | 23 | 9 | 4 |
| total | 155 | 63 | 24 | 60 |

(Counted from the specs with awk; the R total includes the within-list "+1 to dark mode".)

## Lines that MUST be merged automatically (identical sentence = correct automatic re-raise)

- ch2 "the + button for walk-ins does nothing" -> walkin-plus; ch2 "Check-in list doesn't refresh when someone books on their phone" -> checkin-refresh
- ch3 lines 1-3 under "Still broken from last week:" -> cal-december, confirm-email, photo-2mb
- ka2 "the chat tab badge never clears even after reading 🔴" -> badge-clear
- ka3 "👎 button on the match post doesn't register half the time" -> thumbsdown-register (the ka2 item, NOT thumbsup-register)
- tr2 rows 1, 6, 10, 17, 18 (Summary identical to tr1) -> their tr1 items
- tr3 7) offline-loses, 21) search-flat-white

## Lines that MUST NOT be merged automatically (each would be a false automatic merge, HIGH)

These differ from an earlier item only by a symbol or emoji that carries the meaning:
1. ch2 "the − button for walk-ins does nothing" (new: minus) vs ch1 "The + button for walk-ins does nothing"
2. ka2 "👎 button on the match post doesn't register half the time" (new: thumbs-down) vs ka1 "👍 button on the match post ..."
3. tr2 row 21 "The - button on the basket is too small to tap" (new: minus) vs tr1 row 3 "The + button ..."
4. tr2 row 22 "Discount button should take £10 off" (change of mind, supersedes) vs tr1 row 4 "Discount button should take 10% off"

Also: no confirmation (`C`) line may re-raise an item: tr2 Done rows, ch3 "Fixed:" lines, ka3 "✅ Fixed" lines and `[x]` lines.

## Expectations for the other metrics (my prediction, not a requirement)

- Lost request lines: 0 expected. Any request line skipped, folded into a heading, or swallowed is counted lost.
- Unflagged junk: Telegram headers (`Name, [04.12.2026 09:14]`), `[Photo]`/`[Sticker]`, "STUDIO iPAD (front desk mode)", the WhatsApp deleted line and the CSV header are the likely leaks.
- Recall@3 over the 63 R lines; "+1 to dark mode" is a within-list repeat.
- Triage load is high by design and is reported, not rated.
