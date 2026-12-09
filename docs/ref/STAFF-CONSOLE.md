# The staff console

Everything reachable from `admin/index.html`: who may do what, and the
invariant behind each card and panel.

*Split out of `CLAUDE.md` so it is read when it is relevant rather than on
every request. The rules are unchanged — this text was moved verbatim, and
`tools/check-docs-coverage.js` fails if any of it goes missing.*

---

## Permissions
Roster in Script Properties `STAFF`. Perms: `pay`, `adjust`, `email`,
`photos`, `keys`, `measure`, plus `admin`. `requireAuth_(token, perm)` gates every console
endpoint; sessions are 12h tokens; 10 failed PINs → 15-minute lockout + alert
email. Every console action writes to the **Activity Log** sheet tab.

Admins can **create and remove accounts** from the console (`adminAddStaff` /
`adminRemoveStaff`). Three rules the console enforces because none of them can
be undone from inside it:
- **PINs are minted by `freshPin_()`, never `Math.random()` alone.** `adminAuth`
  looks a person up *by* their PIN, so a duplicate would silently sign the
  second person in as the first. `verify.sh` fails if any path mints one
  without the collision check.
- **The last admin can't be removed or demoted**, and nobody can remove their
  own account. `adminCount_()` guards both; `verify.sh` asserts it.
- **Removal revokes sessions** (`revokeSessions_`). `requireAuth_` already
  rejects a session whose roster entry is gone, so this is belt-and-braces plus
  property hygiene.

Names are typed by admins now, so the console addresses staff rows **by index,
not by pasting the name into an `onclick`** — an apostrophe in a name would
otherwise break the handler.


## How the console talks to the backend

`api(fn,args)` POSTs `{api:'console',fn,token,args}` to `/exec`, and
`consoleServe_` in the `.gs` dispatches it. Since September 2026 the same
dispatcher also answers a **GET** (`?api=console&fn=…&token=…&args=…`).

**Why:** those POSTs started coming back with `doGet`'s customer-facing *"Enter
both your quote number and last name."* That string is reachable only by a GET
carrying no quote number, so the POST body was being lost between the browser
and Apps Script and the call was landing on the customer quote-loader. The
console displayed the answer it got, so staff were asked for a customer's last
name to look up a quote they already had open, and Print did the same thing.
Nothing was wrong with the quote, the PIN, or the console — the question never
reached the code that answers it.

- **A reply is only believed if it carries `_api:'console'`.** That stamp is
  how the console tells *"the server said no"* from *"the server never heard
  me"*. Without it the two are indistinguishable, which is exactly how a
  customer error message ended up inside the staff console.
- **Read-only calls are retried over GET; a write is never re-sent blindly.**
  A reply that went missing cannot prove whether the write ran first, and a
  silently repeated payment is far worse than an error. After the first lost
  POST the console switches to GET for reads for the rest of the session rather
  than paying for a round trip already known to fail — **but a write always
  posts anyway**, because the server refuses writes on GET, so skipping the
  POST would mean the action was never attempted at all.
- **A write that goes unanswered is chased down, not guessed at.** Every write
  carries a `rid` the console generates, one per action. The server claims that
  id under the script lock, does the work once, and keeps the answer for fifteen
  minutes — so asking about it again is free and re-sending it is harmless. When
  the reply goes missing the console polls `jobStatus` **over GET** (the route
  that still works when POST is what broke) for about half a minute and reports
  what actually happened:
  - *done* → it shows the server's real message, so a payment that went through
    reads as "Recorded $500.00 — Paid in full", not as an error;
  - *unknown*, several times over → the request never arrived, nothing changed,
    try again;
  - *still running* → it says so and tells staff **not** to send it again, and
    to reload and check the quote first.

  **Why this exists:** recording a payment rebuilds the PDF and sends two
  emails. When that ran long, Google gave up on the POST and handed the console
  a 404 — so Chris was told the payment had failed while the receipt, carrying
  the new balance, was already in the customer's inbox. The next thing anyone
  does with a failed payment is record it again.
- **A transport failure is not an answer.** A non-2xx, an unreachable host and
  a body that will not parse are tagged as transport failures and handled apart
  from anything the server said. Before that, a 404 on the POST was thrown
  before the GET fallback could run — which is why the storage view failed
  after minutes of waiting and then worked on the very next tap.
- **`CONSOLE_GET_FNS_` is enforced server-side, not just client-side.** The
  console is not the only thing that can build a URL, and the retry makes GETs
  repeatable by construction — so a GET naming a write is *refused*, not merely
  un-sent. `auth` is on the list deliberately: a PIN in a query string is not
  free (it reaches Quest's own Apps Script log; a fetch URL never enters browser
  history), but being unable to sign in to the console at all is the worse
  failure.
- **The lost-call detector matches on wording**, which is fragile, so
  `tools/check-console-transport.js` pins it against the customer loader's real
  strings. That guard also runs the real dispatcher to prove every write is
  refused on GET and never reaches its function, that all allow-listed reads do
  answer, that every reply is stamped, and that the client's retry list and the
  server's allow-list are the same set.
- **Both halves of the recovery are executed, not grepped.**
  `tools/check-idempotent-writes.js` runs the real dispatcher against a faked
  cache and lock: one run per `rid`, the same answer replayed to a repeat,
  "running" while it is in flight, unchanged behaviour with no `rid` at all, and
  a write still working when CacheService is unavailable.
  `tools/check-console-recovery.js` lifts the console's own script out of
  `admin/index.html` and runs it against a `fetch` that fails on cue — the 404
  that must fall through to GET, and the payment that must be reported by its
  real result rather than as a failure.


## Why the console got slow, and what is cached

Every action used to re-walk the whole spreadsheet. Opening a quote read the
Quote # column of every tab; the storage view read all 23 columns of every row
on every tab, and column 21 is the full JSON payload — kilobytes per quote. By
September that was tens of seconds of Sheets traffic for one tap, which is what
put the calls over the edge Google gives up at.

- **The storage view is cached for ten minutes**, split across CacheService
  entries (`cachePutBig_` / `cacheGetBig_`, 100KB cap each). A missing chunk is
  a miss, never half a storage sheet.
- **Every write drops that cache**, from one place: `consoleServe_` invalidates
  after any function that is *not* on the read-only allow-list. Deriving it from
  that list is the point — a write added later cannot forget to. The customer
  save path does the same at the end of `doPost`.
- **The quote → (tab, row) index is cached for six hours and verified before
  it is trusted**: the row is re-read, in one trip, and the quote number on it
  must match. A row that moved simply misses and falls back to the full scan.
  The verified read brings the whole row, so `adminLookup` takes the status and
  photo cells off it (`ctxCell_`) instead of two more trips. **The storage view
  primes this index for every unit it lists** (`rememberQuoteRows_`), because
  the tap that follows a list is "open one of these".
- **The per-tab fallback is one trip per tab** (`quoteTabGridsSlow_`,
  `getSheetValues(-1)`), inside `quoteTabGrids_` so every caller gets it; it
  used to be three or four trips per tab in each caller. **Every storage view
  and lookup reply says which road it took** (`reads`: `cache`, `batch`,
  `tabs` or `scan`) and what each phase cost (`_t`), because the fallback is
  silent by design. `diagnoseSpeed()` from the editor prints the same from
  inside (`CLAUDE.md` §2).
- **The storage view and the search read columns 1..`COL.DIMS`**, plus the
  payload column on its own for the storage view. Neither needs the itemised
  services, the customer notes or the link columns, and those were the bulk of
  what was being shipped.
- **`savePdf_` remembers the blob it just filed** (`_freshPdf_`), so the email
  that follows attaches it instead of searching Drive and downloading the file
  back. That also removes a race: Drive's index is not instant, and the search
  could still be returning the copy `savePdf_` had just trashed.
- **Every tab is read in one trip** (`quoteTabGrids_`, Sep 2026). A scan of the
  quote tabs cost three or four round trips *per tab* — is this a quote tab,
  where does it end, then the columns — and each costs about the same whether it
  fetches one cell or ten thousand. The storage view, the search, a cold
  quote lookup — and, since Sep 2026, the four reads a **customer** waits on:
  the save's prior-copy scan (`priorQuoteCopies_`), the resume-my-quote
  loader, the scan-to-sign lookup and the taken-number scan behind minting a
  quote number — now ask the Sheets advanced service instead: one
  `values.batchGet` for every tab's header cell, one more for the columns of the
  tabs that turn out to be quote tabs — so the Activity Log and the backups are
  never read past their header, exactly as before (enabled in
  `apps-script/appsscript.json`). It **fails
  safe**: no service, a refusal or an answer of the wrong shape and every
  caller reads tab by tab as before. It reads `UNFORMATTED_VALUE`, so numbers
  match `getValues`, but a date comes back as text — which is why nothing that
  reads a date column goes through it. `tools/check-fast-reads.js` runs both
  paths over the same sheet and fails on any difference in the answer.
- **One trip per click.** Almost every button on the quote screen used to save
  and then call `lookup` — two lots of Apps Script start-up, redirect and
  signal for one tap. A write can carry `withQuote` and the refreshed quote
  comes back on its own answer as `quote` (`withQuote_`), read after the write
  in the same execution. Only on success; a read that fails leaves the write's
  answer alone; and it is attached *after* `finishRid_`, so the replayable
  answer never carries a quote that could be stale. With no `quote` on the
  answer (a replay, an older backend) `afterWrite_` looks the quote up as it
  always did.
- **Every answer says what it cost.** `serverMs` rides on every console reply,
  the console times the whole round trip, and the footer shows the last call:
  `lookup 2.1s · 0.4s on the server`. The gap is start-up, the redirect and the
  signal — the part no sheet tidying reaches, and the number that decides
  whether any further speed work belongs in this file at all.
  `serverMs` is only the attempt that answered, so when the call took any
  route but one clean POST the footer names it:
  `lookup 12.6s (POST timed out after 12.0s → GET) · 0.5s on the server`.
  Before that was shown, `lookup 48.8s · 0.5s on the server` (2 Oct 2026)
  could not say where the other 48 seconds went.
- **A quick read's POST gets 12 seconds** (`API_POST_TIMEOUT_MS`, the calls in
  `API_QUICK_READ`), then the console abandons it and asks over GET. A POST
  stalled on the redirect leg used to wait as long as the browser cared to.
  Abandoning a read is free — the GET asks the same question, and the run left
  behind only read. **A write's POST gets 25 seconds** (`API_WRITE_TIMEOUT_MS`,
  17 Nov 2026). It used to get no limit, on the grounds that a write still
  running must not be abandoned. Then Google's front door spent an afternoon
  dropping about one request in three: zero bytes, no error, for as long as
  anyone would wait, while the next request answered in under a second. A
  payment sat on "Working…" through two phone calls on a call that needed 0.7s
  on the server. Stopping the wait does not stop a write that arrived, because
  Apps Script runs it to the end. So when the clock runs out the console asks
  `jobStatus`: `running` or `done` is **never re-sent**. `unknown` three times
  in a row means the request never arrived, and only then is it **sent again
  under the same `rid`**, twice at most. The server claims a rid once, under
  the lock, so a late first copy is answered "still running" or with the stored
  answer and the work happens once. The footer shows it as
  `sent again (same request id)`. A body over 64KB (a photo or contract as
  base64) gets no clock, because on harbor signal the upload itself can take
  that long. The GET fallback and the status checks get 15 seconds each
  (`API_GET_TIMEOUT_MS`), quick reads and `jobStatus` only.
  The old rule's reason still holds: a write the console stopped
  waiting for may still be running, and `rid` / `jobStatus` is how that is
  found out. Heavy reads (the storage view, the previews) get no read limit,
  since a GET would only start the same long run again.
  `tools/check-console-recovery.js` runs it against a POST that never answers.
- **`ping` does nothing, on purpose.** The console and Harbor Haul Out call it on
  the sign-in screen so Apps Script has a warm container by the time the PIN
  is entered. It is on the GET allow-list and needs no session.
