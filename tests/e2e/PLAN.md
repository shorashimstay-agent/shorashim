# Booking regression suite — test plan

This suite checks the whole booking flow end to end. A guest books on the website. The owner is
emailed and approves or declines, either from the email link or from the admin sheet. Events move
between the calendars, the guest is invited to the stay, and the site and both spreadsheets
follow. The goal is to run it after every change, so it has to be repeatable, isolated from real
bookings, and clean up after itself.

## 1. Environments

Tests never write to production. There is one backend codebase and two deployments of it:

| | Production | Staging (what the suite writes to) |
|---|---|---|
| Google account | shorashimstay@gmail.com | shorashimzichron@gmail.com, so test runs never use production's daily Gmail quota (and staging sends none, see below) |
| Apps Script project | "Shorashim Booking" | "Shorashim Booking (staging)" — same code, different `Config.js` |
| Config file | `SHORASHIM_PROD_CONFIG` in `.env` | `SHORASHIM_STAGING_CONFIG` in `.env` |
| Calendars | שורשים – הזמנות / בקשות / ערוצים | בדיקות – הזמנות / בקשות / ערוצים, in the staging account |
| Sheets | ניהול הזמנות, זמינות לאתר, מחירים | the same three, named "בדיקות – …", in the staging account |
| Owner notifications | the owner's address | recorded in the staging mailbox, addressed to the staging account's `+test` alias; nothing is sent |
| Test hooks | off | on (`testHooks: true`) |
| Website under test | https://shorashimstay.com | the current working tree, built with the staging endpoints and served on `localhost` (an allowed reCAPTCHA domain) |
| Browser | — | Chrome 147 (`E2E_CHROME` in `.env`): Playwright's bundled Chromium 153 renders no frames under WSL here, so IntersectionObserver never fires and reCAPTCHA never loads |

Production only gets a **read-only smoke run** (§5).

### Why a test hook is needed for the sheet path
The admin sheet approves a request through an installable `onEdit` trigger. Google does **not**
fire `onEdit` for edits made through the Sheets API or by scripts, and only fires it for a human
typing in the Sheets UI. So the suite makes the real edit as the owner (it sets פעולה and ticks
ביצוע through the Sheets API). Then it calls a **staging-only, HMAC-signed** web-app action,
`testFireSheetEdit`, which hands that exact cell to the real `onSheetEdit(e)` handler. The approval
logic, the sheet reads and the writes are all the production code. The only part replaced is
Google's trigger dispatch. The suite checks separately, through signed `diag`, that the real
`onSheetEdit` trigger is installed.

### Why staging sends no email and no invitation
The suite tests our logic, not Google's delivery. Every email the script sends goes through one
function, `sendMail_` (`apps-script/src/Mail.js`): the owner's notification, the booking summary,
the hold reminder, the price-sheet alert and the bot alerts. Every Calendar write that can notify
goes through `calendarCall_` with its `sendUpdates`. Production always sends, and passes
`sendUpdates` as asked. Staging (`testHooks: true`):
- checks each email as MailApp would (addresses, subject, sizes; it throws the same errors) and
  records it (to, subject, text, html, sender, reply-to, time) in a mailbox in the script cache (the
  newest 100, kept six hours), answering as if it had sent it, so the answers, event log, history,
  markers and console behave as after a real send (the console says "sent"; nothing arrives);
- records the `sendUpdates` each Calendar write asked for, with the attendees it wrote, and tells
  Calendar `none`, so no invitation or cancellation is sent.

The suite reads both through staging-only test hooks signed over their own action (`testMailbox`,
`testCalendarWrites`; `mailbox` and `calendarWrites` in `tests/e2e/lib/backend.ts`) and checks who
is sent what and who Calendar is asked to tell. A full run sends no email and reads no inbox. That
MailApp is authorised for the script is checked through signed `diag` (`mailQuota` is a number ≥ 0
only when it is), on staging in R3 and on production in the smoke run, which also checks that
production's `testHooks` is off. `deploy.py` refuses to deploy production with `testHooks` set.

