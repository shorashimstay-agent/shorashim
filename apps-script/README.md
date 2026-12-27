# Shorashim booking backend

A Google Apps Script web app in the `shorashimstay@gmail.com` account. It powers the website's availability calendar and booking requests. Google Calendar is the only record of bookings.

## Calendars

| Calendar | What goes there | Blocks the website? |
|---|---|---|
| **שורשים – הזמנות** | Confirmed stays, phone bookings, dates Saray wants closed | Yes, every event |
| **שורשים – בקשות** | Website requests waiting for approval (⏳) | Yes, for 24 hours after the request |
| **שורשים – ערוצים** | Bookings imported from Booking.com / Airbnb (not connected yet) | Yes |

Each booking is an all-day event from the check-in date to the check-out date. Google Calendar's own end date is exclusive, so an event on 20–23 September blocks the nights of the 20th, 21st and 22nd. A timed event (for example a repair from 09:00 to 17:00) occupies its times, with cleaning after it.

### Outgoing calendars: our taken nights, for outside sites

An outside site that lists Shorashim gets its own calendar, never one of the three above. The first is **שורשים – ייצוא CheckIn**, for checkin-il.com (`src/ChannelExport.js`, config key `exports.checkin`; empty means off).

- **What it holds:** the same `blocked` nights the website shows as taken, from today to 365 days ahead. Consecutive nights are one all-day event titled `Blocked`. No guest details, ever.
- **The link:** the calendar is shared publicly as busy/free only, so the site reads `https://calendar.google.com/calendar/ical/<calendar ID>/public/basic.ics`, where every event shows as "Busy". Google and the outside site each refresh on their own schedule, so a change can take hours to show there.
- **When it updates:** on every rebuild of the availability snapshot. A failed, skipped or interrupted export stays marked as due, and the timer runs it again on its own. If one stays due for 2 hours, the owner gets one email. Signed `diag` shows the state under `exports`.
- **Safety:** only events the script tagged are ever changed, missing nights are added before extra ones are removed, and the script refuses a calendar ID that is one of the three above.
- **One way only:** the site's own bookings do not reach us. Enter each one in the owner console when you approve it, and cancel it there too.
- **To stop:** remove the calendar's public sharing (Google may take up to 4 hours) and ask the site to remove the link. Emptying the config key alone leaves the calendar frozen as it was.

### What clashes: footprints, not nights

Availability is worked out in time. Every stay has a **footprint** (`stayFootprint` in `shared/rules.js`): its **guest span**, when its guests are in the house (`staySpan`, from the one hours table `STAY_HOURS`, read by `stayHours`), and the **closed zones** around it, in which no guest may be. Two stays clash when a guest span of one overlaps the other's guest span or one of its closed zones; closed zones may overlap each other. The hours are the owner's and Saray's of 16–17.12.2026 (ClickUp `z8r3feb5cv`):

| Stay for wedding date W (couple stays: from check-in) | Guest span | Calendar event (the nights it keeps) · nights stayed |
|---|---|---|
| Couple stay | 15:00 on check-in → 11:00 on check-out | check-in → check-out · all |
| Wedding night | 15:00 → 12:00 the next day | W → W+1 · 1 |
| Prep day only (`bride_day`) | 08:00 → 16:00 on W | W-1 → W+1 · 0 |
| Night before + prep day (`bride_night_day`) | 15:00 on W-1 → 16:00 on W | W-1 → W+1 · 1 |
| Prep day + wedding night (`bride_day_wedding_night`) | 08:00 on W → 12:00 on W+1 | W-1 → W+1 · 1 |
| Combined package (`bride_combined`; ClickUp `z8r3fe82ff`) | 15:00 on W-1 → 12:00 on W+1 | W-1 → W+1 · 2 |
| Friday package (`bride_friday`) | 15:00 on W-1 → 11:00 on W | W-1 → W+1 · 1 |
| Friday package + wedding night (`bride_friday_wedding_night`) | 15:00 on W-1 → 12:00 on W+1 | W-1 → W+1 · 2 |
| Closings, holds, channel and manual all-day events | their nights, as a couple stay | as entered |

The closed zones:

1. **Cleaning**: 3 hours (`CLEANING_MINUTES`) after every departure, raw events included.
2. **The hold before a prep morning** (`bride_day`, `bride_day_wedding_night`): from 16:00 the day before (`PREP_HOLD_FROM`) to 08:00.
3. **The rest of a prep day** (`bride_day`, `bride_night_day`): from the 16:00 departure to midnight, so nobody else checks in that day. Not on a Friday or holiday eve.