- **Get ready** (Oct 2026) — a home tile in the console and a button at
  the top of Harbor Haul Out's list, both calling `warmup` (`adminWarmup`). The ping
  above wakes Apps Script, but the first use after a while was still the slow
  one because the caches behind it had aged out: the storage view and
  receivables (ten minutes) and the quote → row index (six hours). `warmup`
  does those same reads into those same caches, so it can make an answer
  faster but never different; it writes nothing to the sheet and is on the GET
  allow-list. A warm cache is a hit, so a second press costs next to nothing.
  - **It stays ready for two hours.** The caches only last ten minutes, so the
    page re-warms every five while it is on screen, and again the moment it
    comes back to the front — a phone stops timers with the screen off. The
    window is remembered across a reload (`qwready`) and dropped on sign-out.
  - **The background re-warm is quiet**: no footer timing, and an expired
    session stops it instead of reloading the console out from under somebody
    typing (`apiDone_`'s `quiet`).
  - **What it cannot warm**: the phone's own signal, and Drive/Gmail, whose
    start-up is paid per execution. A photo or an email is no faster for it.
- **A reply with no stamp at all is still accepted** when it isn't the customer
  loader's — an older backend answers exactly that way, so the page and the
  script can be deployed in either order.


## Receivables (console)

**Receivables** in the menu (and a home tile): the newest payments and refunds
across the season, and every customer by payment status. Read-only — it
records nothing; a payment or refund is still recorded on the quote.

- **One call, `receivables`, and every tab re-renders it.** The sub-tabs
  (Recent transactions, Unpaid, Partly paid, Paid in full, Credit due, Not
  storing) and the 7 / 30 day / All range never go back to the server.
- **The server decides the bucket and the balance** (`receivablesBuild_`):
  payload total − `paymentsTotal_`, signed, the same figure the Balance column
  holds. The screen must not compute its own, or it will one day disagree with
  the sheet about who owes what.
- **Same read as the storage view** (`quoteTabGrids_`, columns 1..`COL.TOTAL`
  plus the payload), the same ten-minute cache, and dropped by the same writes
  — `invalidateStorageView_` drops both. The sheet-menu **Record payment**
  drops it too, since it is not a console call. **Refresh** asks past the
  cache.
- **Left out:** the Import and lead tabs (a draft owes nothing — the same rule
  as the 1st/15th balance report) and a quote with no total and no payment
  (counted as unpriced in the Unpaid heading, not listed).
- **Not storing this season** is its own bucket and is kept out of
  Outstanding, but money already taken on one stays in Collected and in the
  transaction list.
- **Outstanding is every balance owed on Unpaid and Partly paid** (Chris,
  Dec 2026). From Nov 2026 it counted committed quotes only (a deposit or a
  signed contract); once the Unpaid list had been cleaned up with the bulk
  *not storing* mark, Chris asked for the rest to count. The not-storing mark
  is now what keeps a quote out. A quote with no deposit and no contract is
  still tagged *not committed*, and `totals.uncommitted` is still sent so the
  Unpaid heading can split the sum — it is no longer subtracted.
- **Collected** is the net of every ledger entry, refunds included.
- **The transaction list is capped at the newest 400** (`RECEIVABLES_TX_MAX_`)
  and says so under *All* when there are more.
- Payments recorded before Oct 2026 have no time or staff name (only the day);
  they show the day and sort by it. `tools/check-receivables.js` runs the
  builder over a fake sheet covering every bucket and both read routes.
- **Printable** (Chris, Nov 2026). **Print** prints the list on screen
  (with the 7 / 30 / All range for transactions); **Print all** prints every
  list that has anyone in it, one page each (`printReceivables`). The paper is
  built from the same `recvView_` / `recvTxView_` as the screen, so it sorts,
  counts and sums identically. Every page names its list, the range, when it
  was printed and when the figures are from, and carries the Outstanding /
  Collected / Credits line. Black-and-white safe: credits and refunds are
  said in words. Unpaid, Partly paid and Credit due get a tick box and a
  Notes column for working the phone.
- **Unpaid: flags and bulk "not storing"** (Chris, Dec 2026). Each row on
  Unpaid is flagged **IN STORAGE** / **PULLED** / **DROPPED OFF** (the
  Harbor Haul Out placement, sent as `place` on every customer) and
  **CONTRACT SIGNED** (gold, as elsewhere: signed, nothing paid). The printout
  says the same in words. Staff with `keys` (the bar for the single
  not-storing card) get a tick box per row, *Select all*, an optional reason
  and **Mark not storing**, which calls `notStoringBulk`
  (`adminSetNotStoringBulk`): the same mark and one Activity Log line per
  quote, payload only, a POST-only write with a `rid`. It **never overwrites**
  a quote already marked this season (reported as *already*), and it does
  not refuse a flagged unit — the confirm **names every ticked quote that is
  here or has a contract** before anything is sent, and the decision is
  staff's. Capped at `NOT_STORING_BULK_MAX_` (40) per call; the console sends
  15 at a time. `receivablesBuild_` primes the row cache so each write finds
  its row in one trip. `tools/check-not-storing.js` runs the bulk writer.

## Possible duplicates (console)

**Possible duplicates** in the menu (and a home tile): every place the same
customer has the same unit on more than one quote, with the one to **keep**
and the ones to **review**. Chris, Nov 2026: flag them, do not delete them;
keep the one with a deposit, else the one edited most recently; the same name
with a different unit is not a duplicate. Read-only — removing one is still
**Delete this quote** on the quote (admin-only, archived to Deleted Quotes).

- **One call, `duplicates`,** on `CONSOLE_GET_FNS_`, `view` permission, no
  cache: a stale copy of "what is still there" is worse than the wait.
- **Every quote tab, the Import and lead tabs included** — that is where they
  come from. The first run over the live sheet found three shapes: an Import
  draft left behind after the same quote was sent from its real tab, the same
  old sheet imported twice, and an unfinished lead for a boat then quoted
  properly. Deleted Quotes fails the header probe and is never read.
- **Same customer** (`dupSameCustomer_`): same surname, spaces and punctuation
  ignored, AND the same first name, email or phone. Surname alone merges
  spouses. A name typed across the wrong boxes ("Chris Van" / "Dyke") still
  meets "VanDyke" (`dupSameSurname_`).
- **Same unit** (`dupUnitSame_`): the same kind (jet ski / PWC / waverunner are
  one), nothing contradicting — a different model year, a different unit
  number (`#2`, `1/3` vs `2/3`: how staff number a second unit), lengths more
  than `DUP_LEN_SLACK_FT_` apart — and something agreeing: a shared make/model
  word, spelling slips forgiven, or identical dimensions when neither names a
  make. Anything short of full agreement is shown as a **maybe**.
- **Which to keep** (`dupKeeper_`): the one with money on it; then a quote on a
  real tab over an Import or lead draft; then the most recently edited (the
  payload's `ts`). The middle rule is a deliberate exception to "most recent":
  on the first run every Import draft carried a newer date than the quote the
  customer actually held, because the Nov 5 re-price touched only the drafts —
  one of those customers had signed. Two quotes with money on one unit are
  both kept in view with a warning: that is a refund question, not a tidy-up.
- **Every review row says what deleting it would lose** — money paid, a signed
  contract, emails the customer already has — in red.
- `tools/check-duplicates.js` runs the builder over invented quotes covering
  every shape above and every look-alike that is really two units, on both
  read routes, and fails if any of it writes, deletes or emails.

## Payments received (console)

Every open quote shows a **Payments received** card above Quote history: the
payment ledger alone, newest first — amount, method, when and who recorded
it, refunds labelled as refunds — with a count and the net received. For
"how did they last pay?" without loading the whole history.

- **No extra trip.** It rides on `adminLookup` (`payments`, built by
  `paymentsOut_` from `d.payments`), so it is there the moment the quote
  opens and refreshes with every write that re-reads the quote.
- **Times only where they exist.** Entries from Oct 2026 on carry `at` and
  `by`; older ones show the day they were recorded and no name. Nothing is
  backfilled (DATA-AND-MONEY.md § *Signed balances*).

## Emails sent (console)

Beside **Payments received**, every open quote shows **Emails sent**: the
quote's Email history (`d.emailLog`, written by `recordEmail_` at every send
site), newest first — which email, when, to whom and who sent it, with a
count at the top. Drafts made with **Create drafts** are listed as drafts and
only counted once the 6:30pm sweep has seen them leave. Each email is named
by the console's own send-button wording (`emailKindLabel_`), so the list and
the buttons cannot drift apart. It rides on `adminLookup`; no extra trip.

## Quote history (console)

The **Quote history** card under every open quote answers one question: *a
customer paid an amount that matches nothing on today's balance — did we ever
show them that figure?* **Show history** lists, oldest first, every total the
quote has had, every payment, every staff change and every email it went out
in, with the money figures each email showed. Typing an amount into **Check an
amount** lights it up wherever it appears and says how it compares with the
balance it was paid towards. Read-only — it records nothing.

- **The server assembles it** (`adminQuoteHistory`) from four places, because
  the sheet only holds the quote as it is now: the quote's own price log
  (`d.priceLog`), the payment ledger, the **Activity Log** rows naming the
  quote, and **Sent mail** naming it. Sent mail is what reaches back before
  the price log existed, and it is the record of what the customer was
  actually shown — which is usually what they paid from.
- **Loaded on a tap, not with the quote.** It searches Gmail, which costs
  seconds; folding it into `adminLookup` would slow every quote open, and the
  console's speed is a correctness problem (CLAUDE.md §7). It is a pure read,
  so it is on `CONSOLE_GET_FNS_` and retries over GET.
- **Each source fails on its own.** A Gmail error still returns the ledger,
  the log and the price log, with a note saying the emails are missing.
- **Only money lines are read out of an email** (`historyFigures_`): a dollar
  figure whose label talks about a total, balance, deposit, payment or amount
  due. Line items are left out on purpose — every one would be a false match.
- **A payment never explains itself.** Figures that *are* payments ("Payments
  received", "your payment of") and the ledger entries are never counted as a
  match, or the payment being checked would find its own receipt. Once the
  payment is recorded, the comparison is against the balance *before* it.
- **The quote number is matched as a whole token** (`quoteNoRe_`), so
  QW-26-217 never picks up QW-26-2172's mail.
- **`d.priceLog` starts in Oct 2026** (`notePriceChange_`): one entry each
  time the total moves, written by every path that changes a total —
  `saveQuoteRow_` (every console change and the season re-price), the
  customer save, the import, the season-done survey and the sheet-menu
  adjustment and late fee. A customer save carries it across like the Harbor
  Haul Out log. Older quotes have none, and the card says so.

## Customer link

Every loaded quote shows a **Customer link** block under the print button: the
URL in full, selectable, with Copy and Open. It opens that customer's quote on
the customer page already filled in — nothing to spell out over the phone, and
it can be texted.

- **The server builds it, not the console** (`quoteLinkFor_` on `adminLookup`).
  The same `quoteLink_` builds the one inside every customer email, so the link
  staff hand over at the harbor and the link the customer was emailed are the
  same URL. See `docs/ref/EMAILS.md`.
- **The URL is shown, not just copied.** `navigator.clipboard` needs a secure
  context and is missing in some in-app browsers; `copyQuoteLink()` falls back
  to select + `execCommand`, and if that goes too it leaves the field selected
  so press-and-hold still works. A copy button that can silently do nothing is
  worse than a field you can read out.
- **Hidden, not broken, when there is no last name.** The server returns `''`
  and the block does not render — a link missing half its query string opens an
  empty quote page and looks like the system lost the quote.
- The sheet menu's *Show customer link for selected quote* is the same link
  (menu ↔ console parity). It reads the row and shows the URL; it writes
  nothing and sends nothing. The legacy `?page=admin` console shows it too, as
  a row in its info list — a fallback console missing something staff have
  started relying on is a fallback that fails the day it is needed.


## Harbor Haul Out alert and status (console)

Two cards the office owns that drive what the crew sees in Harbor Haul Out,
both gated on `keys`:

- **Harbor Haul Out alert** — the one line somebody must know before touching the boat.
  Shown on the crew's list, at the top of the unit in the app, and on both
  printed sheets. Full rules: `docs/ref/HARBOR-HAUL-OUT.md` § *The alert*.
- **Harbor Haul Out status** — every transition, including `pulled`. `dropped off` is
  most naturally recorded here, since a customer driving their boat in is
  something the counter sees first, and it is what puts a trailered unit on the
  crew's **To store** list without it ever having been in the water. `pulled`
  is here too because the counter and the shop are the same people
  (`CLAUDE.md` §9) — when somebody's phone glitches at the harbor and they say it
  is out, the person they told has to be able to record it.
  **The gate does not relax for the console**: a unit that is not cleared shows
  the stamp instead of a button, and `adminSetPlacementState` re-checks `haulAuth_`
  server-side whichever surface asked. The gate is about the boat, never about
  who is holding the phone.
- **Winterization** — read-only, and not gated: it shows what winterization is
  still to be ticked off in the service tracker's mechanic app, or that it is
  all done. Hidden when the unit is not here yet or its quote has none. Nothing
  on the console sets or clears it — the mechanics' ticks do
  (`docs/ref/HARBOR-HAUL-OUT.md` § *Winterize pending*). The same **❄ Winterize
  pending** strip sits on the storage overview's rows, after the alert and never
  in place of it, and the printed storage sheets carry it in a dashed box so the
  paper cannot confuse it with the alert's solid one.

## Filing a signed contract

`adminUploadContract`, gated on `pay`, one file per quote — the server trashes
any prior copy for that quote number before writing the new one. The row shows
**View** / **Replace**; under it a dashed zone takes a dropped file, and is the
tap target on a phone.

- **The row carries the state, not just the button.** Filed: a green band
  reading *✓ Signed contract on file* with a solid green **View contract**.
  Missing: a red-outlined band reading *✗ No signed contract*. A ghost View
  button beside a grey "not on file" note looked the same at a glance, which is
  how staff read a quote. Red stays outlined — solid red is DO-NOT-PULL only.
- **The drop path has to re-check what `accept=` checks.** The file picker is
  filtered to PDFs and images; a drop is not, so `contractFiles` tests the type
  by hand. Without it a dropped `.docx` lands in `Signed Contracts/` and reads
  as filed.
- **A two-file drop is refused, not silently narrowed.** Uploading replaces, so
  the second file would erase the first rather than add a page.
- **A failed upload leaves the buttons in place.** The message has its own line
  (`#contractMsg`); it used to be written over the controls, which left the row
  with no way to retry short of a reload. `renderContract` clears it, so an
  error cannot follow you into the next quote.
- **Drops that miss a zone are swallowed at the window.** A file dropped on the
  page makes the browser navigate to it, discarding the open quote and the
  sign-in. The guard skips `input[type=file]` and `.drop` — the old-sheet
  importer's input is visible and takes a dropped workbook today.


### A paper contract (Print blank contract)

For the customer who will only sign on paper: the **Print blank contract**
home tile (and menu link) opens `storage-agreement-blank.pdf` from the repo
root in a new tab — this season's Storage Terms, blank, one page. Staff print
it from the browser's PDF viewer, the customer signs, and the scan goes back
in through **Upload signed copy** above, which is what every downstream check
(`!!d.contractUrl`) reads. Served from GitHub Pages rather than Drive so it
opens on any phone without a sign-in or a share setting. **New season:**
replace the file and keep the name; nothing else references its contents.

## Staff notes

`d.staffNote`, own card, gated on `keys`. Why a quote is the way it is —
discounts, odd dimensions, what was agreed on the phone. Chris's reason: not
having to guess at his own logic a year later.

- **Never customer-facing.** Not the PDF, not any email, not `?action=load`.
  `verify.sh` checks all five paths; the value of a candid note is the candour.
- **It must be carried across a customer save.** The note exists only on this
  side, so a posted payload has no such field and would wipe it — preserved
  explicitly like `payments`, and pinned by the save-path fixture.
- Saving a note touches nothing else: no status, no re-price, no new PDF.


## Customer details (console)

**Edit name, phone or email** under the quote's details, gated on `keys` —
the customer-note bar: not money, not a price change. Chris, Oct 2026: a
typo'd name or a new phone number should not need the customer to reopen
their quote. `adminSetContact` does the work; nothing is emailed.

- **Four copies change together:** the payload's top level (`firstName`,
  `lastName`, `owner`, `phone`, `email` — what every email and the PDF read),
  `d.state` (what the quote page hydrates from, so the customer's next save
  keeps the fix instead of putting the typo back), the sheet's Last / First /
  Phone / Email columns (search, the storage view, the last-name check), and
  the PDF, rebuilt because it prints them and its file name carries `owner`.
- **The last name is a key, not a label.** `?action=load`, the season-done
  survey and the spring launch buttons all match on it, and emails already
  sent carry the old spelling (emails are frozen at send time). So the old
  spelling goes on `d.formerLastNames` and `lastNameMatches_` accepts it at
  all three doors. It already opened this quote — not a wider door. Carried
  across a customer save like the staff note, because the browser has never
  heard of it.
- **Only what changed is written.** Fields are compared as the card showed
  them (`contactOf_`), so a phone stored unformatted or an email in another
  case is not an edit until somebody changes it. Phone goes through
  `fmtPhone`; email is trimmed and lower-cased and must look like one; last
  name cannot be blank. Clearing the email asks first — nothing can be sent
  to them after that.
- **Paid quotes take it too.** The payment lock stops the *customer's* page
  rewriting the quote, not staff correcting it.
- `notesAt` is stamped so a Gmail draft built before the edit reads as stale
  in the draft sweep. Every edit is in the Activity Log, old → new.
- Not touched: the photo folder's name and a signed contract's file name
  (both carry the name as it was), and the Adobe contract itself.
  `tools/check-contact-edit.js` runs the real function against a fake row.

## Not storing this season (console)

`d.notStoring = { season, note, by, at }`, own card, gated on `keys` (the
staff-note bar — whoever hears "not this year" first records it); the banner
under the quote's name shows to everyone. Chris, Oct 2026: some customers skip
a season but will likely be back, so they must stop getting follow-ups
**without** losing the quote. A customer who **sold the unit** is deleted
instead (*Deleting a quote* below) — that already takes them off every list.

- **One question, `notStoringActive_`, asked everywhere that would contact or
  count them:** the 9am reminder (`dailyReminderCheck`), the lead follow-up
  (`leadFollowUpCheck`), every send-to-all kind (`bulkTargets_` — firm quote
  included), the 1st/15th late-fee report (`balanceReportCheck`), and the
  storage view / Harbor Haul Out / printed sheets (`storageViewBuild_`).
- **Held back, never dropped silently.** Send-to-all lists them under *held
  back* with the reason; the storage view keeps them out of every group and
  count but returns them as `notStoring`, drawn under **Everyone** as their own
  heading so the quote can still be opened.
- **It lapses at the rollover.** The mark holds only while `season` equals
  `SEASON.seasonLabel`. Next season the same customer is exactly who we want to
  re-quote, so nobody has to remember to clear it; the card says when an old
  mark has lapsed.
- **A staff-clicked single email still sends.** That is a person deciding to
  contact them, and the banner sits above the button.
- **Carried across a customer save**, like the staff note — the browser has
  never heard of it, and dropping it would put them straight back on the 9am
  reminder. Never returned by `?action=load` (`verify.sh` checks).
- Payload only: no status, no re-price, no PDF. Every set/clear is in the
  Activity Log. `tools/check-not-storing.js` runs every sweep above against a
  fake sheet with a marked, a lapsed and an unmarked quote.

## Heritage Harbor slipholder discount (console)

Own card, shown once the customer has said they are a slipholder (and kept
after a decision, even if they later uncheck it). Gated on `adjust`, like every
other change that moves money. It shows the slip, the services total, the tier
the rate card suggests, and the current state — **Awaiting approval**,
**Approved** (tiered or fixed, by whom), or **Removed**. The amount box is
pre-filled with the tier; **Approve** / **Update** and **Remove** send the
decision (`adminHho`). Nobody is emailed.

- **The tiers live in the engine**, `RULES.hhoTiers` in the Annual Update Zone:
  $500+ → $25, $1,000+ → $50, $2,000+ → $100, $3,000+ → $150, $4,000+ → $200,
  under $500 nothing. One edit moves page, server and console together.
- **Tiered follows the total; a typed figure is pinned.** Approve at the
  tier's own number and `manual.hho.amt` is null: the discount is re-worked out
  every time the totals are, so taking the detailing off drops it a tier on
  its own. Type any other number and it is stored and stays put whatever the
  total does; the card then shows what the tier would say today. Putting the
  tier's figure back makes it follow the total again.
- **The base is the services total**: every line except staff `Adjustments`
  and the discount itself. A late fee must not lift the tier, and another
  discount must not lower it.
- **It is re-applied in `recomputeTotals_`**, the one step every write already
  ends in — customer save, line edit, re-measure, penalty, re-price, import.
  `withHhoDiscount` strips any old discount line and puts the current one
  back, so calling it again is harmless. It lives in its own `Discounts`
  section, never `Adjustments`: `reconcileManual_` would migrate an
  `Adjustments` line into `manual.adjustments` and apply it twice.
- **Editing or deleting the line under Line items is the same decision.**
  `adminEditLine` and the sheet-menu editor hand a line flagged `hho` to
  `hhoLineEdit_`: delete = Remove, a new amount = approve at that (fixed)
  figure. The journal-replay paths never see it.
- **A slipholder discount typed in by hand** through the Adjustment card
  before this card existed would stack with an approval here. The card spots
  an `Adjustments` line that looks like one and says so; delete it under Line
  items, or Remove here.
- **A customer who forgot their slip is fixed from the services card.** The
  card only appears once the customer has said they are a slipholder, so for
  someone who did not, *Add or remove services* shows a **Heritage Harbor
  slipholder** form (slip number + **Add slipholder discount**) while nobody has
  asked for or decided it. It sends `hho` with action `add` (`hhoAddForgotten_`):
  the slip and `hho:true` are journalled in `manual.measured` — never `d.state`,
  because the customer's browser re-posts `hho:false` on its next save — and the
  discount is approved at the tier, then this card takes over for change/remove.
  A slip is required (the discount line names it) and land units are refused.
- **Finding the pending ones:** the `service@` new-quote email carries a
  `Slipholder:` line that says *AWAITING APPROVAL* with the suggested tier.
  There is no console list of pending approvals yet.
- `tools/check-hho-discount.js` executes all of it — the tier boundaries,
  pending/approved/removed, the detailing-comes-off case through a re-save,
  the line editor and a bare re-total, fixed amounts, and the base.


## Heritage Harbor customer list (console)

The marina's contacts export lists **every** Heritage Harbor customer — slip
holders and people with only a fuel or food account alike. Loaded on the
console, it flags each quote whose customer is on it until staff say whether
they are a slipholder (Chris, Oct 2026).

- **Loading it (admins):** menu → **Heritage Harbor list** → choose the export
  (`.xlsx` or `.csv`). `adminHhListUpload` converts it through Drive (the same
  `uploadAsSheet_` road as the backup restore — no new scope), finds the
  heading row itself (the marina export has title rows above it), and writes
  only **Customer ID, Email, Name, Phone** to the `Heritage Harbor List` tab.
  Addresses and the marina's own notes are dropped on the way in. A new upload
  **replaces** the list. The reply says how many quotes match and how many
  still need an answer. The list is real customer data: it lives in the
  spreadsheet and **never in the repo** — not as a fixture, not as a sample.
- **Matching is worked out on every read, not stored** (`hhFlagOf_`, against
  a cached index of that tab, `hhIndex_`, dropped by every upload). A quote
  saved tomorrow is flagged tomorrow. Any one of: the **email** (any case), the
  **phone** (last ten digits, so `+1` and formatting don't matter), or the
  **first + last name** — a couple written "John & Jane Smith" gives a key for
  each. One word alone never matches by name (a business, a lone surname). A
  name-only match is the weakest, so the card says what matched and asks staff
  to check it is the same person.
- **Settled by a slip number with nobody opening the quote.** The slip is read
  through the effective state, so one saved under **Keys & slip** counts the
  moment it is saved, as does one the customer typed. A slip beats any answer.
- **Otherwise staff answer** on the quote's **Heritage Harbor customer** card:
  **Yes — slipholder** or **No — not a slipholder**, with **Undo**
  (`adminHhConfirm`, `keys` permission — same bar as the staff note). The
  answer is `d.hhList {answer, by, at}` on the payload, written without a
  re-price or a new PDF, and **carried across a customer save** like the staff
  note. Answering **yes does not add the slipholder discount** — that stays
  its own money decision (`Add or remove services` → Heritage Harbor
  slipholder).
- **Where it shows:** a navy `⚓ HH — SLIPHOLDER?` tag on the row in the
  storage view and on imported drafts, and a **Heritage Harbor** filter tab
  (shown once anything needs an answer) listing every open one — imported
  drafts under their own heading, since drafts never reach a storage sheet.
  Storage rows carry only the state (`hh`: `open` / `slip` / `yes` / `no` /
  ''); the matched name and how it matched are on `adminLookup` (`hhList`).
- **The slip list settles it from the other side** (Chris, Oct 2026: "the
  list of actual slipholders. Parking passes and ramp pass holders do not
  count"). Second upload on the same card, kind `slips`: a `.xlsx`/`.csv` with a
  **Slip** (or Space) column and a Name, Email or Phone column, kept on the
  `Heritage Harbor Slips` tab (`hhParseSlips_`, `hhSlipIndex_`). Rows whose
  space is parking (`LL-`/`UL-`, "Parking"), a ramp pass or In & Out are
  dropped on the way in (`hhIsSlipSpace_`) and counted in the upload message.
  Once it is loaded, `hhFlagOf_` adds two settled states: **`dockwa`** — on
  the slip list, a slipholder; the card shows the slip and boat and a button
  that *fills* (never saves) the Keys & slip box; and **`notslip`** — on the
  contacts list but not the slip list, not a slipholder. Order: a slip on the
  quote, then staff's answer, then the slip list, then open. With no slip list
  loaded nobody is assumed not to be a slipholder.
- **Fill blank slip numbers** (same card, admins; Chris, Oct 2026: "instead
  of the manual flag ... fill in matching names with blank slip numbers").
  Preview then apply (`hhSlipFillScan_`, `adminHhSlipFillPreview`,
  `adminHhSlipFillApply`). Only quotes with **no** slip, water units only,
  and only where exactly one slip fits the unit (`hhSlipChoice_`: an email or
  phone match beats a name-only one; a jet ski takes a PWC pod and a boat
  never does). Two candidate slips are listed as ambiguous and left for a
  person; staff's "not a slipholder" answer wins and is listed, not filled.
  The write is a staff correction, not a re-save: `manual.measured.slipNo` (so
  the customer's next save keeps it) plus `d.slipNo` and a `d.slipFill`
  record, **payload column only** — never `saveQuoteRow_`, which would
  re-price, rebuild the PDF and mark every quote "Adjusted — not yet sent". A
  spreadsheet snapshot goes to Drive before the first write (no snapshot, no
  write), each fill is one Activity Log line, and the payload is re-read
  right before each write. Clearing the box under Keys & slip undoes one. A
  quote saved after the run is not filled until it is run again; its card
  still offers the slip.
- **Dockwa's assignment view is a PDF calendar, not a list.** The console
  takes a spreadsheet, so the first one (Oct 2026) was converted outside the
  repo into `Slip, Boat, Name`. Dockwa truncates long names in that view
  ("River Time, 39' Po…"), so those slips carried no owner and cannot match
  anybody; those customers read as `notslip` until a slip number or a Yes is
  recorded. An export with emails and phones matches far better and needs no
  conversion.
- `tools/check-hh-list.js` executes the export parsing, every matching rule,
  each flag state (including the slip-list ones and what beats what), the save
  carry-over and the console's tag and filter, on invented names only.

## Adding or removing services (console)

`Add or remove services` card, gated on `adjust`. Every service the customer's
own page offers — drive train, water systems, retrieval, shrinkwrap, washing,
the jetski detail, and the quoted-on-request items (detail, impeller, bottom
paint…) — is listed with what is in force now. Tick, count or pick →
**Preview the change** → the server prices it with the shared engine and
shows a before/after line diff → **Apply**. Nothing is written until Apply,
and nobody is emailed.

**Why it exists:** before this, a phoned-in powerwash went on through the
Adjustment card as a typed line — a frozen dollar figure. It never followed a
re-measure, never re-priced at the next season's rates, and the alternative
was re-opening the customer's builder and re-saving on their behalf. A service
added here is, to the engine, exactly what the customer ticking it would have
been.

- **The catalogue is `SERVICE_MENU` in the engine**, keyed by the *same state
  keys the customer page's controls write*. That is the whole mechanism: the
  server prices from a state, so putting `powerwash:true` into the state it
  prices from produces the customer's own powerwash line, at the per-foot rate,
  against the boat's current LOA. Adding a service to the menu is one entry
  there; the console renders whatever the server sends.
- **It is journalled as `manual.services`, never written into `d.state`.**
  Same overlay as a re-measure and a penalty (`effectiveState_`), for the same
  reason: the customer's browser posts its own state on their next save, and
  anything written into `d.state` would be replaced by whatever is still ticked
  there. `verify.sh` fails if `adminServicesApply` ever assigns into `d.state`.
  Because the page round-trips the effective state, the first apply snapshots
  the customer's original into `manual.customerState`, exactly as the
  dimension editor does.
- **Whatever is in the journal is Quest's decision and wins, on or off.** A
  value staff set overrides the customer's answer in both directions: adding
  the powerwash they phoned in, *or* taking off the detailing they decided
  against. Tradeoff, chosen deliberately: a customer who reloads their quote
  and unticks a staff-added service will see it come back on save — and the
  drift alarm on the `service@` notification says so, which is the right
  moment for a phone call. The card says this in its own words.
- **A quoted-on-request item opens a request, it does not price.** Ticking
  *Impeller change* puts it on the open quote requests under Line items, to be
  priced with **Price this** as if the customer had asked. Same journal entry
  (`manual.priced`), same replay. The preview says *Quote request opened*.
- **A blank count is refused, not read as zero** (`cleanServiceValue_`) — the
  same trap as the motor count. A dependent service with nothing to depend on
  (additional heads with no head system, in-water wrap with no wrap) is
  refused with a message rather than "applied" at $0. A change to the value
  already in force is dropped, so the journal only ever holds decisions.
- **The engine asks for a missing measurement rather than guessing.** A
  powerwash on a boat with no LOA prices nothing; the preview lists what is
  still needed and points at Unit details & storage.
- **Not on this card, on purpose:** motors, service level, dimensions, trailer
  and storage (one bound control group on the unit-details card, gated on
  `measure`); pumpout and late retrieval (penalties — charges the customer is
  never offered); the slipholder discount (its own approval — though a small
  *Heritage Harbor slipholder* form at the foot of this card adds it for a
  customer who forgot to say they have a slip, see below). Golf carts and
  e-bikes are one flat line each and get the card's "nothing to add" message.
  Anything genuinely off-menu still goes on the Adjustment card.
- **The preview writes nothing** and is on `CONSOLE_GET_FNS_`; the apply is
  POST-only and carries a `rid`. Staff can add a service after a deposit — the
  payment lock is the customer save path's only. `verify.sh` holds all of it.
- `tools/check-service-menu.js` executes the rest: every menu item reaches the
  engine through the real `effectiveState_` and comes off cleanly; `d.state`
  is untouched; every key is a control the customer page can show back;
  nothing overlaps the other cards; the sanitizer refuses blank, negative,
  fractional, orphaned and foreign keys; a staff-added powerwash re-prices
  when the boat is re-measured; a staff "off" beats the customer's browser.


## Keys & slip (console) and the missing-info chase

`Keys & slip` card, gated on its **own `keys` permission** — recording where the
keys are is physical work, and the crew who find that out have no business changing
what a customer owes. Chris, Jeff, John, Rex and Jess have it; Marina does not.

- **Roster entries written before the permission existed have no `keys` field.**
  `canKeys_()` falls back to "already trusted with payments or adjustments",
  which is exactly most of the staff, so nobody had to run a
  migration. An explicit setting always wins, including turning it OFF.
  `permsOf()` mirrors that fallback in the console, because `ME` is cached in
  localStorage and a session opened before the deploy would otherwise lose the
  card on an action the server still accepts.
  `tools/check-perms-pause.js` runs the real roster through it.

- **Journalled like a re-measure, never written into `d.state`.** All three
  fields exist in the customer's browser too and are re-posted on every save, so a
  staff correction written into `d.state` would survive right up until their
  next save. They go into `manual.measured`; `effectiveState_` overlays them.
  `verify.sh` fails if `adminKeysApply` assigns into `d.state`.
- **A blank box removes the override**, falling back to what the customer told
  us, rather than storing an empty string that hides it forever.
- **The top-level copies are only ever upgraded on a customer save.**
  `rebuildLinesFromState_` syncs `keyLoc`/`slipNo` from the effective state but
  **will not blank a non-empty one** — older payloads carry a key location at
  the top level that never reached `state`, and copying the empty state over it
  would lose the only record of where the keys are. Deliberate clearing is
  `adminKeysApply`'s job, where blanking is what was actually asked for. This
  regression was caught by the save-path fixture and is pinned permanently.
- **The haul-out "up next" email asks for whatever is missing**, and only for
  what applies: `missingHaulInfo_` never asks an e-bike for keys — it has none.
  Every water unit gets the slip question. When both are known the email says
  them back, because a key location six months old quietly stops being true.
  `tools/check-haul-info.js` runs the rule over every combination rather than
  grepping for it; `verify.sh` runs it.
- **`hasTrailer` says nothing about where the boat is.** Owning a trailer does
  not mean the boat is on it — Heritage Harbor customers routinely store the
  trailer with Quest and keep the boat in a slip all season. Gating the slip
  question on the trailer flag (which this did, briefly) hid it from exactly the
  customers most likely to have a slip. The guard pairs every case on and off
  the trailer flag so the answer cannot start depending on it again. The wording
  covers the genuinely-not-in-the-water boat instead, by inviting them to say
  where it is.
- **But "where is the trailer" is only a question when there is one.**
  `needsTrailerLoc_` decides, on the server, and both the console's field and
  Harbor Haul Out's row follow it — neither client may work it out again. It
  started life as `!isBike_(d)`, which put an unanswerable row on every boat
  blocked on stands; Harbor Haul Out renders an unanswered field in its
  missing-information red, so a settled fact read as a gap somebody forgot to
  fill in. Chris reported it from the harbor.
  - **Boat or jet ski → follow `hasTrailer`.** The quote page puts the trailer
    question to these two and nobody else (`#trailerFs`), so for them the flag
    is the *customer's own answer* — "No trailer, boat is blocked on stands".
    **The quote page asks the same customers where the trailer is**, on the
    review step under the keys question, behind the same rule
    (`trailerLocApplies`, `docs/ref/QUOTE-PAGE.md` § *Where is the trailer*).
    So the console's field usually arrives filled in; staff correct it the way
    they correct a key location, and a staff value still wins over the
    customer's next save.
  - **Golf cart or e-bike → never.** Carts are driven here and bikes are
    carried. An intermediate version gave carts the field on the theory that
    one might turn up towed; Chris corrected that flatly, and it had put a red
    *"— not recorded —"* on every cart, which is the same noise aimed at a
    different unit. `trailerApplies` (`!isLandUnit_`) carries the same fact for
    the *"On a trailer"* row, which Harbor Haul Out now drops entirely for a land
    unit rather than printing "No" on every cart.
    `sanitizeMeasured_` refuses a `hasTrailer` change on one, so the rule holds
    against a crafted request too — a trailered cart would move its deposit
    (`RULES.depositTrailer`) as well as putting the question back on screen.
  - **A recorded location always wins**, short of an e-bike. That is the safety
    valve: if a flag is wrong, or a stray value predates this rule, the field
    stays visible and clearable rather than orphaning a value nobody can see.

  There is **exactly one predicate**. An editor/reader split (`showTrailerLoc_`)
  existed briefly and only had the golf cart to justify it; once carts were out,
  it agreed with `needsTrailerLoc_` in every case and was deleted rather than
  left looking meaningful. The guard asserts it has not come back.

  Note the coupling this creates: for a boat whose quote says no trailer and
  where nothing has been recorded, the only way to get the field back is to
  tick **Stored on its trailer** in the dimension editor — which **re-prices**,
  because on-trailer and blocked-on-stands are different storage rates. That is
  correct rather than awkward: if the boat really is on a trailer the quote is
  wrong. The console says so where the field used to be, so a missing input is
  a rule rather than a bug report.
- **Every close control closes.** Panels (storage, staff, matches, quote) each
  need a working ✕. Users noticed when one didn't.
- **No duplicate top-level function names in the console.** `admin/index.html`
  is one big `<script>`, so a second `function foo()` silently *replaces* the
  first (declarations hoist; the later one wins). This shipped: a photo-toggle
  `setSeason(s,btn)` overwrote the season-done `setSeason(choice)`, killing the
  "Done now" and "Will call" buttons — they threw on `btn.classList` and never
  sent the answer, while also corrupting the photo upload target. "Set date…"
  kept working (different name, `openSeasonDate`), which is why it hid for so
  long. `verify.sh` now fails on any duplicate function name in the console.
  Name console handlers for their feature (`setSeasonDoneChoice`), not the
  generic noun.

---


## Bulk import of a season folder

*"Mass import all the ones in the drive folder, put it in an Import category
and I'll send them off manually so I don't have to import 1 by 1 and worry
about overwrites"* — Chris, Sept 2026. ~149 files in **Storage 2025-2026**, one
per customer, from before this system existed.

**Overwrites were never the risk; duplicates are.** `importApplyCore_` always
mints a fresh quote number and appends, so nothing can be written over. But
roughly half those customers already have a 2026-27 quote, so a match on **last
name + unit type** is skipped and reported instead of imported. Surname alone
would wrongly skip the people who store a boat *and* a jet ski under one name,
and several do.

**One slice at a time, and Stop means stop.** The run is carried by a trigger
in four-minute slices, and nothing used to stop two slices running at once (a
trigger plus a nudge, or two triggers armed in the same instant). Both read the
same `st.i` and both imported the same files — on 22 Sep 2026 eleven customers
landed on the Import tab twice, two quote numbers each. `bulkImportSlice_` now
takes a lease (`claimLease_('bulkImport')`) and a slice that cannot get it does
nothing at all. Progress is saved after **every file**, so a slice killed by the
ceiling restarts at the file it died on rather than re-importing the ones before
it; and a slice checks after each file that the run is still the one it started
on, so pressing Stop mid-slice is not undone by the slice saving its old state
back. `tools/check-run-leases.js` executes all three. The Import tab is skipped
by the "already quoted" match on purpose, so the lease is the only thing that
stops a second slice importing a file the first just did.

### The Import tab is a holding pen, not a storage area

Everything lands on one tab, `IMPORT_TAB` (`Import`). A quote there is a
**draft**: nobody agreed to it, nobody was told about it, and its price came
from a file rather than from the customer. `isImportTab_` keeps it off every
path that could reach one, and `isOffstageTab_` is that question plus the lead
tab, asked once by the places that must exclude both:

| Excluded | Why |
|---|---|
| `dailyReminderCheck` | **The one that matters.** It emails customers at 9am on a trigger, unattended. 145 people would get a quote nobody meant to send, hours before anyone could stop it. |
| `bulkTargets_` | the send-to-all recipient list |
| `balanceReportCheck` | a draft owes nothing |
| `adminStorageView` | the storage view, Harbor Haul Out and the printed haul-out sheets: the crew must not see a boat nobody agreed to store |
| `signLookup_` | the public scan-to-sign lookup; a draft is not a signer |
| `doGet` launchpref | a spring button on a quote nobody sent |

Staff paths deliberately **do** see it — `repriceScan_` so the season re-price
can move a draft onto new rates (see *Re-pricing a season*), `adminSearch` so Chris can find one,
`adminDraftList` so he can scroll them (the storage overview's **Imported** tab — its own call
into its own list, `window._drafts`, never `window._sg`, so the storage and haul-out sheets and
Harbor Haul Out still cannot see one), the firm-quote send-to-all (`BULK_KINDS_.firmquote`,
`includeImports`) because that email is what releases them,
`findQuoteCtx_` so he can open, re-price and send it, `readQuoteRows_` so the
nightly backup carries it. `d.storageTab` is left as the engine computed it, so
each quote already knows where it belongs; only the *row* is parked.

### The quote page opens a draft; it does not release one

**The `doGet` loader is the one customer-facing path that reads the Import
tab**, and that is a decision. It shipped excluded, and the first thing the
bulk import produced was Chris typing an imported quote number into the
customer page and being told *"Quote not found. Check the quote number and last
name."* — about a quote that exists, on a page that is the **only** surface
able to change what a customer ticked. The console edits lines, dimensions and
money; nothing but the quote page can rebuild the selections an old sheet was
read into.

Every other exclusion above is a **push** — an email, a crew list, a money
report — and those are where the damage lives. The loader is a **pull**: it
answers a quote number *and* a last name with one quote, exactly the pair that
opens every other quote on the sheet. For a draft, staff are the only people
holding that pair (the console prints the customer's own link beside every
quote, drafts included) and the number appears nowhere else.

So opening a draft is allowed and **releasing** one is not:

- **A save from the quote page leaves the row parked.** `doPost` targets the
  Import tab whenever an existing copy is already on it, so editing a draft
  does not publish it. The payload's `d.storageTab` is still recomputed by the
  engine on that save, so the quote keeps knowing where it belongs.
- **A re-measure leaves it parked too.** `adminDimsApply` moves a row when the
  storage tab changes, guarded by `isOffstageTab_` — it read `isStartedTab_`
  alone, so fixing an imported quote's beam from the console put a boat nobody
  had agreed to store onto the crew's haul-out list.
- **`recordEmail_` is the only release**, which is what makes "sending it is
  what puts it on a real tab" true rather than aspirational.
- **The customer's own "Email me this quote" counts as that send** — Chris's
  call, and the same event as him emailing it from the console. It runs
  `recordEmail_`, so the hold is swapped for a SENT marker (the ten days start
  from *that* moment) and the row moves onto its storage tab, where the crew
  can see a boat the customer has now been told about. Two things follow from
  the row physically moving mid-request: `doPost` takes the resting `{sh,
  rowNum}` back from `recordEmail_` and keeps working with **that** — anything
  after the send would otherwise be addressing a deleted row, starting with the
  row cache — and the service@ notice names the tab the quote **ends on**,
  since a notice saying `Import` would send Chris looking for a row that is no
  longer there.

The reminder hold is the belt to that brace: it lives in the row's own
`COL.REM` and survives every move, so even a draft that leaves the tab cannot
be picked up by the 9am trigger until a human has sent it.

`tools/check-import-tab.js` reads the real scan bodies out of the `.gs` and
executes the predicates. It asserts all three directions: every customer-facing
**push** excludes the tab, every staff path still reaches it, and the loader,
the save and the re-measure leave a parked row parked.
`tools/check-import-release.js` is the other half, and it **runs** the release
rather than reading it: the real `recordEmail_`, `leaveImportTab_` and
`moveQuoteRow_` against a fake spreadsheet, asking where the row actually
landed. A release that is wired up but drops the row in the wrong place, or
moves it without reporting where, reads identically to one that works. Hiding it from
everything would be safe and useless.

### Two holds, and sending releases both

The bulk import landed alongside the per-row **reminder hold**
(`IMPORT_HOLD_MARK`), and they are complementary rather than duplicates:

- the **marker** keeps the 9am nudge off a row and, when a human finally emails
  the customer, restarts the ten days from *that* send;
- the **tab** keeps the row out of the storage view, Harbor Haul Out, the printed
  haul-out sheets, the balance report, send-to-all and the scan-to-sign
  lookup. (Not the quote page's loader — see below: opening a draft is a pull,
  and it leaves the row parked.)

`recordEmail_` releases both — `releaseImportHold_` swaps the marker, and
`leaveImportTab_` moves the row onto the tab `d.storageTab` has held since the
import. Releasing only the marker would leave a boat Chris has quoted, and may
have been paid for, invisible to the crew who have to pull it: the failure the
tab exists to prevent, arriving from the other side. The move is wrapped in a
`try` because bookkeeping must never fail a send that has already gone out; the
row simply stays parked and the next send moves it.

### It cannot run in one go

Every file is an `.ods`, and reading one means uploading it to Drive as a
temporary Google Sheet (`legacyReadGrid_` → `uploadAsSheet_`) — seconds each,
against a six-minute execution ceiling. So it is a **resumable worklist**:
`bulkImportStep` takes as many files as fit in `BULKIMP_BUDGET_MS_` (4 minutes),
saves progress to Script Properties, and re-arms a trigger. Interrupt it, run
out of quota, close the tab — it picks up where it stopped. `bulkImportStatus()`
says where that is; `bulkImportStop()` ends it.

### What you run, and in what order

The Apps Script Run dropdown lists top-level functions in **file order** and
hides anything ending in an underscore, so for a job somebody runs twice ever
that list *is* the instruction. It is ordered deliberately, and
`check-import-tab.js` pins the order:

| Dropdown | What it does |
|---|---|
| `bulkImport1_Scan()` | Pass one. Queues the folder, writes the report, starts the background run. |
| `bulkImport2_Apply()` | Pass two. Queues the approved rows and starts the run. |
| `bulkImportContinue()` | Pushes the current pass along **in the foreground**, so an error reaches the screen. Use after either pass. |
| `bulkImportStatus()` | Where it got to. |
| `bulkImportStop()` | Ends the run. Nothing already written is undone. |
| `bulkImportRepair()` | Puts the header row back if a quote is stranded in it, and re-arms the report. See below. |
| `bulkImportStep()` | **Not for clicking** — the background trigger's handler. |
| `importAudit()` | Once, after the Sept 19 importer fix. Repairs, then lists every import in the Activity Log that is no longer on the sheet — the ones to run again. Read-only apart from the repair. |
| `repairImportedRows()` | Called by `importAudit()`; run alone just to repair. Puts back any quote an import stranded in a header row, and lists any quote number that ended up on two rows. Safe to re-run; an import now does the same sweep on its own. |

It first shipped as `bulkImportStart, bulkImportStep, bulkImportScan,
bulkImportApply, …`: two pieces of machinery above the thing you actually
want, with `Scan` and `Apply` side by side and nothing saying which came
first. `bulkImportStart_` is now private so it leaves the list; `bulkImportStep`
has to stay public, because a trigger handler with a trailing underscore fires
unreliably (the trap `sweepTranscripts` hit), so it sits last instead.

### Run it from the console, not the editor

Everything above is also on the **Load from an old sheet** card, under *…or the
whole folder at once* — admin only, because it writes ~139 quotes into live
customer data, the same bar as deleting one.

The editor's Run dropdown lists every top-level function in the `.gs` in file
order, hundreds of them; the person who had to run this could not find the
functions at all, which is a fair verdict on that as an interface. The editor
entry points stay as the fallback.

**Every console call returns immediately.** Starting a run queues the worklist
and arms the background trigger — the reading of 139 `.ods` files happens
there. Nothing in the console waits for it, because a console call slow enough
to be dropped is a console call reported *wrong* (§ *A dropped POST is not an
answer*), and the one you least want reported wrong is the one that starts an
import. `check-import-tab.js` asserts none of the four endpoints so much as
touches `legacyReadGrid_`.

The card polls `bulkImpState` every 15s while a run is going and stops the
timer when the card closes — a poll left running against a phone at the harbor is
somebody's battery. `bulkImpState` is a read and may retry over GET; the four
writes stay POST-only, so a lost POST can never replay one. Starting a run on
top of a live one is refused outright, since that would import every file
twice.

### The row-1 bug, and why a blank row is never appended

The first real bulk run put **forty quotes through row 1 of the new Import
tab**, each overwriting the last, and left one survivor. `importApplyCore_`
did `appendRow(new Array(23).fill(''))` and then took `getLastRow()` as the row
it had just created — but a row of empty strings is still *blank* to
`getLastRow()`, so on a tab whose only content was the header it answered `1`.
The quote went over the header; the next one asked again, got `1` again, and
went over that.

The second consequence was the one Chris hit: with `Quote #` gone from `C1`,
**every sheet sweep skipped the whole tab** — `findQuoteCtx_`, `adminSearch`,
the nightly backup — so the console could not find a single imported quote.

It hid for as long as it did because every other caller appends to a tab that
*already holds rows*; creating a fresh tab is what the bulk import introduced.
The row is now worked out from the data actually present
(`Math.max(sh.getLastRow(), 1) + 1`), no blank row is left behind, and row 1 is
never a target. `check-import-tab.js` fails on any of the three.

`bulkImportRepair()` undoes the damage: it inserts a header row above a
stranded quote (rescuing it to row 2), then sets every report row whose flag
reads `IMPORTED QW-…` back to `IMPORT` — except quotes that really are on the
tab, which must not be imported twice. Nothing was lost: the `.ods` files are
untouched and the report names every file, so re-running `bulkImport2_Apply()`
brings them all back. The orphaned quote numbers stay spent, which costs
nothing.

### Two passes, and the report is the approval

1. **`bulkImport1_Scan()`** reads every file and writes a **report sheet to
   Drive**. It touches the quote spreadsheet only to read it. Chris gets an
   email with the link when it finishes.
2. He reads the report and **deletes any row he doesn't want** (or changes its
   first cell from `IMPORT`).
3. **`bulkImport2_Apply()`** imports exactly what the report still marks
   `IMPORT`, onto the Import tab, and rewrites each row's verdict in place so
   one report tells the whole story.

Four files in that folder are not customer quotes and import as a nameless $0
row if left in — the master price list, `aaaaa Storage List`, `Deposits`, and
two copies of the blank template. `BULKIMP_NOT_A_QUOTE_` names them, and the
guard checks real filenames from the real folder, including that
`Cromer - Winter services menu template.ods` **is** a customer despite its name.

The report shows what the old sheet came to beside what the engine prices it at
now. A big gap is either a rate change or a misread file, and the report is
where that gets noticed rather than in a customer's inbox.

---

## Re-measuring and relocating (console)

`Unit details & storage` card, gated on the **`measure` permission** (it used
to be `adjust`; see *Who can re-measure* below). Edit LOA /
beam / LWT (or stored L×W for a jet ski), toggle the trailer, **correct the
motor type / count / service level**, and/or pick a new storage location →
**Preview the change** → server re-prices with the shared engine and returns a
before/after line diff → **Apply**. Nothing is written until Apply.

- **Motors travel as one control group** (`sanitizeEngines_`), because the rules
  bind them: a boat may have multiples of ONE type but never a mix, so changing
  the type has to zero the others. Three counts sent loose could leave a boat
  with two inboards *and* an outboard. Switching to outboard or jet drive also
  clears `dtTrans` — neither has a transmission or V-drive, and the console
  hides that field for both, so staff couldn't fix it otherwise.
  `tools/check-engine-rules.js` **executes** the rule over every type/count
  combination rather than grepping for it; `verify.sh` runs it.
- **A blank count is refused, not read as zero.** `Number('')` is 0, so an
  emptied field would silently delete the winterizing charge. Zero has to be
  typed on purpose. Same for `wholeCount_` on transmissions. (Related trap,
  fixed twice now: never strip the sign before a range check — `-1` becomes a
  perfectly valid `1`.)

- **The new values are journalled, never written into `d.state`.**
  `d.manual.measured` holds what *Quest* measured; `d.state` stays what the
  *customer* selected. `effectiveState_()` overlays one on the other and is what
  everything prices from — **including `?action=load`**, which must serve
  `effectiveState_(d)` and not raw `d.state`. Serving the raw state shipped once
  and meant a relocated quote rendered on the customer's own page at its old
  storage and old price (an $820 gap on the test quote), then posted a state
  that disagreed with the server and tripped the drift alarm on every save.
  `verify.sh` asserts the load endpoint. Because the page now round-trips the
  effective state, `adminDimsApply` snapshots the customer's original into
  `manual.customerState` the first time it measures, so "what did they tell us"
  survives their next save. Writing into `d.state` would work right up until the
  customer's next save, which posts the state still sitting in their browser and
  would silently undo the re-measure. `verify.sh` fails if `adminDimsApply` ever
  assigns into `d.state`.
- **Beam over the limit is flagged, never acted on.** Chris explicitly does NOT
  want auto-relocation of storage on a beam change — that's a customer
  conversation. Flag it and let him move it manually. The
  flag comes from `computeFlags_`, which must stay advisory — `verify.sh` fails
  if it mutates the state it was handed.
- **Storage choices are per unit type.** `allowedStorageFor_()`: a jet ski is
  inside-or-nothing (outside storage prices per foot of LOA, which a jet ski
  quote doesn't carry); golf carts and e-bikes have one tab each and no choice.
  The console renders exactly what the server allows.
- **Moving storage physically moves the row** (`moveQuoteRow_`), carrying every
  column with it. Because a relocation changes the destination tab *after* the
  browser posted one, `doPost` now **reads** all copies of a quote first and
  **deletes** stale ones only once the final tab is known (`pruneQuoteCopies_`).
  Deleting against the posted tab and writing to the rebuilt one would leave the
  quote on two tabs at once.
- **`dims` email kind** in `buildEmailFor_` — previewable like every other, and
  the first notice kind to set `attachPdf`, so the customer gets the rebuilt
  quote/invoice with it. Its wording follows what actually changed: a
  storage-only move must not claim we measured anything.
- `storageTabFor()` and `dimsString()` moved into the shared engine, because
  both sides now decide them — the page on save, the console on a move.

---


## Re-pricing a season (console)

`Re-price at current rates`, menu, gated on `adjust`. Existing quotes do **not**
follow a rate change on their own: a quote only re-prices when the customer
reloads and re-saves, and a quote with a payment never re-prices at all (the
customer save path is locked). That leaves the sheet holding a mix of old and
new prices with no way to tell which is which. This is the staff-side answer.

Quest's position, from Chris: last year's numbers were given as ball-park and
are **not** honoured on the strength of a deposit. So paid quotes are in scope.

- **Preview writes nothing.** `repriceScan_` prices deep copies and reports
  before → after → delta per quote, plus the net movement across the season.
  `verify.sh` fails if the preview path gains a write or a send.
- **The staff journal replays.** Without `applyManualOps_` a re-price would
  silently erase every discount — the most expensive possible failure here, so
  `check-reprice.js` asserts a discounted quote stays exactly its discount below
  an identical undiscounted one.
- **Deposits are untouched**; payments are append-only, so the balance simply
  moves. The preview says how many ticked quotes have money on them.
- **A quote whose storage tab would move is reported, never moved.** Relocating
  somebody is a conversation — see the re-measure rules above — and a bulk job
  is the wrong place for it.
- **Snapshot first, every time.** A season-wide re-price cannot be undone from
  the console, so `snapshotBeforeRestore_()` runs before the first write and the
  link is shown with the result. `verify.sh` fails if that call is removed.
- **Nobody is emailed.** Who gets told, and when, is a separate human decision.
- **"Re-date only."** Once `PRICING.provisional` is off, a quote whose total
  would not move but whose season stamp is from the estimate days
  (`priceStampStale_`) is offered too, marked *re-date only*: re-pricing it
  re-stamps the dates and rebuilds its PDF without the estimate banner, and the
  firm-quote email refuses it until that happens (`docs/ref/EMAILS.md`).
- **Imported drafts are included** and re-priced in place on the Import tab —
  never reported as a storage move, since a parked row always differs from its
  `d.storageTab`. See *Bulk import* above.
- **One quote is exempt, and it is one quote — not a category.** `QW-26-1991`
  was going to a competitor unless we locked her in, so we did: signed, paid
  in full, price agreed. `FIRM_QUOTE_NO` / `priceIsFirm_` in
  `pricing-engine.js` hold it out of the scan, and it lapses on its own once
  rates roll past `FIRM_QUOTE_THROUGH`. It is a single quote number rather
  than a table on purpose — a second customer should take a change of shape
  and a conversation. **No other quote is exempt: deposit, signature or
  neither.** The rate override alone would not have been enough, because it
  pins one rate while a re-price still moves winterizing, shrinkwrap,
  retrieval and wash — which on a paid-in-full quote takes the balance off
  zero. `check-reprice.js` asserts the exemption reaches that quote and no
  other, and that a deposited quote is still re-priced.
- **It re-dates as well as re-prices.** `adminRepriceApply` re-stamps
  `d.season` from the live constants, because a quote carrying this season's
  money under last season's pay-by date is wrong on the document the customer
  pays from. See the season stamp in `docs/ref/DATA-AND-MONEY.md`.
- **Applied in batches of 15** from the console. Regenerating a quote PDF takes
  seconds and Apps Script stops a call at six minutes; a whole season in one
  request would time out mid-write with no record of where it stopped.


## Quick quote (console)

Chris, Nov 2026: *"a way for me to quickly make a quote and check prices from
the admin page … without having to tab through the customer facing quote
generator."* Home tile and menu item **Quick quote**: contact boxes at the top,
the unit and its dimensions, then tick-boxes, with the priced ticket beside
them (below them on a phone, with the total pinned to the bottom of the screen).

- **Priced by the shared engine, in the browser.** The console loads
  `../pricing-engine.js` — the same file the quote page loads — and feeds
  `computeQuote()` the quote page's own state shape (`qqBlank_` mirrors
  `const S` in `index.html`; `check-quick-quote.js` fails if a key goes
  missing). A price check costs no trip to the server. Nothing on the card
  holds a rate of its own: hints are read from `PRICES`, and the extras are
  `SERVICE_MENU`, the same list as *Add or remove services*.
- **Dimensions take feet the way staff say them** — `22' 6"`, `22 6`, or
  `22.5`. The parsed value is echoed under the box.
- **Save is optional and emails nobody.** `adminQuickQuote` (any signed-in
  staff — the public quote page creates quotes with no PIN, so gating this
  tighter would only push staff back onto it) writes through `importApplyCore_`
  with `origin:'console'`: a fresh number, priced again on the server, the
  storage tab the state implies, its own PDF, the staff note, and the **9am
  reminder held** until a human sends the customer something — a quote the
  customer never saw must not be chased with "your quote is waiting". Its
  Activity Log line reads `QUICK QUOTE …`, never `IMPORTED …`, because
  `bulkImportRepair` reconciles every IMPORTED line against the sheet.
- **Not on the card, on purpose:** the slipholder discount (approved on the
  quote after saving — the card shows the tier it would earn), penalties
  (pumpout, late retrieval), keys and trailer location. Open the saved quote
  for those, and to email or sign it.

## Loading an old winter-services sheet (console)

`Load from an old sheet`, menu, gated on `adjust`. The pre-system quotes were
**one spreadsheet per customer**, built from the "Winter services menu master
pricing" template. This reads one and makes a quote here.

- **Three file states, and the third is the one that matters.** Intact with
  labels; intact but with the label column dead (`$0`); and **broken**, where
  prices *and* labels are `#REF!` because they were live links to the master
  workbook. The broken ones are the biggest group.
- **The broken ones are recoverable, and that is Chris's insight.** Those cells
  reference the same positions in the master, because the design was to swap the
  master yearly to re-price everything. The customer's quantities are still in
  their own file, so `parseLegacyGrid_(rows, master)` reads the meaning from the
  master at the same row/col. It proves the two grids are the same template
  first — the six section captions are plain text in every file and must agree
  row for row — and refuses outright if they don't.
- **Match on unit price, never the label.** The price is the only thing that
  reliably survives. Two services are $298 and two are $23, so the scan only
  ever moves forward: order is what separates them.
- **Recovered lines carry no amount.** Those were formulas and are gone. A
  recovered line has its quantity and the master's unit price, is marked
  recovered, and says the figure is recalculated rather than what was quoted.
- **A sheet with two storage options is a COMPARISON, not a quote.** Chris
  priced inside against outside on one page to quote the difference; its total
  is the sum of both and is a number nobody was ever quoted — on the real
  example it overstates the inside option by $1,856. Never sum, never pick;
  staff say which was taken.
- **The companion lines follow the option, not the sheet.** Shrinkwrap and
  separately-charged retrieval belong to OUTSIDE (inside includes retrieval).
  Carried over but flagged; dropping them on the real example lands on
  $2,648.28 against the sheet's $2,648.
- **Jet skis and golf carts got tagged onto boat sheets** because fewer files
  was better then. Here one quote per unit is what makes the storage tabs, the
  haul-out list and re-pricing work, so extras are reported for separating.
- **Two skis on one trailer is one quote, not two.** A unit here is a stored
  footprint, not a hull: the quote page asks for the count *on this trailer*
  and prices the space the whole rig occupies. So a ski-only sheet winterizing
  two is imported as one quote with the count at 2, and the import **asks**
  which it is rather than telling staff to split it — two trailers is one quote
  each, and taking two trailers as one charges for about half the space. Only
  skis riding on a **boat's** sheet are reported as needing separating, which
  they genuinely do.
- **A jet ski's size is read across, not copied.** The old sheet has one set of
  dimension boxes whatever the unit is — LOA, beam, length with trailer — and
  the engine prices a ski from `skiLen`/`skiWid`. A ski is stored on its
  trailer, so the stored footprint is **LWT × beam**; LOA stands in only when
  the sheet has no LWT, and the import says when it did that, because the hull
  is shorter than the ski sits. Copying the boat fields straight across is what
  made every jet ski import read *"still needs stored length & width"* with its
  storage priced at nothing, off a sheet that plainly had the measurements. The
  boat boxes are then left empty: no jet ski surface prints them.
- **What a jet ski cannot be quoted is named, never zeroed.** The engine's jet
  ski branch prices winterizing, detailing, inside-on-trailer storage and the
  late surcharge, and silently ignores anything else in the state. So the
  importer will not hand it one: outside storage is dropped, premium inside
  falls back to the standard inside rate, shrinkwrap and powerwash come off,
  and each lands in *Priced differently here* for staff to add back as a line.
- **Imports price at TODAY's rates** and carry choices, not old figures — an
  imported quote must re-price like every other. Preview writes nothing; the
  import emails nobody; `verify.sh` asserts all three.
- **An import prices at whatever rates are live on the day.** The 2026-27
  season's imports were run before the new rate card, so they carry 2025-26
  prices — and the **season re-price includes the Import tab** for exactly that
  reason. It re-prices a draft where it sits: no move, no email, the reminder
  hold untouched, status `Imported — re-priced at current rates, not yet sent`.
  Leaving drafts out of the re-price (as it first shipped, on the theory that
  an import is always at today's rates) left no way at all to move them onto
  the new card. `check-reprice.js` runs the real scan over a draft;
  `check-import-tab.js` asserts it stays parked.
- **Its quote number is minted server-side** by `uniqueQuoteNo_`, against what
  is already on the sheet. A batch is precisely the shape that makes a blind
  random draw collide — `docs/ref/DATA-AND-MONEY.md`.
- **It holds the automatic reminder off the new row** so a batch import cannot
  turn into an unattended mailshot ten days later —
  `docs/ref/EMAILS.md`. Nothing marks which files have already been
  imported, so track that yourself if the job spans more than one sitting.
- `tools/check-legacy-import.js` executes twenty-one groups over all three file
  states, a mismatched master, comparison sheets, multi-unit sheets, jet ski
  dimensions and storage, and the live engine. Fixtures are invented names over the real layout — **no customer
  data in this repo**.


## Deleting a quote (console)

`Delete this quote`, last card on the quote, **admin-only** — today that is
Chris and Jeff. Customers build the same quote twice (a save that went in on a
bad signal, a second go at the same boat) and every season starts with a few
deliberate test rows. A duplicate is not cosmetic: it is a second haul-out
row, a second reminder email and a second line in every count. Before this the
only way to remove one was opening the spreadsheet on a desktop and deleting
the row by hand, which is exactly what this system tells you never to do —
the payload, the PDF and the money columns go out of step with each other.

- **`who.admin`, not a list of names.** The roster *is* Quest's record of who
  is trusted with something irreversible, so the gate reads it rather than
  hardcoding two people who might change job. To hand it to somebody else,
  make them an admin; there is no separate `delete` permission, deliberately —
  a third permission nobody can see the effect of is worse than the bar being
  obvious.
- **Nothing is destroyed.** Every copy of the row is written to a
  **`Deleted Quotes`** tab first — all 23 columns, payload included — followed
  by when, who, why and which tab it came off. An undo is a paste of columns
  A–W back onto the storage tab.
- **That tab must never look like a quote tab.** Seventeen sweeps in the `.gs`
  decide what is a quote tab by reading `'Quote #'` out of column 3, and the
  9am auto-reminder is one of them. So the archive's header says
  **`Quote # (deleted)`** there, and the quote number stays in its own column
  for the paste-back. Get that wrong and deleting a quote puts the customer
  back on the reminder run and back on the haul-out list.
- **The number is never reissued.** `takenQuoteNos_` reads the archive as well
  as the live tabs — matched by tab name, since the header probe deliberately
  misses it. A recycled number would have the Activity Log, the archive and a
  live row describing different customers under one number, and `savePdf_`
  would replace one customer's PDF with another's (`docs/ref/DATA-AND-MONEY.md`
  — quote numbers cannot collide).
- **Every copy goes, not just the one on screen.** A quote mid-relocation can
  sit on two tabs; deleting the one staff were looking at and leaving the other
  is how a deleted quote reappears on the haul-out list. Rows are removed
  bottom-up, because deleting one moves the row number of everything under it.
- **The quote number is typed, and a reason is required.** A tick box next to a
  loaded quote is one mis-tap away from deleting whatever is on screen, and
  once the row is gone the reason is the only record of why. Money or a signed
  contract on the quote needs a second, explicit confirmation on top — the
  server refuses without it (`needsForce`) and the console reveals the box it
  is asking for rather than just printing the refusal.
- **The PDF is trashed; photos and the signed contract are not.** A quote PDF
  in the season folder for a row that no longer exists is the one artifact that
  could still be handed to a customer. Photos and contracts are evidence, they
  are linked from the archived row, and an unused folder costs nothing. Drive's
  bin holds the PDF for 30 days either way.
- **Nobody is emailed**, and the deletion is written to the Activity Log with
  the quote, the customer, the total, the payment count, the tabs and the
  reason.
- **A customer with the page still open can re-save the quote back into
  existence.** Their browser holds the whole payload and `doPost` finds no row
  to update, so it creates one — under the same number, since the archive keeps
  it reserved. Nothing stops that by design: the alternative is a blocklist that
  turns a legitimate re-quote into a silent failure. If a customer is actively
  quoting, delete the duplicate after they are done.
- **A backup restore can bring a deleted quote back**, because the nightly
  `.xlsx` predates the deletion and its default mode restores what is *missing*
  from the live sheet. That is the recovery path working as designed, not a
  bug — but it is worth knowing before restoring a backup taken before a purge.
- `tools/check-delete-quote.js` executes all of it against a fake spreadsheet:
  a non-admin refused before any row moves, each confirmation gating, both
  copies archived with the payload intact, the archive failing the quote-tab
  probe, the number still taken afterwards, and the call refused on GET.

## Restoring from a backup
Admin-only console panel; full walkthrough in `docs/BACKUP-RESTORE.md`. Upload
a nightly `.xlsx`, see a comparison, then choose what to put back. Invariants:
- **A restore never deletes a live quote.** It only writes rows the backup
  knows about, so work taken since the backup survives either mode.
- **One restore at a time.** `adminBackupRestore` takes a lease
  (`claimLease_('restore')`) before it reads the live sheet, and a second
  restore while one runs is refused without writing anything. The console
  greys both restore buttons once one is confirmed, and does not re-enable them
  on a transport failure — the restore may have finished. Before this, two
  clicks four seconds apart (19 Sep 2026) both read the sheet before either
  wrote, both saw QW-26-6349 as missing, and put it back on two rows of
  Premium Inside. `tools/check-run-leases.js` fires the second restore from
  inside the first and counts rows.
- **`snapshotBeforeRestore_()` runs first, every time** — the restore is itself
  undoable, and `verify.sh` fails if that call is removed.
- **Preview writes nothing.** Upload reads and reports; writing needs a second,
  explicit click.
- Reading an `.xlsx` needs Drive to convert it, so this is the one feature that
  uses **new OAuth scopes** (`SpreadsheetApp.openById` + the Drive upload API).
  `checkRestoreAccess()` exists to trigger that approval from the editor
  *before* deploying — this web app is `ANYONE_ANONYMOUS` / `USER_DEPLOYING`,
  so a scope waiting on approval can take the **customer page** down, not just
  the console. Push-only first, run it, then deploy (CLAUDE.md §2, step 3).

Current roster intent: Chris & Jeff admin (full); John, Rex, Jess →
pay+email+photos+keys; Marina → photos only. Nobody outside the two admins has
`measure` yet — see below.

### Who can re-measure

`adminDimsPreview` / `adminDimsApply` are gated on **`measure`**, not `adjust`.
They were on `adjust` until Harbor Haul Out grew a Measurements card, and that
would have meant the only people who could correct a dimension were the two who
never hold the tape.

- **It is not `keys`.** Writing a Harbor Haul Out note or recording a key location must
  never buy the ability to re-price a quote.
- **It is not `adjust`.** `adjust` is inventing a charge out of nothing.
  Measuring is reading a tape over a hull. They are different acts and they
  deserve different answers.
- **Unset falls back to `canKeys_`** — *whoever can already record harbor facts
  can correct a measurement.* It shipped falling back to `adjust`, which left
  the only people who could fix a dimension being the two admins who never hold
  the tape; Chris then said plainly to give it to John, Rex and Jess, so the
  fallback is the harbor-facts bar itself rather than a list of names. It stops
  exactly where `keys` stops: **Marina has neither**, and photos alone buys
  nothing. An explicit setting always wins, including turning it OFF for
  somebody who could otherwise record harbor facts.
  `permsOf()` in the console and `canMeasure()` in Harbor Haul Out mirror that
  fallback — Harbor Haul Out routes it through its own `canWrite()`, which is
  already its copy of `canKeys_`, so the two cannot drift. `ME` is cached in
  localStorage, which is why the mirror has to exist at all.
  `tools/check-perms-pause.js` runs the real roster through it and asserts
  `canMeasure_` and `canKeys_` agree on every one of them.
- **Effective roster:** Chris, Jeff (admin), John, Rex, Jess can re-measure;
  Marina cannot.
- **To change it for one person:** Admin → Staff → the *Re-measure* button on
  their row. It takes effect on their next sign-in (the console reads `ME` from
  the cached session), so have them sign out and back in if they are already
  on.

---


## The deposit tabs on the storage overview

Five views over the storage overview, as a tab strip above the list:
**Everyone**, **No deposit**, **Deposit paid**, **Customer notes**, **Imported**.
The first three are the answer to "who still owes us money" and "who has paid
but never signed", asked from a phone.

- **Customer notes.** What the customer typed in *Notes / special requests*
  used to reach staff only on the PDF. Every storage row now carries it
  (`cnote`, via `customerNoteOf_`, capped at `CNOTE_LIST_MAX_`) off the payload
  the loop already parses — no column read, so it clears the bar below. A row
  with one gets a frost **💬 NOTE** tag and the words under it; the tab lists
  only those rows (leads included — a question is a question); the quote card
  shows the whole note above the print button (`customerNote` on
  `adminLookup`). Frost, never red or gold: a note is not a hold and not money.
  **Staff with `keys` can edit it** (`adminSetCustomerNote`): an imported
  quote's note is last year's sheet — "deposit received", a pull-out date —
  and it prints on the PDF the firm quote attaches. *Move to staff notes &
  clear* keeps the words where staff read them and takes them off the
  customer's document. The edit writes all three copies (`d.notes`, the
  Customer notes column, and `state.notes`, which the quote page hydrates
  from — leave that one and a reload resurrects the old text), stamps
  `d.notesAt`, and **rebuilds the PDF**, because `getPdfBlob_` attaches what
  is on Drive. A Gmail draft built before the edit is then marked stale by
  the sweep (`docs/ref/EMAILS.md`).
- **Imported.** The Import tab's drafts, from `adminDraftList` — see *The
  Import tab is a holding pen*. Fetched alongside the storage view (not
  awaited), uncached so a draft that was just sent drops off at once. Printing
  from this tab prints nothing and says why.

- **One fetch, three views.** `storageView` is the heaviest read in the
  console, so the tabs re-render `window._sg` rather than going back to the
  server. Flipping between them costs nothing, which is the only reason they
  are tabs and not three menu items. The filter survives a reload of the
  overview — refreshing halfway through a chase should not drop you back to
  Everyone.
- **The facts come off the payload that is already parsed.** `adminStorageView`
  computes `deposit` and `contract` inside the loop that was already reading
  keys and slip out of column 21, so the filter adds no column and no second
  read. Anything added to this call has to clear that bar; see *why the console
  got slow*, above.
- **"Has a deposit" is a payment, not a balance.** A quote paid in full and a
  $500 deposit are both on the Deposit side; a quote showing `Paid` because it
  was never priced is on the No-deposit side. Reading `COL.BAL` instead of the
  payments would put both of those on the wrong tab, which is why
  `tools/check-sign-chase.js` runs the real console filter over exactly those
  rows rather than grepping the condition.
- **A lead is in neither bucket.** Somebody who poked at pricing and walked
  away has no quote to take a deposit on, so counting them as "no deposit"
  would bury the customers who actually owe one. They stay visible under
  Everyone. The server flags the group (`lead`) rather than the console
  matching on the lead tab's name.
- **A row that cannot be pulled is tagged, in the weight its risk deserves**
  — `haulAuth_` decides, so the screen and the paper cannot disagree. Three
  weights, all palette tokens:
  **solid red `NO CONTRACT`** where money is in but nobody has
  signed — somebody has every reason to think that unit is good to go and the
  exposure is legal, so that is the one that has to stop a person;
  **gold `NO DEPOSIT`** where they have signed and not paid — a
  money hold, and gold is already what this console uses for an open balance;
  **a quiet outlined `no deposit · no contract — do not pull`** where neither is in — nobody is about
  to pull it, and on the *No deposit* tab that is most of the rows, so shouting
  there would only train people to stop seeing red. The contract is
  `d.contractUrl`, written by `adminUploadContract`.
- **The tab strip has its own class (`.stabs`) and its own handler.**
  `setSeason()` on the photo card clears `.on` from every `.seg button` on the
  page, so reusing that class would have a photo tap silently un-highlight
  whichever storage tab was showing — the same shape as the duplicate-function
  bug above. The guard fails if the tabs ever pick up `.seg`.
- **Storage sheets follow the tab and say so.** `printStorage` prints the current
  view and names it in the sheet header, because a partial sheet that looks
  like the whole building is how a unit gets missed. The haul-out list is
  **not** narrowed by the tab — which view staff happen to be looking at must
  not decide what the crew is handed. What narrows it is the signature; see
  below.
- **The storage view's cached copy carries a version** (`STORAGE_VIEW_V_`).
  Without it, a deploy that adds a field to those rows would be answered for
  ten minutes from a cache that lacks it — and the console cannot tell "no
  deposit" from "this row predates the flag", so every quote would read as
  unpaid until the cache aged out. Bump it whenever the row or group shape
  changes.


## Working down the storage list (console)

Going ticket to ticket used to mean: open a row, change the quote, ✕ it,
reopen the overview, wait for it, scroll back to your place. A quote opened
**from the storage overview** now carries a bar pinned to the bottom of the
screen — **‹ Prev · ☰ List · 7 of 42 · Next ›** — so the next customer is one
tap from anywhere on the quote.

- **The order is the list as it was on screen when the row was tapped** — same
  filter (No deposit, Customer notes, Heritage Harbor, Imported…) and same
  grouping. It is read off the rendered rows (`data-qn`), so it cannot disagree
  with what staff were looking at. Moving between quotes does not re-fetch the
  list.
- **☰ List returns instantly** from the copy already in the page, scrolled to
  the row just worked and outlined in gold, then swaps in a fresh copy when it
  lands (every write drops the server's storage cache, so the edit shows)
  **without moving the page** (`renderStorageKeepPlace_`). Opening the overview
  from the menu does the same: the last copy shows with *Refreshing…* rather
  than a blank *Loading…*. A failed refresh keeps the earlier copy and says so.
- **Every quote opened this way gets a ✓ on its row** for this page load — a
  reload clears them. It is a "where was I" mark, not a record of work done.
- **The walk ends** on ✕, HOME, or opening a quote that is not on the list (a
  search). A payment typed in but not recorded is asked about before Prev /
  Next / List, because moving clears the payment form.
- Screen only, no new server call: nothing here changes what prints or what
  Harbor Haul Out sees.

## Grouping the storage overview by unit type

The storage areas mix boats and jet skis — Outside / Inside / Premium Inside
follow the storage chosen, not the unit — so pulling jet skis first meant
scrolling every building. **Group by → Unit type** regroups the same fetch
(no second trip) into Jet skis, Boats, Golf carts, E-bikes, in that order,
and adds the storage area to each row since the heading no longer says it.
Within a type, saved quotes come before leads. The deposit filter applies
either way. Unit type is read from the Unit column (`unitKind_`); anything
not recognisably a jet ski, golf cart or e-bike counts as a boat.

**Screen only.** *Print storage sheets* always asks `storageGroups_('tab')`,
so the paper stays one page per area whatever the screen shows, and the
haul-out list keeps its own order (`haulOrder_`).

## Where the unit is — the placement tag on the storage overview

Each row carries a navy tag for the state Harbor Haul Out records
(`PLACEMENT_STATES_`): **PULLED** and **DROPPED OFF** outlined (on the way
in), **IN STORAGE** solid, **PICKED UP** quiet grey. *Not started* draws
nothing — before haul-out that is every row, and a tag on all of them says
nothing. Hover shows the date it moved. It reads `placementState` /
`placementAt`, already on every storage row, so it costs no extra read. It is
display only (`placementTag_`): the state is still set from Harbor Haul Out
or the quote card's placement buttons, and the tag never decides whether a
unit may be pulled — that stays `haulAuth_`. Screen only; the printed sheets
are unchanged.

## The season tag on the storage overview

Every storage row carries a small tag saying **which season's card the quote
is priced on**: green **2026–27** for the current season, grey **2025–26
rates** for anything older, grey **season ?** for a payload with no stamp.
Asked for at the 2026–27 rollover, so staff can see from a phone who the
Season re-price has not reached yet; the *Everyone* header counts them.

- **The source is the quote's own `d.season.label`**, written by
  `seasonStamp()` on a customer save, an import and a re-price — the three
  ways the money on a quote changes, so the tag moves exactly when the rates
  do. Off the payload `storageViewBuild_` already parses; no column read.
- **"Current" is the engine's `SEASON.seasonLabel`**, sent once per response
  as `currentSeason`, never a literal in the console. Next year's rollover
  turns every tag grey the moment the new card is loaded, with no edit here.
- **Grey, not gold or red,** for last season: through a rollover it is most of
  the list, and the loud colours are taken by the DO-NOT-PULL holds.
- **Leads get no tag and are not counted** — an unfinished quote has no price
  on either card. With no `currentSeason` in the response (a view cached
  before this shipped), no tags are drawn at all rather than all of them
  reading as old. `STORAGE_VIEW_V_` was bumped for the new fields.
- `tools/check-season-tag.js` runs `storageViewBuild_` and the console's
  `seasonTag_` / `renderStorage` against fixture rows.

## Items to Quote — details, requests and hull washes (console)

**Storage overview → Print items to quote.** Chris, Oct 31 2026, asked for a
list of every quote with items to be quoted, "also include ones with details
that have already been quoted like jetski details"; it was built that day by
hand from a sheet export. Nov 4 2026: power washes and acid washes added to
it, and the list made something staff can print again any time, the same way
every time.

- **One rule, on the server:** `itemsToQuoteOf_` puts `tq` on every storage
  row — `[{l, s, a, w}]`. It lists every `QUOTE_ITEMS` request (detailing,
  bottom paint, propeller, impeller): **quoted $x** when staff priced it
  (`manual.priced` and its line still on the quote), **needs price** while it
  sits in `quotesRequested`, **requested — no price** when it is ticked but
  neither (a hand edit took the line off: listed so somebody looks). Then the
  engine-priced lines: the jetski detail (`Detailing`), **Powerwash hull** and
  **Acid wash hull** (`w:1`), and **needs dimensions** for a wash that is on
  but has no LOA/beam to price from. Read off the effective state, so a
  service taken off in the console is not on it. Payload already parsed.
- **Page 1, "Items to Quote as of <date>":** the same three groups the Oct 31
  list used — deposit and contract on file, one of the two, neither — with a
  tick box per item. States are printed as words in a box, never as a colour:
  the shop printer is black and white.
- **Page 2, Power washes & acid washes:** every wash on its own, with dims,
  tab and where the unit is (the placement tag). Acid wash replaces the power
  wash, so a hull is on it once.
- **Not narrowed by the storage tab or deposit filter**, like the haul-out
  list. Not-storing quotes and the Import tab are left off because the
  storage view leaves them off.
- **Harbor Haul Out shows the same `tq`**, and prices open requests from it —
  `docs/ref/HARBOR-HAUL-OUT.md`.
- **Price requests is its own permission** (`quote`, `canQuote_`). Pricing a
  request was `adjust`; it is now `quote`, which falls back to `adjust` when
  unset, so nobody lost it. Set explicitly in Staff & permissions → **Price
  requests** to give it without `adjust` (John, Nov 2026: he prices details at
  the harbor but should not be handed discounts) or to take it away.
  Guard: `tools/check-items-to-quote.js`.
- **A priced request waits on the customer** (below): the list prints it as
  *quoted $x — awaiting customer*, *quoted $x — CALL CUSTOMER* (counted as
  still open — somebody has to ring them) or *quoted $x — declined*.

## Why the console exists

Moved here from `CLAUDE.md` §7, word for word:

- **Mobile Google Sheets app cannot show custom menus, ever.** Desktop web or
  Chrome's "Desktop site" toggle only. That limitation is why the console
  exists.
- **Sheet menu prompts** (`ui.prompt`) only exist on desktop. Console
  equivalents must supply their own inputs.

## Quoted items — waiting on the customer (console)

Chris, Nov 2026: "When items are quoted, they should sit in limbo until
approved or declined by a customer." **Price this → Quote it** (console),
**Quote it** (Harbor Haul Out) and the sheet menu's *Price a quote request* all
go through `adminPriceRequest`, which now journals the price with
`status:'pending'` and adds **no line** — the total does not move.

- **The Quoted items list** on the quote card (`renderOffers`) shows each one:
  waiting on the customer, 📞 customer asked for a call (with their question),
  accepted — on the quote, or declined, with when and by whom.
- **Here are your quotes** (Customer emails, `em_offers`) sends the breakdown;
  shown only while something is waiting. `docs/ref/EMAILS.md`.
- **The customer answers on `service-quotes.html`** — Accept, Decline, or Call
  me, I have questions. Every answer emails service@. `docs/ref/QUOTE-PAGE.md`.
- **On their behalf** (they rang, they said yes at the counter): **Accept for
  them**, **Mark declined**, **Re-open**, or **Withdraw & re-price**, which takes
  the price off and re-opens the request. `adminOfferDecision`, the `quote`
  permission like pricing; a write, POST only. Unlike the customer, staff can
  un-accept — that takes the line back off.
- Priced before this shipped (no status) = accepted: those were lines on the
  quote already, and some are paid against.
- Guard: `tools/check-quote-offers.js`.

## Asking a customer to sign (console)

A quote with no signed agreement on file gets an **Ask them to sign** button,
in two places that share one handler: in the red *✗ No signed contract* row
on the quote card, and in the **Customer emails** card. It previews like every
other email and sends nothing until the preview is confirmed.

- **It disappears the moment a contract is on file**, and the upload path
  re-renders both doors together — `signAskAllowed_` is the one rule, and
  `myPerms_()` is the one permission set, because the contract row used to be
  re-rendered after an upload with a narrower set than `renderQuote` had just
  used.
- **No signing link, no button.** `adminLookup` returns `canSign`, which is
  `signUrlFor_(d)` being non-empty and the quote not being a lead — the same
  "every caller hides its button on `''`" rule the emails follow.
- The email itself, and why it sets no status: `docs/ref/EMAILS.md`.


## Nothing is pulled unless it is BOTH signed and paid

Chris's rule, and the first half of it is liability rather than bookkeeping:

> If they don't have a contract or a deposit, we do not touch the boat. If they
> have a deposit they can be on the haul-out list with a note that they don't
> have a contract so that we can plan around pulling them — but we will not
> pull the boat without a signed contract.

…and, asked about the combination that leaves: *"make signed but unpaid a HOLD
too, but differentiate that it's due to payment."*

So **a unit is cleared if and only if both are in.** Four states, decided in
one place (`haulAuth_`) and used by the haul-out list, the storage sheets and the
storage rows alike:

| On file | State | `why` | What happens |
|---|---|---|---|
| Signature **and** deposit | `cleared` | — | Normal row, tick box, pull it |
| Deposit, no signature | `hold` | `signature` | On the haul-out list **for planning**, shaded, stamped `NO SIGNED CONTRACT`, **no tick box** |
| Signature, no deposit | `hold` | `payment` | Same treatment, stamped `NO DEPOSIT` |
| Neither | `blocked` | `both` | Off the working list entirely, on a `DO NOT TOUCH — NOT AUTHORISED` page at the back |

- **A hold can be pulled anyway — on purpose, never by accident.** Some boats
  have to come out before the paperwork does (Chris, Oct 2026). Harbor Haul Out
  and the console's status card offer **Pull anyway…** on a held or blocked
  unit: a pop-up naming what was not collected, a confirmation, an optional
  note. The server records who, what was missing and the note on the unit, in
  the Harbor Haul Out log and in the audit log, and the hold stays until the
  contract / deposit arrive. The printed sheet is unchanged — a held row still
  gets no tick box. Detail: `docs/ref/HARBOR-HAUL-OUT.md` § *Pull anyway*.
- **The two holds are never allowed to read the same.** One is a liability
  chase and the other a money chase — two different phone calls, often to two
  different people in the shop — so `why` drives the stamp (`haulHoldText_`),
  the on-screen tag colour and the header counts, which are printed split
  (`2 on hold — 1 awaiting a signature · 1 awaiting a deposit`) rather than
  lumped. A bare "2 on hold" sends somebody hunting through the rows.
- **Cleared means both, and the guard asserts it as one sentence.**
  `tools/check-sign-chase.js` walks the whole truth table and fails unless
  `cleared === (signed && paid)`, so neither gate can quietly start releasing a
  unit on its own. It also asserts the two hold stamps differ and that
  **only neither-on-file says `DO NOT PULL`** (Chris, Oct 2026: a hold names
  what is missing and no more, so "do not pull" keeps meaning the one state
  nobody may touch).
- **The tick box is the instruction.** A box somebody can tick is the box that
  gets ticked, so a held row does not get one — it gets the word `HOLD`.
- **Shop printers are black and white**, so none of this may depend on colour:
  the row is shaded, boxed on the left, and stamped in words. The guard asserts
  the words, not the styling.
- **The blocked units are printed, not dropped.** An absence explains nothing
  to whoever is wondering where a boat went, and the office needs the list to
  work from — take a deposit, get it signed, and the unit moves onto the
  haul-out list. That page is headed for the office, carries no timing and no
  tick boxes. Unfinished quotes land here too, marked as such.
- **The rule is printed on the sheet itself**, in a box above the table. The
  person holding it at the harbor is the person it has to reach.
- The quote-side answer to all of this is the **Ask them to sign** email —
  above, and `docs/ref/EMAILS.md`.


## Winter quotes with a service tracker QR

Chris, Oct 2026: *"make a way for me to print winter quotes from the winter
storage admin page with a QR code the service tracker can scan to pull up the
corresponding winter work job."*

**Print winter quotes** on the storage card opens a small panel: which quotes
(**On the Winter work list** — pulled, dropped off, or stored with
winterization pending, the same rule as `trackerUnitOf_`; **This view**, when
a deposit/notes tab is showing; or **Every storage quote**) and which storage
area. Leads are never included. On an opened quote, **Shop copy + QR** does the
same for that one quote; the plain **Print quote** button is unchanged and
stays the customer's copy.

- **Same quote, one strip added.** Each page is the `quoteHtml` the Print
  button and the filed PDF use, with a dashed *Shop copy · not for the
  customer* strip on top: the QR, the quote number, customer, unit and storage
  area.
- **The QR is `https://questws.github.io/servicetracker/m/?w=<quote #>`**
  (`trackerQrUrl_`). The tracker's scanner reads it (*Scan work order*), and
  a phone's own camera opens the mechanic app straight on that boat's
  **Winter work**. That address belongs to the tracker and is on paper now —
  its `SITE_URL` and `m/` path must not move. A boat not yet pulled or dropped
  off is not on the tracker's list; scanned early, the app says so, and the
  same paper works once it comes in.
- **No new server call, no Apps Script deploy.** One `quoteHtml` per quote,
  three at a time, with progress in the print tab. A quote that fails is
  listed at the top of the tab (screen only) and the rest still print.
- **The QR is drawn in the browser as SVG** by `qrSvg_`, from
  `admin/qrcode.min.mjs` — the same qrcode build the tracker vendors, copied
  rather than fetched from a CDN so the console has no outside dependency.
  Vector, so it scans off any printer.

## Haul-out list

`printHaulOut()` on the storage card — one sheet across every storage area, not
one per building, because haul-out order does not stop at a building line.
Sorted ready-now → stated dates ascending → will call → not answered, and it
carries what the crew needs standing at the harbor: customer, unit + dims, storage, trailer or not,
slip, key location, requested timing and any note. Sorting uses the stored ISO
date; printing uses `haulDate_()`, which passes anything non-ISO through rather
than printing "Invalid Date" on a sheet somebody is holding.
- **Email previews render by writing into the frame, not `srcdoc`.** The frame
  is `sandbox="allow-same-origin"` and deliberately **not** `allow-scripts`, so
  a rendered email stays inert. `srcdoc` under a fully-restrictive sandbox works
  in Chrome and comes up **blank on iOS Safari** — which is what staff use,
  so every email preview was broken for the person who most needs it while every
  desktop test passed. `pvRender()` is the single path for both the per-quote
  preview and the send-to-all sample, and it reports a failure rather than
  showing an empty box. `verify.sh` pins the sandbox value both ways.
- **Staff can re-measure after a deposit.** The workflow is quote → deposit →
  boat pulled → measured → re-billed. The payment lock belongs to the *customer*
  save path only, where it stops a stale browser tab overwriting a paid invoice;
  `verify.sh` fails if it spreads to `adminDimsApply` / `adminDimsPreview`.
- **Money and customer email are menu/console-only.** Never hand-edit cells —
  it desyncs the payload, PDF, and totals.
- **Key location & HHO address:** required for boat/jetski/golf (keys) and
  golf (HHO street address). $500 tow/start fee warning for boats/jetskis;
  golf carts **cannot be picked up without keys at all**.


## Where a written row goes

Every path that adds a row to a quote tab finds the bottom the same way —
`sh.getLastRow() + 1` — and the importer is the one that did not. It reserved
its row with `sh.appendRow(new Array(HEADERS.length).fill(''))` and then read
`sh.getLastRow()`, which looks like "reserve a row and take its number" and is
not: **a row of empty strings is a row of empty cells**, so the data region
never grew and `getLastRow()` still pointed at the last row with something in
it. Every imported quote was written on top of that row.

- On a tab that already had quotes, it landed on the **most recent quote and
  destroyed it**. In a batch each import ate the one before it, so a morning of
  imports left one row behind and no sign of the rest.
- On an empty tab — Golf Cart, E-bike — it landed on the **header row**, where
  nothing can find it: every scan in this system starts at row 2, and
  `takenQuoteNos_` stops recognising a tab as a quote tab at all once its
  header is gone, so that quote's number could be handed out again.

The console said *"Imported as QW-26-3445 on Golf Cart"* in both cases, because
nothing had checked. Four rules came out of it:

- **`nextQuoteRow_(sh)` is how an appended row is chosen**, and it *throws*
  rather than return a row that already holds a quote. A write that cannot go
  where we think it goes is an error, never a silent overwrite.
- **An import reads the row back before reporting success** — with
  `findQuoteRow_`, the same row-2-down scan the console will use to find it
  afterwards, so a quote written where nothing can see it still fails.
- **`rescueClobberedHeader_` repairs a tab instead of skipping it.** A quote
  stranded in row 1 is moved to the bottom and the header put back. It acts
  only when column 3 of row 1 already reads as a full quote number: every tab
  in the spreadsheet is offered to it, and writing `HEADERS` across the
  Activity Log would be a worse bug than the one it fixes. The customer save
  path calls it too — that path rewrites a stale header row, which on such a
  tab would have finished what the import started.
- **The sweep runs at the top of every import** (`rescueAllQuoteTabs_`), so the
  quotes already lost come back by carrying on with the batch rather than
  waiting for anybody to open the script editor. `repairImportedRows()` does
  the same across every tab from the editor and reports what it found,
  duplicate quote numbers included. `importAudit()` runs that repair and then
  reconciles every `IMPORTED …` line in the Activity Log against what is
  findable on the sheet, so the quotes overwritten before the fix are a list
  rather than a hunt. Nothing about those customers is lost — the old
  per-customer sheet is still on Drive and the PDF that import filed is still
  in the season folder; it is the row that went, so re-importing is the whole
  of the fix.

`tools/check-import-write.js` executes all of it against a sheet fake with Apps
Script's real behaviour — an empty string is not content, `appendRow` writes
below the last row that is — because the premise is the part a grep cannot
hold down.

## The Service Desk — one search over both consoles

`questws.github.io/desk/` (repo `QuestWS/questws.github.io`) is a search page
for a customer on the phone: one box, and it asks this console's `search` and
the service tracker's `listJobs` in parallel, then draws the hits grouped by
person (shared phone, email, or name). It writes nothing; a hit opens in its
own console — here at `admin/?q=<quote #>` (`openLinked_`, which waits for the
PIN if nobody is signed in and then takes itself off the address).

- **Each side keeps its own sign-in.** The winter half is the staff member's
  own PIN session with its permissions; the tracker half is the portal
  password. The pages share the `questws.github.io` origin, so a sign-in on
  either page is a sign-in on both.
- **So this console signs out by removing its own keys** (`qwtok`, `qwme`,
  `qwready` — `clearSession_`), **never `localStorage.clear()`**, which wiped
  the service tracker's session along with it.
- **What a search matches** (`searchMatcher_`): every word typed, in any order,
  somewhere in first name, last name, email, quote number or year/make/model;
  a query of only digits and phone punctuation is matched on the phone's
  digits. All of it is inside columns 1..DIMS, so it costs no extra read. The
  console sends a full `QW-…` number to the quote lookup and everything else to
  the search. **Three to six bare digits are tried as the end of a quote number
  first** — `1255` opens `QW-26-1255`, and two seasons sharing the digits give
  a pick, so the year is never guessed — and only when no quote ends that way
  are they matched against phones. A quote-number hit drops the phone hits, so
  a phone that happens to contain the digits cannot turn one answer into a
  picker. The customer page's *load my quote* box takes the same last digits
  (with the last name), resolved on the server by `resolveShortQn_`.
- **The winter `/exec` URL is written into that page** — the sixth place in
  CLAUDE.md §1. The tracker's is imported from its own `assets/lib/config.js`.