## 2. Actors and accounts

| Role | Account | How the suite acts as it |
|---|---|---|
| Owner | the staging account (shorashimzichron@gmail.com), which the staging backend runs as | OAuth token `SHORASHIM_STAGING_TOKEN`: edits the admin sheet, checks the calendars |
| Guest A | the main Shorashim account (shorashimstay@gmail.com) | the address the suite's bookings carry; its token (`E2E_GUEST_A_TOKEN`) is used only to check the account and to remove test events from its calendar (Google may still add a test event to a gmail.com attendee's own calendar even when it is told to send no invitation) |
| Guest B | the main account's `+guestb` alias | a second address for the bookings; the same token, used the same way |
| Website visitor | headless Chromium (Playwright) | fills in and submits the real booking form |

The account addresses and token paths live in the project's git-ignored `.env` (keys `E2E_GUEST_A_*`,
`E2E_GUEST_B_*` and `SHORASHIM_*`; see `.env.example`), never in this public repo.

## 3. Test data

- **Dates**: one table, `tests/e2e/lib/windows.js`, gives each spec file a window of nights counted
  from the run date (eventlog 60–101 days ahead, console 110–244, booking 245–365), at least a night
  apart from the others for any base; the base inside each window is a hash of the run id, so every
  worker of a run (and a restarted one) agrees, and every scenario has its own nights inside it. The
  windows are checked when the specs load and by `npm test` (`tests/lint/e2e-specs.test.mjs`).
- **Run tag**: every guest name carries `E2E-<runId>`, so everything a run creates can be found and
  removed, including leftovers from a crashed run. Fixture numbers are a hash of the test, the guest
  and the run id, never a counter.
- **Clean-up**: once per run, not per file. The `setup` project (`global.setup.ts`) sweeps every
  `E2E-` leftover of earlier runs and resets the staging switches (price pin, event log, console
  lockout); the `teardown` project (`global.teardown.ts`) removes this run's data by its tag and by the
  refs and event ids it recorded (`.e2e-keys/`), and never fails the run: what it cannot remove is
  logged as LEFT OVER for the next setup.
- **Phones**: a fresh random `05x` number per scenario. The backend allows 5 requests per phone per
  6h and 30 per hour overall, so no more than about 3 full runs an hour.
- **reCAPTCHA**: real tokens from the page (headless Chromium scores 0.9). Direct API cases take a
  token from the page with `grecaptcha.execute`.

## 4. Scenarios (staging)

`[UI]` means driven through the browser; `[API]` means a direct call to the web app.

**P — Preflight**
- P1: all three tokens refresh and belong to the expected accounts.
- P2: staging answers `ping`; signed `diag` lists the triggers `onSheetEdit`, `onSnapshotTimer` and
  the calendar triggers.
- P3 (the `setup` project, before every run): clean up anything tagged `E2E-` left by earlier runs:
  the staging calendars, the guests' calendar copies, the ביטולים lines, the history and payment rows
  and the recent-decisions list. No inbox is read.
- P4: `diag` reports MailApp authorised (`mailQuota` ≥ 0) and `testHooks` on (once per run: `diag`
  holds the script lock and rebuilds both mirrors).

**A — Availability**
- A1 `[UI]`: the date picker marks exactly the nights the backend reports as blocked (checked
  against a fixture: a manual block the suite adds to the staging הזמנות calendar).