So consecutive prep days fit (one ends at 16:00, the next one's hold starts at 16:00), a couple leaving at 11:00 fits before a prep day the next morning, a 15:00 arrival fits after a 12:00 departure, and nobody arrives on a prep day or prepares the morning after a wedding night. A raw event ending at 13:00 is cleaned until 16:00, so a 15:00 arrival that day is refused.

**Fridays and holiday eves** (`fridayRules`: a Friday, or one of `HOLIDAY_EVES`, the eves of the seven yom-tov days, a list checked against the Hebrew calendar by a test that fails as a reminder before it runs out): a wedding then books one of the two Friday packages, and only them (`stayTypeAllowed`: a regular bride package is refused with `friday_package`, a Friday package on another day with `not_friday`, by the request, the console and the live check alike). They are priced from the `bride_night_day` and `bride_combined` rows (`PRICE_ROW_OF`); the prices sheet has no rows of its own for them. A booking of a regular package made on a Friday under the earlier hours keeps its own hours, without the closure.

Nothing is stored per booking: every event is read under these rules. The extra protection a guest was promised under the old hours (a 13:00 departure) is the owner's internal note on the booking card, not a system change.

A bride package's event covers the nights it keeps from guests, so the owner's calendar shows them taken. Its `nights` (`stayNights`) are the nights the guest actually stays, which is what the console, the admin sheet and the messages show, and the sheet's arrival and departure are the stay's own hours.

Stored stays carry their `request` JSON (`stayType`, `checkIn`, `checkOut`), and the backend works out their footprint from it together with the event's current dates (`storedFootprint`, `itemSpanEvent_`). If the owner moves an event in Google Calendar, the stay moves with it; if she stretches it, the stay also keeps every night of the event. Cancelling or declining a stay frees exactly its own time. In the console, a manual booking of a bride package is entered by its wedding date, as on the website; the live check says whether it fits by its hours (a prep day may follow another one), and the server checks it again when it is saved.

The **blocked nights** the site and the snapshot carry are the nights a couple stay cannot take, by the same footprints (`blockedNights`): pages from before the spans and channel feeds read them. The **busy spans** (`busy`: guest spans and closed zones) and the **occupied spans** (`occupied`: guest spans only) are what the site uses to tell which package fits which date (`footprintFits`). A page from before the footprints reads `busy` alone, which is more cautious, never less.

## Google Drive folder

Everything for the site lives in the Drive folder **shorashim-webpage** of the Shorashim account:

| File | Sharing | Contents |
|---|---|---|
| **Shorashim Booking** (Apps Script) | Private | The booking backend |
| **שורשים – ניהול הזמנות** | Private | Tabs בקשות / הזמנות / ערוצים mirroring the calendars, with approve/decline |
| **שורשים – זמינות לאתר** | Anyone with the link (view) | A header row, then from, to, generatedAt, blocked nights, busy spans and occupied spans (A–F; `start/end` local times, comma-separated). Dates and times only, no guest details |

The availability data is a separate file on purpose. The public file contains nothing but dates, so no sharing or publishing mistake can expose the guest details in the admin sheet. **Never share the admin sheet.**

The website reads the availability sheet's CSV export first, because Google answers it in well under a second. A cold call to the web app often takes 10 seconds or more. If the sheet is unreachable or its data is older than 30 minutes, the site asks the web app directly. The server re-checks every request, so stale availability can't cause a double booking.

Before the website opens or sends a request, it runs the **live check**: `GET ?action=check&start=YYYY-MM-DD&end=YYYY-MM-DD&stayType=…&checkIn=…&checkOut=…`. `[start, end)` are the stay's nights (`stayRange`, at most 14, inside the booking window), and the answer is for the stay's footprint; a bride package that does not suit its wedding date is answered `free: false` with `reason` (`friday_package` or `not_friday`). Without `stayType`, as pages from before the spans ask, it is for the nights as a couple stay. It answers `{ ok, free, conflicts, from, to, blocked, busy, occupied }`, where `blocked`, `busy` and `occupied` cover a window of ±44 days, which the site uses for the calendar and to offer up to 3 nearby stays. It is public and read-only: it never expires or deletes anything. All checks share one read of the calendars per 30 seconds (`CHECK_CACHE_SECONDS`), and checks that arrive while a read is running answer from the last copy, so steady traffic costs about 8,600 UrlFetch calls a day, against the account's 20,000. This is best effort, not a hard cap: the cache has no atomic claim. `?action=availability` has the same limits. Every booking change this backend makes clears that copy, so new requests show at once. An edit made directly in Google Calendar shows within 30 seconds. After a failed read, checks answer `server_error` for 10 seconds without retrying, and the site never shows a failed check as free.

Both spreadsheets are rewritten after every request or decision, whenever a booking calendar changes, and on a timer. Apps Script calendar change triggers only work on an account's primary calendar, and the booking calendars are secondary calendars. So `setup` falls back to a timer every 5 minutes, and Saray's own edits in Google Calendar reach the sheet and the website within about 5 minutes. The timer also lets expired holds drop out.

Calendars cannot be stored in Drive folders; they stay in Google Calendar.

## Day to day (Saray)

- **Add a booking made by phone or WhatsApp:** in the owner console, tab יומן → **הזמנה ידנית**; **close dates or hold them for someone:** **סגירת תאריכים / שמירה זמנית** (both below). Creating an event in **שורשים – הזמנות** in Google Calendar still works too; the website shows those nights as taken within a few minutes.
- **New website request:** an email arrives at shorashimstay@gmail.com, and a ⏳ event appears in **שורשים – בקשות**. Tap **לאישור או דחייה** in the email. It opens the owner console (shorashimstay.com/admin, password login) on that request; the link goes to the site rather than to script.google.com because on Android the Drive app claims script.google.com links and fails to open them. Emails sent before this change link to the older signed decision page, which still works.
  - **Approve** moves the stay into הזמנות. If the guest gave an email address, they get a Google Calendar invitation.
  - **Decline** removes the request and frees the dates.
  - Both screens offer a ready-made WhatsApp message to the guest.
- **Or decide from the sheet:** in **שורשים – ניהול הזמנות**, tab בקשות, choose אישור or דחייה in the **פעולה** column, then tick **ביצוע**. The tick is the confirmation, and it works in the Sheets phone app too. Decided requests stay at the bottom of the tab for 3 days with a WhatsApp link to the guest.
- **Unanswered requests** stop holding their dates after 24 hours and are marked ⌛ פג תוקף. They can still be approved while the dates are free.
- **Cancel a booking:** in the owner console, tab הזמנות → **ביטול** next to the booking (or from its night in יומן). Choose who asked to cancel (האורח / אנחנו) and, if the guest has an email, whether Google should send them a cancellation email; nothing is chosen in advance. The console shows the cancellation fee the terms set, for information only. The cancellation is logged in the sheet's **ביטולים** tab and the dates open on the website within about a minute. It cannot be undone: to restore a booking, add it again as a phone booking. A stay cannot be cancelled from the console once its check-in time has passed. Manual events made in Google Calendar are still cancelled by deleting the event there.
- **Or use the owner console** (below): the same requests, bookings and channel bookings, with approve
  and decline, on a page made for the phone.

## Owner console (`shorashimstay.com/admin`)

A page for the owner, made for the phone, at **https://shorashimstay.com/admin**
(`admin/index.html`, built by Vite like the other pages). It logs in with a password and then stays logged in on that device.

- **Tabs:** בקשות (pending requests with אישור / דחייה, each confirmed with a second tap, then a
  ready-made WhatsApp message; recent decisions), יומן (month view of bookings, holds, channels and
  manual events, with **הזמנה ידנית** and **סגירת תאריכים / שמירה זמנית**), הזמנות (website and phone bookings, then the closed dates
  with a reopen button; each upcoming website or phone booking has **ביטול**), מחירים, ערוצים.
- **מחירים** (`src/Prices.js`): the prices sheet as it is now.
  - **Base prices and packages:** one form.
  - **Price check:** a stay's price, minimum and availability, priced from the published list plus
    the update being edited.
  - **Updates by date:** one form for a range or a single date. A single date takes one "מחיר ללילה"
    (saved in the column of its weekday) and an optional two-night total, with the computed
    departure date. Conflicts and a preview show before saving.
  - **Saving:** every save carries the token of the sheet the screen read, so a sheet changed since
    refuses it. While the sheet is invalid, only saves that fix or remove a marked row are accepted.
  - **Notices:** a hand-edit notice with **ראיתי**, the sheet's warnings, and **שחזור מבנה** (shows
    what will move or be dropped, then asks to confirm).