- A2: the public snapshot CSV matches the web app, and its `generatedAt` is less than 15 minutes old;
  its columns E (busy: the block's nights and 3 hours of cleaning) and F (occupied: the nights alone)
  are there, and the web app's `occupied` holds the block's nights.
- A3: a manual block added to הזמנות shows up in the web app at once, and in the snapshot within
  about 90s (this checks the calendar-change trigger).

**R — Booking request (guest A, couple stay, 2 nights)** `[UI]`
- R1: the form submits and the success screen shows a reference `SH-XXXXX`.
- R2: בקשות has one ⏳ event with those dates, `status=pending`, and `request` JSON matching the form.
- R3: the owner is sent
  "בקשת הזמנה SH-XXXXX…" at the `+test` address (staging mailbox), with every detail line and a link
  to the request in the console (`https://shorashimstay.com/admin/?request=<id>&ref=<ref>`, naming the
  request's event; the console side is O9).
- R4: those nights are now blocked in the web app, in the snapshot and in the site's date picker. The
  snapshot's rebuild, which the request queued as a one-off trigger, is forced through the staging
  `testRefreshMirrors` hook (it runs the same `refreshMirrors_`) instead of waited for; D2, D3, S1–S3,
  O1, O2 and O10 do the same. E5 and A3 keep waiting for the triggers themselves, unaided.
- R5: the admin sheet בקשות has a row "ממתינה – התאריכים שמורים" with a פעולה dropdown and a ביצוע
  checkbox.
- R6: the guest has been sent no email yet.

**E — Owner approves on the signed decision page** (continues R). Owner emails now link to the
console (O9); emails sent before that open this page, so it stays covered.
- E1 `[UI]`: open the signed decision page for the request; it shows the request and an approve button.
- E2: click אישור ההזמנה; the page says it was approved and that the guest was invited.
- E3: the ⏳ event is gone from בקשות; הזמנות has "שורשים · <name>" with guest A as attendee and the
  `source=website` tag.
- E4: the booking was written with guest A as its only attendee and `sendUpdates=all`, and no other write of it asked Calendar to notify anyone.
- E5: the admin sheet shows the row as "אושרה ✓" and הזמנות lists the booking (the suite's check
  that the queued trigger rebuilds the sheet: nothing forces it here).
- E6: the nights stay blocked.
- E7: opening the page again shows "הבקשה כבר טופלה". Repeating approve returns the same result;
  decline after approve returns `not_found`.
- E8: guest A is sent the booking summary (read from the staging mailbox): Hebrew, right to left,
  the number and the hours, no price.

**D — Owner declines from the email** (guest B, new dates) `[UI]`
- D1: request submitted → owner email (recorded, not sent; its console link names the request) → the signed decision page's דחיית הבקשה, then accept the confirm dialog.
- D2: the ⏳ event is deleted, no booking is created, the nights are free again (web app +
  snapshot), and guest B receives nothing.
- D3: the admin sheet shows "נדחתה ✗".

**S — Owner decides from the admin sheet**
- S1: guest A requests new dates `[UI]`; the owner sets פעולה=אישור and ticks ביצוע (Sheets API)
  and the hook fires `onSheetEdit`. Result: booking created, guest A invited, row "אושרה ✓".
- S2: guest B requests new dates; פעולה=דחייה + ביצוע → declined, nights freed.
- S3 (guard): ticking ביצוע with פעולה empty unticks the box and changes nothing.
- The hook is given the request id the suite read in that row (`expectId`, staging only): if a rebuild
  moved another request into the row meanwhile, the handler decides nothing, unticks the box, clears
  פעולה and answers `mismatch`, and the suite reads the sheet again (up to 60 s). It answers the branch
  it took (`decided`, `refused`, `no_action`, `mismatch`, `not_ticked`, `no_id`, `ignored`).

**G — Guards and edge cases** (mostly `[API]`)
- G1: a request overlapping a held or booked night returns `unavailable` with those nights, and the
  UI refuses to select them.
- G2: approving when the nights were blocked meanwhile: a manual block is added over a pending
  request's nights. The decision page warns and disables approve, and API approve returns
  `unavailable`.
- G3: a tampered signature on the decision page shows "הקישור אינו תקין", and API approve returns
  `forbidden`.
- G4: invalid input (past date, missing phone, 4 adults) returns `invalid` with the field errors.
- G5: honeypot: a filled `website` field gets a fake success, and no event is created.
- G6: idempotency: two concurrent POSTs with the same `requestId` create exactly one event.
- G7: hold expiry: a fixture request with `createdAt` 25h ago no longer blocks, availability marks
  it ⌛ expired, and it can still be approved while its nights are free.
- G8: wedding stay (`bride_day` on day D) holds D-1 → D+1, two nights, and the request carries the day participants chosen in the form.
- G18: the combined package (`bride_combined`, ClickUp `z8r3fe82ff`) through the real form: its event is D-1 → D+1, its request carries two nights, 5 day participants and its own price, and its texts give 15:00 the day before and 12:00 the day after; by its footprint a couple on the night before and a prep day the day before clash, a prep day two days before and a couple from the day after (15:00) fit; in the reverse order a stored prep day the day before makes it taken. Its dates are ordinary days (`tests/e2e/lib/brideDates.js`).
- G9: requests are priced from the prices the web app is given, not from code. The suite builds the
  test site with its test price list (`tests/e2e/fixtures/prices.json`, a published list) and pins
  the staging web app to it (signed `testSetPrices`). G9 swaps in a changed list, checks `diag`
  reports its version, that an out-of-range price is refused, and that a request's stored estimate
  follows the changed list (weekend nights, Thursday to Saturday, included). It restores the test
  prices afterwards.
- G10: the web app publishes the staging prices sheet: with the pin cleared, `diag` and the
  published tab (read through gviz by its gid, hidden, as the site reads it) report the same
  version. A hand edit in the sheet (the suite writes it through the Sheets API and fires the
  change handler, `testFirePriceEdit`) is published at once and recorded for the owner's email; an
  invalid edit keeps the last valid list and marks the sheet invalid. Undone afterwards
  (`testResetPrices`).
- G11: `bride_day_wedding_night` on day D is one night from 08:00 (its event D-1 → D+1 keeps the
  night before from guests; `nights` is 1), carries 3
  overnight guests and 5 day participants, is priced at its own test price, and its owner text gives
  the 08:00 arrival, the 12:00 departure and the night before kept free (no 06:00). Couples cannot take D-1 or
  D; a prep day on D-1 still fits. The live check sees the hold at once. Approved, it is a booking
  over the same night (the console lists D-1 and D as held); cancelled from the console it frees them.
- G14: consecutive prep days: a prep day on D and another on D+1 (its hold starts at 16:00 on D, when
  the first ends) are both accepted; a night before + prep day for D+1 (arriving at 15:00 on D) and a
  couple stay on the night of D are refused. Both approve; cancelling the first frees only its own
  time (a couple leaving on D's morning fits again), not the second bride's hold on D's evening. D and
  D+1 are ordinary days in G14's own region (`bookingScenarioDates` in `tests/e2e/lib/brideDates.js`,
  which a lint test sweeps for every run date and base: the regions never throw nor meet).
- G19: a Friday wedding (in its own region after G18's, `bookingScenarioDates`): an older page's `bride_night_day` is
  refused with `errors.stayType === 'friday_package'` (and the live check says `reason:
  'friday_package'`); `bride_friday` holds Thursday 15:00 → Friday 11:00 over the event Thursday →
  Saturday, at the `bride_night_day` test price; a couple arriving Friday at 15:00 is free by
  `?action=check`, a Thursday prep day is not, and only Thursday's night shows as blocked. Approved,
  its summary email lists 15:00 and 11:00 with no price; then cancelled.
- G17: minimum nights and changed prices on the request path: with a pinned list holding a minimum,
  a one-night request below it gets `price_changed` with the minimum from a page that sends
  `pricingV2`, and `invalid` on `checkOut` from one that doesn't; a request whose shown price differs
  gets `price_changed` with the server's price and books nothing.
- G16: the signed operator actions against real Google: `applyPriceChanges` as a dry run (writes
  nothing), a real run (published, seen by `diag` and gviz), a replay with the same requestId (no
  second row) and a remove (back to the original version); `restoreStructure` as a dry run; the
  minimums flag on and off. Operator changes leave no pending hand edit.
- G15: the published price tab survives its accidents. gviz returns a 45,000-character cell whole
  (the size cap); a hand edit of the published tab is repaired; when the hidden tab is deleted, the
  web app recreates it under the same gid (Sheets API `addSheet`), hidden, and gviz serves it again.
- G12: the live check (`?action=check`) answers free for open nights and refuses past or empty ranges.
- G13: with the page's own availability made stale (snapshot unreachable, the web app's list empty),
  "להזמנה" on a held couple range opens the taken dialog from the live check; every nearby stay it
  offers is free in the real calendars, and choosing one opens the details as free.

**O — Owner console** (`console.spec.ts`). The staging build serves `/admin`, pointed at the staging
web app, and the tests log in with the staging console password, as the owner does. Fixture requests
are inserted straight into the בקשות calendar, as in G7, so no reCAPTCHA is needed.
- O1: `overview` returns the fixture request (holding, no conflicts), a manual block and a channel
  booking; the admin sheet shows the same request; the console shows them in בקשות, הזמנות, ערוצים
  and on the calendar.
- O2: approve in the console: the result names the invited email and offers the WhatsApp message;
  the request event is gone, a booking with the guest as attendee exists, and הזמנות in the sheet
  and the console's recent decisions show it.
- O3: decline in the console: no request, no booking, the nights are free.
- O4: declined from the email link while the console still shows it: approving in the console
  reports it as already handled, and after a refresh it appears under recent decisions.
- O5: a request whose nights got booked meanwhile: the console disables approval and names the
  nights; the backend refuses approval too, and declining still works.
- O6: a forged signature gets no data (`unauthorized`), and a signature made for `overview` does
  not authorize `decide`.
- O7: axe (WCAG + best-practice) on every tab at 390px and 1280px; the tabs work from the keyboard.
- O8: the login: without a session only the login shows; a wrong password is refused; five wrong
  passwords lock the login even for the right one (reset by the staging-only `testResetConsoleLock`);
  an altered token is refused; "log out everywhere" logs out the page and every earlier token.
- O9: the owner email's link (`/admin/?request=<id>&ref=<ref>`) at phone width: after the login the
  request is marked, focused and in view, and the query is dropped from the address; the same link
  after the request is decided says it was already declined.
- O10: closing dates from the calendar tab at phone width: pick the nights, choose a reason, confirm.
  The form passes axe in all three kinds; the result says the site is updated; the bookings calendar
  has one `source: console, kind: block` event on those dates; the availability snapshot and
  `availability` block them; reopening from the day panel deletes the event and frees the nights.
- O11: a closing over a pending request's night is refused with that night; a past date is
  `invalid`; the same `requestId` sent twice closes once; a signature made for other dates is
  refused; `unblock` refuses a website booking and a manual Google Calendar event, and reopens a
  console closing.
- O12: a phone booking invites the guest, keeps the internal note out of the guest's event (private
  property only), shows in
  `overview` as `kind: phone` with its price, and cannot be reopened; a hold blocks its nights, is
  extended by 24 hours (a retried extension adds nothing) and turns into a phone booking
  (`replaceId`); a hold whose `expiresAt` passed cannot be extended, stops blocking, and the next
  availability rebuild deletes it.
- O13: cancelling bookings. A website booking with a guest email is cancelled in the console as
  the guest's request with the email chosen: the event is deleted with `sendUpdates=all` (so Calendar
  tells the guest), the nights are free on the site, and a ביטולים line records it. A phone booking
  without an email is cancelled through the signed API as ours: none of its writes asks Calendar to
  notify anyone. Refusals:
  `notify` left out, a stay that started yesterday (`started`), a closing, a hold and a manual event
  (`not_cancellable`), an unknown id (`not_found`); a retried `requestId` returns the first answer.
  The staging-only `testPruneCancellations` hook removes the run's ביטולים lines in cleanup.
- O16: the prices screen's price check for the combined package (ClickUp `z8r3fe82eu`): its price is the
  staging published list's `bride_combined` (or "מחיר בתיאום אישי" without it); a phone booking of the
  package made by the test makes its wedding date taken, and the package two days later is free.

**K — Bride agreement (contract)** (`agreement.spec.ts`, SignWell in test mode: documents that bind nobody and
cost nothing). SignWell's signing page is not automated: the staging hook `testAgreement` forces a
document's status and runs the webhook's path on it (a GET of the document, then its status), and
purges the run's SignWell documents and signed copies after each scenario.
- K1: a phone bride booking with an agreed price and an email: status eligible, the preview prints the
  package line and the 16:00 exit, the send creates a test-mode document and emails the link (the
  staging capture keeps `[link]`, no price, no terms); viewed, then completed: the signed copy is saved,
  emailed once with its attachment, downloadable from the console, and kept when the booking is
  cancelled.
- K2: no email: the owner gets the WhatsApp link (resend) and marks it sent; cancelling the agreement
  deletes the document, and the webhook after it changes nothing; a couple stay has no agreement.

**L — Event log** (`eventlog.spec.ts`, staging Firestore project `shorashim-log-staging`, read with
the writer key in `booking-config.staging.json`). The staging-only, signed `testEventLog` hook
flushes the buffer on demand (the timer would take up to 10 minutes), and can break and repair the
key and fill the buffer.
- L1: a website request and its approval from the email produce `request.created` (actor guest) and
  `request.approved` (actor email), found by the request's ref, with the dates, the deployed commit
  and a three-year expiry. No stored field contains the guest's name, phone, notes or a WhatsApp link.