- **Closing dates** (`block`, `unblock`, `extendHold`; rules in `validateBlock`, shared/rules.js). The
  owner picks the first night and the check-out day, then **סגירה** (closed until reopened, with a
  reason and a private note) or **שמירה זמנית** (held for 24, 48 or 72 hours, then it stops blocking
  and is deleted; it can be extended or turned into a booking). **הזמנה ידנית** starts from the
  package: a couple stay or a wedding night then takes its nights, a bride package only the wedding
  date. The nights, the hours and what is blocked around them follow from it, as on the website, and a
  Friday or holiday eve takes the Friday package by itself. It is stored like an approved website
  booking, with an optional calendar invite. Each is an all-day event in **שורשים – הזמנות** with the
  shared properties `source: console`, `kind`, and the reason, holder, note or `expiresAt`. That
  calendar is what every reader already treats as taken, so a closing reaches the website, the
  console, the admin sheet and any channel feed built from the calendar with nothing more to
  connect. The backend refuses nights already taken (bookings, channel bookings, active request
  holds, console holds) under the script lock, runs each `requestId` once (closing, reopening and
  extending alike), and rewrites the availability snapshot before it answers. Reopening deletes
  console closings and holds only. Website and phone bookings are cancelled instead (below); manual
  events made in Google Calendar (which may be a guest's stay) and recurring events are changed in
  Google Calendar. A hold that ran out cannot be extended back, and a hold
  lasts at most a week from when it was made. Internal notes are private extended properties,
  since Google copies the shared ones to invited guests' events. A signed (HMAC) console call
  covers these arguments too: `consoleSigned_` appends `JSON.stringify(args)` of the parsed body,
  so a tool must sign the exact JSON it sends (same key order, no spaces, non-ASCII as is).
- **Cancelling a booking** (`cancelBooking`, `cancelBooking_`; fees in `cancellationFee`,
  shared/rules.js). Website bookings (`source: website`) and phone bookings (`source: console`,
  `kind: phone`) until the stay starts (`stayStartsAt`: check-in at 15:00 on the first night; a bride
  day at 08:00 on the wedding day); everything else is refused (`not_cancellable`, `started`). Shortening a stay already in progress is a later feature. The call needs
  `by` (`guest` or `us`) and `notify` as an explicit `true` or `false`: whether Google emails the
  guest a cancellation is the owner's choice each time, and it only happens when the event has an
  attendee. Under the script lock it appends a line to the admin sheet's **ביטולים** tab (time,
  reference, guest, dates, price, the confirmation date, who cancelled, the fee band and amount, the
  reason, whether the guest was emailed, the event id), then deletes the event. If the delete
  reports an error, the event is looked up again: the line is removed only if the event is still
  there, kept if it is gone (Google may delete and still answer with an error), and marked
  "לא ודאי" if the lookup fails too (a retry then runs again, so ביטולים may hold a "לא ודאי" line
  next to the real one; a line too many, never one too few). The console waits up to 60 seconds and, while the backend
  answers `in_progress`, asks again with the same `requestId`; it starts a new attempt only after
  a definite refusal. The deleted event is gone from every reader (the website, the sheets,
  and later the channel feeds), so ביטולים is the booking's only record afterwards: it is protected,
  never rewritten by the mirror refresh, and `setup` keeps it. The fee is what the terms set, by the
  calendar days left before the day the stay starts (30+ free, 15–29 25%, 8–14 half, 7 or fewer full;
  nothing when we cancel; the bride agreement's bands, owner decision 17.12.2026; business rules come
  from the owner's ground-truth folder, so change them there first), or
  the statutory 5% / ₪100 when the booking was confirmed at most 14 days ago and at least 7 days
  that are not Saturdays are left (holidays are not known, so this is guidance). The system charges
  nothing; `overview` gives each cancellable booking its `cancelFees` as of now, by the guest and by
  us, so the console does not compute them itself. An approved booking's price counts as agreed, the
  site's estimate included (owner, 19.12.2026); only a pending request's estimate is marked as one. `apps-script/code.test.mjs` runs Code.js in Node with
  stand-ins for Google's services, to test the log line's fate on a failed delete and that `setup`
  keeps ביטולים.
- **The page is public and holds no secrets.** It calls this web app's `console` action. `login`
  checks the password against `CONFIG.consolePasswordHash` (a salted HMAC, from `booking-config.json`,
  never in the repo) and returns a session token signed with the HMAC secret. Every other console
  call needs that token, or an HMAC signature over the operation and its arguments (tools and the
  test suite). Decisions go through `decideAndRecord_`, like the signed decision page and the sheet, and the
  sheets refresh as usual. `adminData_()` builds both the sheet's rows and the console's lists.
- **Guessing:** after 5 wrong passwords the login pauses for 15 minutes, for everyone (Apps Script
  cannot tell callers apart). The sheet and older emails' signed decision links keep working meanwhile.
- **Sessions do not expire.** "ניתוק מכל המכשירים" (in the status panel) logs out every device, and
  so does setting a new password.
- **The WhatsApp bot's panel ("הבוט").** The guest bot posts its status to the `botStatus` action
  (`BotStatus.js`): at startup, every 20 minutes while it is on, when its mode or health changes, and
  once when it is switched off. The message is `{ action: 'botStatus', v: 1, t, status, sig }`, `sig`
  being HMAC-SHA256 with `CONFIG.botStatusSecret` (its own secret, at least 32 characters, in each
  booking config; not the HMAC secret) over `botStatus:<t>:<status>`, web-safe base64 without `=`.
  `status` is JSON of at most 6,000 bytes with states and the last 4 digits of numbers only, never
  message text. A report older than 5 minutes, or not newer than the stored one, is refused; a stored
  one is answered `{ ok: true, stored: t }`. The store step takes the script lock for at most 2 s;
  during a long price run the answer is `busy`, which is expected: the bot retries later. The latest report is kept in two Script Properties and
  shown in the console (`overview` → `health.bot`): grey before the first report or while off, red
  when the bot should be on and has not reported for 45 minutes, or reports a WhatsApp, inbox or
  drafting problem. Nothing here calls the bot: the panel's buttons open WhatsApp with an owner
  command (`#כבה`, `#טיוטות`, `#פעיל`, `#מצב`) typed in, to be sent from an owner number.
  `apps-script/botstatus.test.mjs` checks the signature against the same test vector as the bot.
  A `botWatch` time trigger (every 15 minutes; it installs itself on the first report, and `setup`
  creates it too) emails the owner once when the bot should be on but has not reported for an hour,
  or reports WhatsApp not ready for more than 15 minutes, and once more when it recovers. It uses
  MailApp, so no new scope. The console's "בוט" tab (sixth in the bottom bar) shows the panel and the
  bot's event log; the header's bot dot opens it.
- **Set or change the password** (forgotten, leaked, or routine):
  ```
  python3 apps-script/deploy.py --set-console-password     # asks without echo; stores only the hash
  python3 apps-script/deploy.py "rotate console password"  # the backend picks it up on deploy
  ```
  Staging has its own random password (`consolePassword` in `booking-config.staging.json`), which
  only the test suite uses.

## Bride agreement (SignWell)

The owner sends a bride booking its agreement from the booking card in the console ("שליחת הסכם
לחתימה"): a preview shows the package line, the entry and exit and the price, and the entry and exit
times can be corrected first. The backend (`src/Agreement.js`) fills a Google Doc template from the
booking and the hour rules (`shared/rules.js`), signs it for Shorashim, exports a PDF and hands it to
SignWell (`src/SignWell.js`), which only collects the bride's signature: it sends no emails and no
reminders. The bride gets the link from us, by email or the console's WhatsApp button. SignWell's
webhook (`doPost ?action=signwell`) reports viewed, signed, declined and expired; the signed copy is
saved in the private agreements folder, emailed to the bride and downloadable from the card.

Apps Script answers every webhook POST with a 302, which SignWell counts as a failed delivery: it
retries each event (minutes, then hours later) and may disable the callback URL after repeated
failures (it then emails the account, which is the owner's mailbox). So the handlers are idempotent
with durable "once" records (Script Properties, not the 6-hour cache), and a reconcile runs once a day
from the existing daily trigger (`gtCheck`, 07:00, not the 10-minute timer, to save trigger minutes): it reads every open agreement from SignWell and applies it through the
webhook's code, saves queued signed copies and retries queued deletes. A disabled callback costs
latency, not data. A relay that answers 200 (a Cloudflare Worker, or Cloud Run with billing) is an
open option for the owner.

The public review copy (owner, 25.12.2026): one Drive file that anyone with the link can open and
download. It is the agreement as we send it, with the booking's details blank, Shorashim's signature
blank and "עותק לעיון בלבד" at the top. The same 6-hourly slot keeps it (`agreementReviewCopy_`):
- every run checks that the file is there, restores it from the trash and turns its link sharing back
  on;
- it rebuilds the PDF into the same file only when the template, the hours, the signature name or the
  deployed commit changed (a fingerprint in Script Properties), so the link never changes;
- the first run creates the file and emails the owner its link;
- the owner hears once when building it starts failing and once when it works again;
- `agreementReviewCopyNow`, run from the editor as the owner, rebuilds it at once and logs the link.

Setting up an environment (once, staging first):

1. `python3 apps-script/agreement_template.py --env staging` creates the private folder and the
   template Doc as the environment's script account, and records `agreement.templateId` and
   `agreement.folderId` in its booking config.
2. `python3 apps-script/signwell_setup.py --env staging` registers the environment's SignWell API
   application and webhook (key file: `SHORASHIM_SIGNWELL_KEY` in `.env`) and records
   `signwell = { apiKey, appId, hookId, testMode }`. Staging stays in SignWell's test mode;
   production is written with `testMode: false`, and `deploy.py` refuses production otherwise.
3. Deploy. The agreement needs the `drive` and `documents` scopes: after the first deploy with them,
   the owner runs `setup` in the Apps Script editor (staging, then production).

Optional `agreement` keys: `signatureName` (default "שרי מרון"), `signatureFont` (default Gveret Levin), `signatureSize` (default 22),
`fallbackEmail` (SignWell's recipient when the booking has no email; never printed, never written to; default the owner's notify address), `expiresDays`
(default 30).

## Ground-truth check (daily)

`src/GtCheck.js` compares the owner's ground-truth folder (Google Docs; the business rules) with the
code every morning at 07:00 Israel time, and emails the owner (`notifyEmail`, else `ownerEmail`) only
when something is new. The registry of which code states which fact is `shared/gt-map.js`, uploaded
here beside `rules.js` (`export ` stripped) and published by the site as `/gt-map.json`; CI checks it
against the code and the committed exports in `shared/fixtures/gt/` (`shared/gt-map.test.mjs`).

- **Configuration** (booking config, never the repo): `gtFolderId` (the folder's root),
  `gtGuestFolderId` (its guest-facing folder, the one the bot reads) and `gtMapUrl` (production:
  `https://shorashimstay.com/gt-map.json`; unset on staging, which uses its deployed copy). Dark until
  both folder IDs are set. The trigger installs itself from the snapshot timer within 6 hours of the
  first configured deploy, and `setup` creates it too; no new scope (Drive is read as the owner with
  the existing `drive` scope), so no owner `setup` run is needed.
- **What it compares:** each guest-facing fact's numbers (times, percentages, dates, integers) with the
  registry's values; the registry's constants with this backend's deployed `rules.js` (a backend behind
  `main` shows as a difference); the package-hours table with `STAY_HOURS`; registered facts missing
  from the folder and facts the registry doesn't know; and, when the bot reported in the last hour,
  whether it has synced a guest-facing edit older than 26 hours. Every fact, table and Doc (the README
  and the internal Docs too, `sheets/` excepted) is hashed, and a change is reported once.
- **Email:** new and resolved differences, changes, new and deleted facts, Docs that could not be read,
  and a failure lasting two runs (and its end). The first run is a baseline (one email). A reminder on
  Sundays while differences are open. Any failure (a Drive error, an empty guest-facing folder or
  Docs with no facts, the mail quota, a state too large to store) keeps the state, so it is never read
  as deletions; the first good run after a failed first run is still the baseline.
- **State:** the Script Property `gtCheckState` (under 8 KB), written once per run after the email;
  `gtCheckRunningUntil` is the run's lease (the booking locks are never taken). The console's bot tab
  shows "בדיקת מקור אמת" with the open differences (`overview` → `health.gtCheck`).
- **Staging:** the signed `testGtCheck` hook runs it now (`reset: true` clears the state first); the
  staging config's folder IDs point at a fixture folder of the staging account (`tests/e2e/gtcheck.spec.ts`).

## Event log (Firestore)

The backend keeps a record of what it did in Firestore: requests, decisions, console actions,
expired holds, sheet rebuilds, errors, and counts of rejected requests (`apps-script/src/EventLog.js`).

- **Where:** Firebase project `shorashim-log` (staging: `shorashim-log-staging`), on the free Spark
  plan with no billing account, so it cannot cost money. Collection `events`, database `(default)`,
  location `nam5`. Browse it in the Firebase console, signed in as shorashimstay@gmail.com.
- **Shape:** `type`, `actor`, `ref`, `id`, `class`, `ts` and `expireAt` are top-level and indexed,
  so they can be filtered on. The rest (dates, outcome, timings, commit) is in the `data` map, which
  is exempt from indexing: default indexes made each event about 3.4 KB instead of about 1. A new
  database needs that exemption too:
  `gcloud --configuration=shorashim firestore indexes fields update data --collection-group=events --disable-indexes --project=<project>`
  (with the project's `.env` loaded, as below).
- **No personal data.** An event keeps only allowlisted fields (`LOG_FIELDS`): the booking ref, the
  calendar event ID, dates, nights, the outcome, who acted (`guest`, `email`, `console`, `sheet`,
  `system`), timings, and the deployed commit. Never a name, phone, email, note, reason or WhatsApp
  link. Errors are stored as a classification (`Error · Calendar API 403`), never their text, which
  can quote a guest's details. **To find the guest,** look the ref up in the console or the admin sheet, which lead to the
  calendar event. Once that event is deleted (declined, cancelled, expired), only the non-personal
  facts remain, by design.
- **Retention:** requests and console actions 3 years, everything else 90 days. Firestore's TTL
  needs billing, so the timer deletes expired events itself, once a day.
- **It never slows or breaks a booking.** Recording an event is one Script Property write in a
  `try/catch`. The 10-minute timer sends the buffer in one Firestore commit at the end of its run.
  After a failed or slow commit it waits an hour before trying again, doubling up to six hours. The
  buffer stops at 100 events (the rest are counted as `log.dropped`), so it can never fill Script
  Properties; events other than bookings and owner actions stop at 80, so a flood of refused
  requests or rebuilds cannot push the business record out. Rejected requests and locked-out logins are only counted, and each flush writes the
  counts as one `log.counts` event, so a flood of bad requests is one entry. Counts waiting through
  an outage stay one merged record (`logCountsPending`). A batch Firestore refuses outright (HTTP
  400) is dropped, counted as `log.rejected` (by type) and backed off, rather than retried forever. A failed prune waits
  for the next day.
- **Access:** the service account `event-log-writer@<project>.iam.gserviceaccount.com` may only read
  and write documents (`roles/datastore.user`). Its key is `firestore` in `booking-config*.json`,
  which `deploy.py` writes into the generated `Config.js`; it is never in git. Without that key the
  log does nothing.
- **Health:** signed `diag` reports `eventLog` (configured, buffered events, backoff, last prune),
  and the production smoke test checks it.
- **Rotate the key** (leaked, or routine):
  ```
  set -a; . ./.env; set +a   # from the project root: CLOUDSDK_CONFIG and the config paths (this overrides the shell's own values)
  P=shorashim-log   # or shorashim-log-staging
  C=$SHORASHIM_PROD_CONFIG   # or $SHORASHIM_STAGING_CONFIG
  gcloud --configuration=shorashim iam service-accounts keys create /tmp/k.json --iam-account=event-log-writer@$P.iam.gserviceaccount.com
  # The config uses camelCase names; with the key file's own names the log silently turns off.
  python3 -c 'import json,sys; k=json.load(open("/tmp/k.json")); c=json.load(open(sys.argv[1]));
  c["firestore"]={"projectId":k["project_id"],"clientEmail":k["client_email"],"privateKeyId":k["private_key_id"],"privateKey":k["private_key"]};
  json.dump(c,open(sys.argv[1],"w"),ensure_ascii=False,indent=2)' "$C" && shred -u /tmp/k.json
  python3 apps-script/deploy.py "rotate event log key"     # staging: --env staging
  gcloud --configuration=shorashim iam service-accounts keys list --iam-account=event-log-writer@$P.iam.gserviceaccount.com
  gcloud --configuration=shorashim iam service-accounts keys delete <old key id> --iam-account=event-log-writer@$P.iam.gserviceaccount.com
  ```

## Development

The code lives in git (`apps-script/` + `shared/rules.js`). Google only holds a copy, which
`deploy.py` uploads through the Apps Script API. Edits made in the Apps Script editor are
overwritten by the next deploy, so always change the code here.

There are two deployments of the same code: **staging** (hidden test calendars and sheets, used by
the regression suite in `tests/e2e/`) and **production**. A change goes through staging first:

```
npm test                                   # booking rules (shared/rules.js)
git commit …                               # deploy.py refuses uncommitted backend code
npm run test:e2e                           # deploys this commit to staging, runs the suite, records the pass
python3 apps-script/deploy.py "note"       # production: refused unless the suite passed on this commit
git push                                   # the pre-push hook applies the same check to the site
npm run test:smoke                         # read-only checks of the live site and backend
python3 apps-script/deploy.py --status     # which commit each environment is running
```

- **Local settings live in the project's `.env`**, which git ignores. `.env.example` lists every key; copy it to `.env` and fill in this machine's values. No local path is ever committed.
- **`deploy.py`** uses each environment's OAuth token: `SHORASHIM_PROD_TOKEN` (shorashimstay@gmail.com) for production and `SHORASHIM_STAGING_TOKEN` (shorashimzichron@gmail.com, made by that account's `authorize-staging.py`) for staging. Each backend runs as its own account, so nothing staging does touches production's daily Gmail quota (and staging itself sends no email). It reads IDs and secrets from the booking config named by `SHORASHIM_PROD_CONFIG` (production) or `SHORASHIM_STAGING_CONFIG` (staging): calendar IDs, the HMAC key that signs approve/decline links, the reCAPTCHA secret, and the script and deployment IDs. It writes them into a generated `Config.js` that exists only inside the Apps Script project. This repo is public, so never commit those values.
- **Staging sends no email and no Calendar invitation** (`testHooks: true`, `apps-script/src/Mail.js`). Every email (guest summaries and hold reminders, the owner's notification, the price-sheet alert, the bot alerts) is checked as MailApp would check it and recorded in a mailbox in the script cache for six hours, and every Calendar write that carries `sendUpdates` is sent with `sendUpdates=none`, its own flag recorded after the write succeeds (other Calendar calls are not recorded). The console and the logs say "sent", but nothing arrives: test staging's emails through the suite (`testMailbox`, `testCalendarWrites`), not an inbox. `deploy.py` refuses to deploy production with `testHooks` set, and the production smoke checks it is off.
- **Every version is labelled with its commit** (`a1b2c3d note`, or `-dirty` for `--allow-dirty` staging tries), so `--status` shows what is live. **Rolling back** means pointing the deployment at an earlier version number.
- **The pre-push hook** lives in `.githooks/` (enable it in a fresh clone with `git config core.hooksPath .githooks`). It only blocks pushes to `main` that change the site, backend or tests. Emergency bypasses: `git push --no-verify`, `deploy.py --force`.
- **The web app URL stays the same** across deploys. It goes in `src/data/bookingConfig.ts`.
- **When the owner must run `setup` in the editor** (signed in as shorashimstay@gmail.com for production, shorashimzichron@gmail.com for staging), once per environment: after creating a project, after changing `oauthScopes` in `appsscript.json`, and after changing which triggers `setup` installs. Ordinary code changes need nothing. For new scopes, push with `deploy.py --content-only` first, run `setup`, then deploy normally; releasing first would break the web app until the owner re-authorizes. Do staging, then production. `setup` is safe to re-run: it reinstalls the triggers and rewrites both spreadsheets.
- **Calendar access goes through the REST API** (`UrlFetchApp` with `ScriptApp.getOAuthToken()`). It creates an event with its details in one call and lists the three calendars in parallel. The manifest declares the Calendar advanced service; that declaration is what enables the Calendar API in the script's hidden default Cloud project, and without it the REST calls fail with 403. Event details live in **shared** extended properties, which is where `CalendarApp.setTag` stores them, so both APIs see the same data.
- **reCAPTCHA score:** requests need a score of 0.5 or more (`CONFIG.recaptchaMinScore`, default 0.5).
  Staging sets 0 in `booking-config.staging.json`: after a few runs Google scores the suite's
  automated browser as a bot (0.1), so staging still verifies each token but not its score. The
  production smoke test checks that a real browser on the live site scores 0.5 or more.
- **Request timings:** every successful request returns `timings` (milliseconds per step). The signed `?action=diag&t=<ms>&sig=<HMAC of "diag:"+t>` reports availability, snapshot and admin-sheet refresh times. The 5-minute timer also calls the web app, to keep Google from starting it cold for the next visitor.
- **Sheet protection:** the admin tabs are protected so only the owner can edit. For others, only פעולה and ביצוע in בקשות stay editable. The owner account itself can always edit everything.
- **Prices are data, not code** (`src/Prices.js`; the rules are in `shared/rules.js`). They live only in the owner's prices spreadsheet (`CONFIG.pricesSheetId`), tab `מחירים`: a base area in rows 1–20 (key / label / value: `perNight` Sun–Wed, `weekendPerNight` Thu–Sat, `thirdGuestPercent`, the package prices) and, under a header row whose first cell is `id`, a table of dated updates (a range or a single date; midweek and weekend prices, a minimum, a two-night total). The web app validates the tab and **publishes** the result: a price list `{ version, base, updates }` in cell A1 of the hidden tab `מחירון פעיל`, which the site reads as a public CSV by its fixed gid (`CONFIG.pricesPublishedGid`), and a gzipped copy in Script Properties, which the web app prices from. A tab that fails the checks is never published: the site and the web app keep the last valid list.
  - **One write path:** every write to the spreadsheet and every publish runs in `priceRun_`, under the script lock: read, record any hand edit, write, re-read, store the baseline, validate, publish.
  - **Hand edits** are caught by an installable `onChange` trigger and an hourly backstop. They are published if valid, and the owner gets one email per editing session (at most five a day) with the net change and whether the sheet is valid.
  - **Signed operator actions** (`doPost`, each with its own signing prefix): `publishPrices`, `applyPriceChanges` (upserts by id, all or nothing, with a dry run; how the agent enters prices), `restoreStructure` (rebuilds a mixed-up tab) and `setPricesFlag` (minimum nights; off until the booking form can show them).
  - **Rollback past price lists:** a build from before price lists reads only the base area, which can't express dated prices. Roll back together with blanking `perNight`, so the old code finds no valid prices and asks for personal pricing instead of quoting a wrong price. `pricesLastGood`, its old fallback, is deleted on the first publish.
  - **Minimum nights and changed prices on the site** (`src/booking/useBookingForm.ts`):
    - The calendar doesn't offer a check-out below the stay's minimum, and says the minimum from
      the chosen arrival.
    - A stay found too short offers "להאריך ל־N לילות".
    - The page sends `pricingV2` and the price it showed. When the web app's price or minimum differs
      (its list changed after the page loaded), it answers `price_changed`. The form shows the new
      price, reads the list again, and sends again at that price with a new request and token.
    - Minimums are enforced for every request (`invalid` on `checkOut` for pages without
      `pricingV2`).
    - They take effect only while the `pricesMinimumsEnabled` flag is on (signed `setPricesFlag`).
  - **Staging** has its own prices sheet (scenario G10 edits it); the rest of the suite pins its test price list (`tests/e2e/fixtures/prices.json`) through the signed `testSetPrices` hook.
- **One copy of the rules:** `shared/rules.js` holds the date arithmetic, prices and validation, and both consumers use that same file. The site imports it as an ES module. Apps Script has no modules, so `deploy.py` strips the `export ` keyword on upload and every declaration becomes a global — which is why the file uses `var` and function declarations and never imports anything. `shared/rules.test.mjs` tests the module directly and also evaluates the stripped form to check it still defines the globals `Code.js` calls. `src/lib/stay.ts` adds only browser-side presentation helpers. The server still validates every request itself and remains authoritative.