- L1 also sends a guest email (guest B's alias), so the approval invites and logs `invited`, and the
  scan covers the email address.
- L2: with the key broken, filling the buffer with test events stops at its ceiling (80 for events
  other than bookings and owner actions) and counts the rest as dropped; a
  flush fails and sets a backoff; closing and reopening dates in the console still work. After the
  repair the `test.fill` events reach Firestore (by this flush or a timer run), the backoff clears and writes a `log.counts` event
  with the dropped count; later console actions are logged by their event ID. Rebuilds queued by
  the closing may log meanwhile, so the checks are on the `test.fill` events, not exact totals.
  Cleanup deletes the `test.fill` events.

**X — Outgoing channel calendars** (`export.spec.ts`, `apps-script/src/ChannelExport.js`; staging's
`exports.checkin` is בדיקות – ייצוא CheckIn)
- X1: a pending request, a console hold and an approved stay, with a free night after each, reach the
  export calendar as all-day events titled `Blocked` with no other text; the free nights stay out. The
  public iCal link opens with no login and carries no guest detail (its nights are not checked: Google
  serves it late). Declining, reopening and cancelling remove the nights.

**T — The ground-truth folder's daily check** (`gtcheck.spec.ts`, `apps-script/src/GtCheck.js`). The
staging config's `gtFolderId` and `gtGuestFolderId` point at a fixture folder of the staging account (no
`gtMapUrl`: staging compares with its deployed registry). Before the test, the folder's four guest-facing
Docs are rewritten from the committed exports (`shared/fixtures/gt/`, Drive converting the Markdown), with
exactly one unit altered: the package-hours table's `bride_day` row leaves at 17:00 (the fact's text is
unchanged). The staging-only, signed `testGtCheck` hook runs the check now (`reset` clears its state; it
answers `busy` while the daily trigger holds the lease, and the spec retries) and takes no folder or file ID.
- T1: a reset run is a baseline: one recorded email naming `package-hours · STAY_HOURS.bride_day.out ·
  17:00 → 16:00`, and that difference's key among the open ones (the key, not a total, is asserted); a
  second run sends no email and finds nothing new; the console's overview lists the key under
  `health.gtCheck`.

**C — Cleanup** (runs even when tests fail)
- Delete every `E2E-` event from the staging calendars, with `sendUpdates=none` (staging never
  invites anyone, so there is nothing to tell).
- Prune the run's references from the recent-decisions list, then refresh the sheets.
- Remove the run's lines from the admin sheet's ביטולים tab (staging-only `testPruneCancellations`).
- Delete the test events found in the guests' calendars (Google may still add a test event to a gmail.com attendee's own calendar even when it is told to send no invitation). No inbox is read: the staging
  mailbox and Calendar records expire on their own.

## 5. Production smoke (read-only, after every production deploy)
- The site returns 200 on the apex, `www` and `http`, all ending up at `https://shorashimstay.com/`,
  and the page's JS/CSS load.
- `availability` returns `ok` and the snapshot is fresh (under 15 minutes old).
- Signed `diag` lists all the production triggers, reports MailApp authorised with mail left today (`mailQuota` > 0; an exhausted quota fails) and
  `testHooks` off. Nothing is sent.
- Signed `diag` reports the event log as configured and not backing off (Firestore reachable).
- The CheckIn export calendar holds exactly the nights `availability` calls blocked (read with the
  production token, read-only), all titled `Blocked`, and its public link opens and shows only "Busy". A hold that
  ran out or midnight passing in the last 10 minutes can fail it once, until the next rebuild: rerun.
- The prices sheet's CSV is public and passes the checks, and signed `diag`, given its version,
  reports that same version: the site and the web app read the same prices.
- `/admin` serves the console's login and points at the production web app; a console call with a
  forged token is refused, and a signed `overview` answers `ok` with its four lists (only the shape is
  checked; the guest details are not printed).
- A reCAPTCHA token from the live page verifies with `hostname=shorashimstay.com`.
- The decision link and the booking POST are not touched, so nothing is written.
- No production answer carries the staging timings (`_t`, `apps-script/src/Timing.js`).

## 6. Running it

```
npm run test:e2e           # deploys the working tree to staging, then runs the suite (the plan above)
npm run test:smoke         # production read-only smoke
```

Workflow for any change to the site, the backend or the tests:
1. Commit the change.
2. `npm run test:e2e` deploys that commit's backend to staging, builds the site from it, and runs
   the suite. A full pass on a clean tree is recorded in `.git/e2e-passed`.
3. `python3 apps-script/deploy.py "…"` deploys to production. It is refused unless step 2 passed
   on this commit, and it only matters when the backend changed.
4. `git push`. The pre-push hook refuses untested site or backend changes on `main`.
5. `npm run test:smoke`.

To try uncommitted work, run `npm run test:e2e` anyway. It deploys with `--allow-dirty` and runs,
but doesn't record a pass. Add `-g "<name>"` to run a single scenario (setup and teardown still run).

What `scripts/e2e.sh` does around Playwright, and where its time goes:
- The site is built while the backend deploys, and not at all when its inputs (the site's files and
  the `VITE_*` values, `scripts/e2e-site.ts`) are unchanged since the last build.
- A background flusher (`scripts/e2e-flush.ts`) sends the staging history and event-log buffers on
  every minute (paused while `eventlog.spec.ts` runs) and reads the staging timings ring.
- After every run, pass or fail, `scripts/e2e-timings.mjs` prints a summary (per phase, file and test,
  the slowest steps and waits, every backend call with the script lock's wait and hold time from the
  staging answers' `_t`, replays, reCAPTCHA scores, trigger runs, mirror rebuilds and skips, buffer
  drops) and flags tests over 60 s and a run over 30 minutes. The report and its data are kept in
  `.e2e-timings/` under the run's time, commit and id.
- Specs never sleep a fixed time: they poll (`waitFor`), or name a needed wait with `settle()`
  (`tests/lint/e2e-specs.test.mjs` checks it).

It runs locally, not in GitHub Actions: the suite needs three personal Google tokens with Gmail
access, and the repo is public.
