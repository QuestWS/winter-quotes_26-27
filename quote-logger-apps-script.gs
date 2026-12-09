/************************************************************************
 * QUEST WATERSPORTS — WINTER QUOTE LOGGER + PDF ARCHIVE
 * Google Apps Script web app. Receives quotes from the quote-builder page,
 * then:
 *   1. Generates a PDF of the quote and saves it to Google Drive
 *   2. Logs the quote to this spreadsheet (one tab per storage location)
 *      with a link to the PDF
 *   3. Emails service@questwatersports.com with the details + PDF link
 *
 * ══════════════════════════════════════════════════════════════════════
 *  ACCOUNT SEPARATION — READ BEFORE DEPLOYING
 *  This is a QUEST WATERSPORTS business system. Deploy it ONLY under a
 *  Google account owned by Quest Watersports (e.g. a Quest Workspace
 *  account or a Quest-owned Gmail). The spreadsheet, the Drive folder,
 *  the Apps Script project, and the web-app deployment all live in
 *  whichever account clicks "Deploy" — so that account must be Quest's.
 *  Do NOT deploy from, or store any of this in, any personal account or
 *  any account used by other projects. Zero shared infrastructure.
 * ══════════════════════════════════════════════════════════════════════
 *
 * ── SETUP (one time, ~5 minutes, signed into the QUEST Google account) ─
 * 1. Create a new Google Sheet (e.g. "Winter Quotes 2025-26").
 * 2. Extensions → Apps Script. Delete the placeholder, paste this entire
 *    file, save.
 * 3. Deploy → New deployment → type "Web app".
 *      - Execute as: Me
 *      - Who has access: Anyone
 *    Deploy, authorize when prompted (it will ask for Sheets, Drive, and
 *    Mail permissions — that's the PDF archive and the notification
 *    email), and copy the Web app URL (ends in /exec).
 * 4. Paste that URL into INTEGRATIONS.quoteLogUrl at the top of the
 *    quote page's script. Done.
 *
 * Storage tabs (Inside, Premium Inside, Outside, No Storage, Golf Cart,
 * E-Bike) and the Drive folder are created automatically on first use.
 *
 * Repeat events for the same quote number (customer prints, then later
 * signs & pays) UPDATE the existing row and REPLACE the PDF, so each
 * quote lives once, at its latest status.
 *
 * ── ANNUAL UPDATE ─────────────────────────────────────────────────────
 * Change DRIVE_FOLDER_NAME for the new season and start a fresh sheet.
 * Season dates on the PDF come from the quote page's config automatically.
 ************************************************************************/

const NOTIFY_EMAIL = 'service@questwatersports.com';
// Also told when a customer accepts, declines or asks for a call about a
// DETAIL line (detailing, washes, bottom paint) — John prices and does them.
// Chris, Nov 2026. Copied on the office email, never the customer's.
const DETAIL_NOTIFY_EMAIL = 'john@questwatersports.com';
const DRIVE_FOLDER_NAME = 'Winter Quotes 2025-26';
// OPTIONAL: after adding a "Send mail as" alias in this Google account's
// Gmail settings (using your email host's SMTP details), put that address
// here so notifications come from a questwatersports.com address instead
// of the Gmail address. Leave '' to send from the Gmail account directly.
const FROM_ALIAS = '';
// Customer-facing email settings
const PAYMENT_URL = 'https://pay.pospluslogin.com/questws';
// Customer replies to quote emails go here (works regardless of FROM_ALIAS)
const REPLY_TO = 'service@questwatersports.com';
// Optional: public URL of the Quest logo PNG (e.g. upload Quest_wet_rect.png to
// the GitHub repo and use https://YOURUSER.github.io/winter-quotes/quest-logo.png).
// Leave '' for a text-only header in customer emails.
const LOGO_URL = 'https://raw.githubusercontent.com/QuestWS/winter-quotes_26-27/refs/heads/main/Quest%20wet%20rect.png';
// Auto-reminder: days after a quote is saved/emailed with no signature/payment
// before the customer gets one follow-up email. Run setupReminderTrigger() once
// from the editor to activate the daily check. Set REMINDER_ENABLED=false to pause.
const REMINDER_ENABLED = true;

/* ===========================================================================
   diagnoseSpeed() — run from the editor when a phone says the app is slow.
   ---------------------------------------------------------------------------
   Chris clocked Harbor Haul Out at fifty seconds for a list and longer for one
   unit (Sep 2026) on a backend whose reads were meant to be two trips. Every
   fallback in this file is silent by design, so the only way to know which
   road a request is actually on is to time the roads from inside. This times
   each one and prints the answer to the execution log; it writes nothing to
   any quote (the caches it drops rebuild themselves).

   Run: Apps Script editor → function dropdown → diagnoseSpeed → Run → View →
   Execution log. Read it top to bottom; the line that says FAILED or MISSING,
   or the number that is ten times the others, is the answer.

   IT SITS AT THE TOP OF THE FILE ON PURPOSE. The editor's dropdown lists the
   file's ~300 functions in FILE ORDER, so anything else is a scroll nobody
   finds — Chris looked for it for ten minutes. First function, first entry.
   Keep it here. */
function diagnoseSpeed() {
  const out = [];
  const lap = function (label, t) { out.push((Date.now() - t) + ' ms  ' + label); };
  let t = Date.now();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  lap('open the spreadsheet and list its ' + sheets.length + ' tabs', t);
  const hasApi = typeof Sheets !== 'undefined' && Sheets.Spreadsheets && Sheets.Spreadsheets.Values;
  out.push(hasApi ? 'Sheets advanced service: present'
                  : 'Sheets advanced service: MISSING — every read is on the per-tab road (enable it: Services + → Google Sheets API, then deploy)');
  if (hasApi) {
    t = Date.now();
    try {
      Sheets.Spreadsheets.Values.batchGet(ss.getId(), { ranges: [tabA1_(sheets[0]) + 'C1'] });
      lap('one batchGet of one cell', t);
    } catch (e) { lap('one batchGet FAILED: ' + (e.message || e) + ' — every read is on the per-tab road', t); }
  }
  t = Date.now(); sheets[0].getRange(1, 3).getValue(); lap('one single-cell read (what each old-style trip costs)', t);
  const spans = [[1, COL.DIMS], [COL.PAYLOAD, COL.PAYLOAD]];
  t = Date.now(); _tabGridsOff_ = false; quoteTabGrids_(ss, sheets, spans); lap('quoteTabGrids_ as the app gets it — route: ' + _gridsRoute_, t);
  t = Date.now(); _tabGridsOff_ = true; quoteTabGrids_(ss, sheets, spans); lap('quoteTabGrids_ forced onto per-tab reads — route: ' + _gridsRoute_, t);
  _tabGridsOff_ = false;
  invalidateStorageView_();
  t = Date.now(); const sv = storageViewBuild_(); lap('storage view, rebuilt from the sheet (reads=' + sv.reads + ', ' + JSON.stringify(sv._t) + ')', t);
  t = Date.now(); const sv2 = storageViewBuild_(); lap('storage view again, from the cache (reads=' + sv2.reads + ')', t);
  const qn = 'QW-26-1255';
  try { CacheService.getScriptCache().remove(qrowKey_(qn)); } catch (e) {}
  t = Date.now(); const c1 = findQuoteCtx_(qn); lap('find ' + qn + ' cold (how=' + (c1 && c1.how) + ')', t);
  t = Date.now(); const c2 = findQuoteCtx_(qn); lap('find ' + qn + ' again, row cache warm (how=' + (c2 && c2.how) + ')', t);
  t = Date.now(); PropertiesService.getScriptProperties().getProperty('STAFF'); lap('read the roster (what every session check pays twice)', t);
  const text = out.join('\n');
  Logger.log(text);
  return text;
}

/* ---------------------------------------------------------------------------
   THE AUTOMATIC-EMAIL PAUSE
   ---------------------------------------------------------------------------
   Exactly two emails in this system send without a human pressing anything:
   the 10-day quote reminder and the 24h lead follow-up. Both go to real
   customers, both carry money, and both invite the customer to reload a quote
   — which re-prices against whatever rates are live at that moment.

   That makes them the wrong thing to have running across a season rollover, or
   any window where the prices on the page are not the prices we mean. This is
   the switch that stops them.

   It lives in Script Properties, NOT in a constant, so it can be flipped from
   the console at the harbor without a deploy — the moment you need it is not the
   moment to be pasting code. REMINDER_ENABLED / LEAD_FOLLOWUP_ENABLED above
   still work and are the permanent, code-level off switches; this one is the
   operational one, and either being off is enough to stop a send.

   It deliberately does NOT gag the console. Staff still send invoices,
   receipts and replies by hand, each previewed and clicked — pausing those
   would stop Quest doing business. The console shows a standing banner while
   the pause is on so nobody forgets it is there. */
const AUTO_PAUSE_KEY_ = 'AUTO_EMAIL_PAUSED';
function autoPauseState_() {
  const raw = PropertiesService.getScriptProperties().getProperty(AUTO_PAUSE_KEY_);
  if (!raw) return { on: false, reason: '', by: '', at: '', resumedAt: '' };
  try {
    const p = JSON.parse(raw);
    return { on: !!p.on, reason: String(p.reason || ''), by: String(p.by || ''), at: String(p.at || ''),
             /* ISO, machine-readable, unlike `at` which is for reading. The
                clocks below are measured from it. */
             resumedAt: String(p.resumedAt || '') };
  } catch (e) {
    /* Anything unparseable is treated as PAUSED. A corrupt flag must fail
       towards sending nothing, never towards emailing five hundred people. */
    return { on: true, reason: 'unreadable pause setting — treating as paused', by: '', at: '', resumedAt: '' };
  }
}
function autoEmailsPaused_() { return autoPauseState_().on; }

/* ---------------------------------------------------------------------------
   THE CLOCKS RESTART WHEN THE PAUSE LIFTS
   ---------------------------------------------------------------------------
   Lifting the pause must not fire everything that came due while it was on.
   The case that made this a rule: the 2026-2027 rate card lands, PRICES is
   updated, `provisional` goes false, the season is re-priced and everybody is
   emailed their real quote -- and the pause comes off. Without this, the next
   9am sweep sees a few hundred quotes whose ten days elapsed weeks ago and
   sends the lot. A customer reads "here is your updated quote" and, hours
   later, "your quote is still waiting" about the same quote.

   So a pause does not hold the clock, it RESETS it: nothing automatic goes out
   until a full window has passed since the pause came off. That covers both
   halves of the problem in one rule -- a quote whose timer would have STARTED
   during the pause, and one whose timer would have EXPIRED during it.

   Deliberately global rather than per-quote. The alternative, restarting only
   the rows whose timestamp falls inside the pause window, still lets everything
   older fire on resume morning, which is the blast this exists to stop.

   Returns '' when the send may go ahead, or a sentence saying why not (which
   is what lands in the execution log). A resumedAt we cannot parse means no
   cooldown: the guard must never be the reason a real reminder stops for ever,
   and the pause itself already fails towards silence. */
function autoPauseCooldown_(windowMs) {
  const at = Date.parse(autoPauseState_().resumedAt || '');
  if (isNaN(at) || !(windowMs > 0)) return '';
  const until = at + windowMs;
  if (Date.now() >= until) return '';
  return 'automatic emails resumed ' + new Date(at).toLocaleString() +
    ', so the clock restarts from there — nothing automatic goes out before ' +
    new Date(until).toLocaleString() + '.';
}
const REMINDER_AFTER_DAYS = 10;
/* THE REMINDER COLUMN ON AN IMPORTED QUOTE.
   ---------------------------------------------------------------------------
   dailyReminderCheck sends to any quote with an email address, no payment, no
   reminder marker and a timestamp older than REMINDER_AFTER_DAYS. An imported
   quote is all four, ten days after it lands — so a batch import would, with
   nobody's finger on it, mail "Your Quest Watersports winter quote is waiting"
   to several hundred people who never built a quote.

   So an import writes HOLD into the reminder column, which stops that send the
   same way an already-sent reminder does. When a human actually emails the
   customer, releaseImportHold_ swaps it for SENT plus an ISO date, and
   dailyReminderCheck reads that date as the start of the ten days — the clock
   runs from the day we contacted them, not the day the row was created, so
   the nudge does not arrive the morning after the quote finally went out.

   ISO on the SENT marker on purpose: it is parsed, not just read. The HOLD
   marker is only ever looked at, so it carries a local date for whoever is
   scanning the column.  */
const IMPORT_HOLD_MARK = 'Imported — not yet sent ';
const IMPORT_SENT_MARK = 'Imported — sent ';
function isImportHoldMark_(v) { return String(v || '').indexOf(IMPORT_HOLD_MARK) === 0; }
function isImportSentMark_(v) { return String(v || '').indexOf(IMPORT_SENT_MARK) === 0; }
/* The send date out of a SENT marker, or null if this is not one / is corrupt.
   Unparseable must read as "no date", and the caller then leaves the quote
   alone — a broken marker must never become a reason to email somebody. */
function importSentAt_(v) {
  if (!isImportSentMark_(v)) return null;
  const t = Date.parse(String(v).slice(IMPORT_SENT_MARK.length).trim());
  return isNaN(t) ? null : t;
}
/* Called from recordEmail_, so every human send site releases the hold —
   console, sheet menu and quote page alike. It only ever rewrites the HOLD
   marker, which is what makes it safe to call from the shared recorder: a
   "Reminder sent ..." or a lead marker is left exactly as it was. */
function releaseImportHold_(sh, rowNum) {
  if (!sh || !rowNum) return;
  try {
    const cell = sh.getRange(rowNum, COL.REM);
    if (!isImportHoldMark_(cell.getValue())) return;
    cell.setValue(IMPORT_SENT_MARK + new Date().toISOString());
  } catch (e) { /* never let bookkeeping fail a send that already went out */ }
}
// Daily backup: full spreadsheet emailed as an Excel file. Run
// setupBackupTrigger() once from the editor to activate (6pm daily).
const BACKUP_EMAIL = 'chris@questwatersports.com';
// Unpaid-balance report: emailed to REPORT_EMAIL on the 1st (warning ahead of
// the mid-month fee) and 15th (fee day) of the months listed. Internal only —
// no customer emails are ever sent automatically.
const REPORT_EMAIL = 'chris@questwatersports.com';
// Public web-app URL of THIS script (same /exec address the quote page uses).
// Used for one-click buttons in customer emails. If the deployment is ever
// recreated (new URL), update this to match the page's quoteLogUrl.
const WEB_APP_URL = 'https://script.google.com/macros/s/AKfycbxv8kqGKXU_4-9TytfWzdrv-QqqmyrYLxRwd8FDfA8b47sX3NlEBNDlIwIHRuQObZbL9w/exec';
// Public URL of the CUSTOMER QUOTE PAGE (GitHub Pages). Used to build
// "pick your quote back up" links. Must end in a trailing slash.
const QUOTE_PAGE_URL = 'https://questws.github.io/winter-quotes_26-27/';
const REPORT_MONTHS = [11, 12, 1, 2, 3, 4];
// Percentages used when recalculating totals after a manual adjustment
const ADJ_CC_PCT = 3;
const ADJ_LATE_PCT = 10;

const HEADERS = [
  'Last Name','First Name','Quote #','Balance','Timestamp','Status','Unit','Phone','Email',
  'Year/Make/Model','Dimensions','Total','Deposit','Pay choice',
  'Itemized services','Quotes requested','Customer notes','Quote PDF',
  'Sign link','Reminder','Payload','Paid','Photos'
];
// Column numbers — single source of truth for every read/write below
/* ---------------------------------------------------------------------------
   LEAD CAPTURE — quotes that were started but not completed.
   The customer page logs a row the moment someone passes the contact gate, so
   an abandoned build still leaves a timestamped record (who accessed the
   pricing, and which terms version they accepted).

   These rows live on their own tab so they never mix with real storage
   locations, and they are excluded from EVERY customer-facing email sweep.
   That exclusion is the load-bearing part: dailyReminderCheck() runs on its
   own at 9am and would otherwise email a stranger — or a competitor — a
   "your quote is waiting" nudge ten days after they poked at the pricing.
   The row still moves onto a real tab by the normal duplicate sweep once the
   quote is completed, so completing a quote never leaves a second row.
   When the OFFICE completes it instead (dimension editor, payment, a send),
   leaveLeadTab_ moves it -- see there; QW-26-1651 was stranded without it.
--------------------------------------------------------------------------- */
const STARTED_TAB = 'Quote Started';
const STARTED_STATUS = 'Quote started';
function isStartedTab_(name) { return String(name) === STARTED_TAB; }
function isStartedQuote_(d) { return String((d && d.storageTab) || '') === STARTED_TAB; }

/* ---------------------------------------------------------------------------
   THE IMPORT TAB — a holding pen, not a storage area.
   ---------------------------------------------------------------------------
   Quotes carried over in bulk from last season's per-customer sheets land here
   and nowhere else, because a quote on this tab is a DRAFT: nobody has agreed
   to it, nobody has been told about it, and the price came from a file rather
   than from the customer. Chris reviews them and sends them off one at a time;
   sending is what moves a row onto its real storage tab.

   That makes "is this tab offstage?" the most load-bearing question in the
   import, and the answer has to be asked in every place a quote can reach a
   customer or the crew. The list below is the whole of it, and the reason each
   one is on it:

     dailyReminderCheck   emails customers at 9am, unattended. 145 people who
                          never asked us for a quote would get one. THIS is the
                          failure that matters; everything else is tidiness.
     bulkTargets_         the send-to-all recipient list.
     balanceReportCheck   the money report. A draft owes nothing.
     repriceScan_         the season re-price. These are already at today's
                          rates -- the engine priced them as they were read.
     adminStorageView     the storage view, Harbor Haul Out and the printed
                          haul-out sheets. The crew must not see a boat nobody
                          has agreed to store.
     signLookup_          the public scan-to-sign lookup. A draft is not a
                          signer.
     doGet (loader)       the customer's own "resume my quote". They have never
                          been given the number.
     doGet (launchpref)   the spring launch buttons, same reason.

   Staff-side lookups deliberately DO see it: adminSearch so Chris can find
   one, findQuoteCtx_ so he can open, price and send it, readQuoteRows_ so the
   nightly backup carries it. */
const IMPORT_TAB = 'Import';
const IMPORT_STATUS_ = 'Imported — not yet sent';
function isImportTab_(name) { return String(name) === IMPORT_TAB; }
/* A lead has no pricing; an import has pricing nobody agreed to. Different
   reasons, same answer, so the places that must exclude both ask once. */
function isOffstageTab_(name) { return isStartedTab_(name) || isImportTab_(name); }

const COL = { LAST:1, FIRST:2, QN:3, BAL:4, TS:5, STATUS:6, UNIT:7, PHONE:8, EMAIL:9,
  YMM:10, DIMS:11, TOTAL:12, DEP:13, PAY:14, ITEMS:15, RQ:16, NOTES:17, PDF:18,
  SIGN:19, REM:20, PAYLOAD:21, PAID:22, PHOTOS:23 };

/* ===========================================================================
   SHARED PRICING ENGINE — VERBATIM COPY. DO NOT HAND-EDIT.
   ---------------------------------------------------------------------------
   The rules below are the same ones the customer page runs. They live in
   pricing-engine.js; this is a copy, because Apps Script cannot fetch that
   file at runtime.

   To change a price or a rule: edit pricing-engine.js, run
   `node tools/sync-engine.js`, and commit both files. tools/verify.sh diffs
   the two copies and fails the build if they drift, so an edit made here
   instead is caught rather than shipped.
=========================================================================== */
// ENGINE-START
/* ============================================================================
   ANNUAL UPDATE ZONE — everything that changes year to year lives here.
============================================================================ */
const SEASON = {
  seasonLabel:      '2026–2027',
  payByDate:        'November 15, 2026',
  payByShort:       'Nov 15',
  lateChargeStart:  'Dec 1, 2026',
  storageStart:     'October 15, 2026',
  storageStartShort:'Oct 15',
  storageEnd:       'April 15, 2027',
};

const PRICES = {
  basic:  { inboard:304, io:304, outboard:187, pwc:117 },
  full:   { inboard:475, io:526, outboard:263, pwc:233 },
  dtTrans:144, dtTransom:197,
  ballast:80, waterCold:122, waterHead:252, pumpout:88, addlHeads:46, ac:116, genBasic:101, genFull:270,
  retrieveSmall:18,
  retrieveLarge:24,
  retrieveCustTrailer:208,
  outsidePerFt:19,
  insidePremNT:8.70, insidePremT:7.65, insideNT:6.60, insideT:5.55,
  golfCart:385,
  ebikeStorage:160,     // includes a tune-up
  skiDetail:175,        // flat, per ski
  wrapLaborFt:24, wrapInWaterFt:12, wrapMatSqft:0.88, wrapFlat20:350, wrapFlat24:450,
  powerwashFt:5.66, acidNarrowFt:17, acidWideFt:22, lateRetrieval:225,
  /* Impeller change stays a QUOTE_ITEMS request — boat-to-boat variance is
     too wide to price outright — but showing a baseline next to the checkbox
     gives customers something to plan around. Display only; not a priced
     line, so this number is never added into any total. */
  impellerStartingAt:225,
  /* Blocking a pontoon is a different job from blocking a deep-V on stands.
     The 2026-2027 card still prices them as one line ($194, "all boats
     w/out trailers"), so both carry it; splitting them later is a
     one-number edit here rather than a change to the engine. */
  blocking:194, blockingPontoon:194,
};
/* Jet-drive boats winterize exactly like a PWC/jetski — no drive oil, no
   gimbal ring, none of the shaft-drive steps — so this ALIASES the pwc rate
   rather than carrying a second number that could quietly drift from it at
   the next season rollover. Update pwc above and jet follows automatically. */
PRICES.basic.jet = PRICES.basic.pwc;
PRICES.full.jet = PRICES.full.pwc;

const RULES = {
  latePct:10,
  /* After the late fee: a monthly service charge from SEASON.lateChargeStart,
     never less than monthlyMin dollars. The invoice terms and the late-fee
     emails both read these, so the dollar figure in an email is the one the
     PDF's terms describe. */
  monthlyPct:2,
  monthlyMin:5,
  ccPct:3,
  depositTrailer:500,
  depositNoTrailer:1000,
  /* A pontoon on stands is the one non-trailered boat that only owes the
     smaller deposit. Everything else off a trailer owes the full 1000. */
  depositNoTrailerPontoon:500,
  wrapFlat20MaxLOA:20,
  wrapFlat24MaxLOA:24,
  acidBeamMax:8.5,
  insideBeamMaxNT:8.5,   // non-trailered boats over this beam: no regular inside storage
  /* Heritage Harbor slipholder discount, by services total: [at least, $ off].
     Highest tier that fits wins; under the lowest tier there is no discount.
     The customer never sees this table or any amount from it — the quote
     page only asks whether they are a slipholder and which slip. Staff
     approve the suggested figure in the console (hhoDiscountLine below). */
  hhoTiers:[[4000,200],[3000,150],[2000,100],[1000,50],[500,25]],
  retrieveSmallMaxLOA:36,
};

/* ----------------------------------------------------------------------------
   PROVISIONAL PRICING — the one switch that turns every estimate disclaimer
   on, and off again.
   ----------------------------------------------------------------------------
   Whenever PRICES has to hold last season's numbers because the next rate
   card is not published yet, every quote we hand out is an ESTIMATE: a deposit
   reserves a storage space and a place in the retrieval order, it does not
   hold a price. While `provisional` is true, the banner on the quote page,
   the wording on the pay step, the live ticket, the PDF and every customer
   email say exactly that — all of them from `pricingNotice()` and
   `lockinCopy()` below, so there is one wording rather than six copies that
   drift apart.

   AT THE ROLLOVER: update PRICES, then set `provisional:false`. That single
   edit removes every disclaimer from page, PDF and email at once and puts the
   ordinary lock-in wording back — there is nothing else to go find.
   `tools/check-pricing-notice.js` proves both halves: the disclaimer is on
   every surface while the flag is true, and gone from all of them when it is
   false.
---------------------------------------------------------------------------- */
const PRICING = {
  provisional: false,
  ratesLabel:  '2026–2027',   // the season the numbers in PRICES came from
  nextLabel:   '2027–2028',   // the season they are being updated to
};

/* ----------------------------------------------------------------------------
   SYNCHRONY FINANCING — Synchrony Sport, and the admin fee per term.
   ----------------------------------------------------------------------------
   Chris, Nov 2026: customers apply and pay with Synchrony from the email, and
   the term they pick carries an ADMIN FEE (that is the approved name — never
   "processing fee" or "surcharge" on anything a customer sees).

   The fee is GROSSED UP, not added on: the total is amount / (1 - pct), so
   when Synchrony takes its percentage off the top Quest is left with the true
   amount. $1,000 at 12 months (4.25%) is $1,044.39, not $1,042.50.
   tools/check-finance.js holds every row of Chris's table to the cent.

   `applyUrl` is Quest's Synchrony Sport apply link (Business Center). Empty it
   and every finance button disappears — page and email — the way an empty
   SIGNING.webFormUrl turns off signing. `disclosure` sits under every list of
   terms: deferred-interest offers have to say what happens if the balance is
   not paid in time. Replace it with Synchrony's own approved wording if they
   give you some. Terms change here, once, for the page AND the server. */
const FINANCING = {
  applyUrl: 'https://www.synchrony.com/mmc/GP179454200?sitecode=ac0qr00e1',
  feeLabel: 'Admin fee',
  terms: [
    { key:'syf6',  months:6,  plan:'Deferred interest',     pct:1.50 },
    { key:'syf9',  months:9,  plan:'Deferred interest',     pct:2.95 },
    { key:'syf12', months:12, plan:'Deferred interest',     pct:4.25 },
    { key:'syf18', months:18, plan:'Deferred interest',     pct:6.40 },
    { key:'syf24', months:24, plan:'Deferred interest',     pct:8.75 },
    /* interest:true — Synchrony charges 9.99% from the purchase date.
       paymentPct is Synchrony's OWN fixed-payment rule for this promotion,
       from its "Important Promotional Information" disclosure (184-303-00,
       Rev. 7/2025, DI/Fixed/Reduced APR 9.99%): "on 36 month promotion –
       3.2262% of amount … The fixed monthly payment will be rounded up to the
       next highest whole dollar." (The factor is exactly 9.99% amortized over
       36 months; tools/check-finance.js holds all six published factors to
       that.) So this plan's monthly figure is the real Synchrony payment,
       interest included — not an estimate. */
    { key:'syf36', months:36, plan:'Fixed 9.99% interest',  pct:4.90, interest:true, paymentPct:3.2262 },
  ],
  /* Under the plans, explaining the monthly figure (Chris, Nov 2026: "take
     the total with the fee added and divide it by the total number of months
     so that customers know what they'd be spending with even monthly
     payments"). */
  monthlyNote: 'Monthly amounts on the deferred-interest plans are your total divided evenly over the plan. ' +
    'Synchrony\'s minimum payment may be lower, but paying evenly is what clears a deferred-interest plan before any ' +
    'interest is charged. The 36-month plan shows Synchrony\'s fixed monthly payment, which includes the 9.99% interest.',
  disclosure: 'Subject to credit approval by Synchrony Bank. Deferred interest: if the purchase is not ' +
    'paid in full within the promotional period, interest is charged from the purchase date. ' +
    'Minimum monthly payments required. The admin fee is added to your balance and financed with it.',
  /* The customer's written OK for Quest to run the charge — shown above the
     tick box, and stored word for word with what they ticked. {amount} and
     {plan} are filled in from financeQuote. */
  authText: 'I authorize Quest Watersports to charge {amount} to my Synchrony account on the {plan} plan. ' +
    'I understand this includes the admin fee shown, and that I will sign the Synchrony rate disclosure ' +
    'in person on my next visit.',
  /* Driver's license STATE and EXPIRATION — Synchrony asks for them to
     verify a card-not-present sale (Chris, Nov 2026). Never the license
     number: we take only what the Business Center asks for. The page's
     dropdown and the server's check both read this list. */
  idStates: 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '),
  /* The rate disclosure as an Adobe Sign web form — a digital copy on file
     until they sign in person. Empty hides the button everywhere, the way an
     empty SIGNING.webFormUrl does. The field names must match the form's
     fields EXACTLY (they pre-fill from the link; a mismatch is silently
     blank, as with the agreement — docs/adobe-webform-field-map.md). */
  disclosureForm: {
    url: '',
    fields: { quoteNo: 'Quote_Number', plan: 'Finance_Plan', amount: 'Finance_Amount' },
  },
};
/* One term, priced for `amount` (what is still owed). null for an unknown key
   or nothing to finance — callers must treat null as "no such option". */
function financeQuote(amount, key){
  const t = FINANCING.terms.filter(function(x){ return x.key === key; })[0];
  const base = Math.round(Number(amount || 0) * 100) / 100;
  if (!t || !(base > 0)) return null;
  const total = Math.round(base / (1 - t.pct / 100) * 100) / 100;
  /* Even monthly payments: the total over the months, rounded UP to the cent
     so the advertised payments always cover the total ($3,121.52 / 6 is
     $520.2533 — $520.26, never $520.25 x 6 = 2 cents short). On the
     interest-bearing plan it is the before-interest figure (`interest`). */
  let monthly = Math.ceil(Math.round(total * 100) / t.months) / 100;
  /* A plan with Synchrony's own payment rule: paymentPct of the amount
     charged, rounded UP to the next whole dollar (their words). The tiny
     epsilon keeps an exact whole-dollar result from being bumped by float
     noise. That payment includes the interest. */
  if (t.paymentPct) monthly = Math.ceil(total * t.paymentPct / 100 - 1e-9);
  return { key: t.key, months: t.months, plan: t.plan, pct: t.pct,
           label: t.months + ' months — ' + t.plan,
           base: base, fee: Math.round((total - base) * 100) / 100, total: total,
           monthly: monthly, interest: !!t.interest,
           /* true when `monthly` already includes the interest (Synchrony's
              fixed payment); false when it is a plain even split. */
           withInterest: !!(t.interest && t.paymentPct) };
}
/* The authorization sentence for one priced plan. */
function financeAuthText(q){
  if (!q) return '';
  return FINANCING.authText.replace('{amount}', '$' + Number(q.total).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','))
    .replace('{plan}', q.months + '-month ' + String(q.plan).toLowerCase());
}
/* The disclosure web form, pre-filled from the link like the agreement is. */
function financeDisclosureUrl(o){
  const f = FINANCING.disclosureForm || {};
  const base = String(f.url || '').trim().split('#')[0];
  const qn = String((o && o.quoteNo) || '').trim();
  if (!base || !qn) return '';
  const pair = (k, v) => encodeURIComponent(k) + '=' + encodeURIComponent(v);
  const parts = [pair(f.fields.quoteNo, qn)];
  if (o.plan) parts.push(pair(f.fields.plan, o.plan));
  if (o.amount) parts.push(pair(f.fields.amount, Number(o.amount).toFixed(2)));
  return base + '#' + parts.join('&');
}
function financeOptions(amount){
  return FINANCING.terms.map(function(t){ return financeQuote(amount, t.key); }).filter(Boolean);
}

/* ----------------------------------------------------------------------------
   ADOBE SIGN WEB FORM — the signing hand-off.
   ----------------------------------------------------------------------------
   `webFormUrl` is the published web form URL. Empty it and the quote page
   falls back to the "signing almost here" placeholder and no email carries a
   sign button — so this one string is the on switch for the whole signing
   step, page AND email, and the kill switch if the form ever has a bad day.

   It lives in the engine rather than in the page's INTEGRATIONS block because
   BOTH sides build the link: the page for the customer sitting in front of it,
   the server for the sign button in every email it sends. Two copies would
   drift the moment Adobe re-publishes the form under a new wid.

   `fields` maps what we know to the FIELD NAMES ON THE ADOBE FORM. Each key
   here must match the field's name in the Acrobat Sign authoring tool exactly,
   character for character and case for case, and that field must have
   "Default value may come from URL" checked in its properties. A name that
   does not match is not an error — Adobe silently leaves the field blank — so
   a renamed field fails quietly and forever. Test one live link after any
   change here. Full setup steps and the current field list:
   docs/adobe-webform-field-map.md.

   Adding a third pre-filled field later is one line in `fields` and one line
   in signUrlFor below — only text fields work this way; checkboxes and
   dropdowns need separate handling.
---------------------------------------------------------------------------- */
const SIGNING = {
  webFormUrl: 'https://na3.documents.adobe.com/public/esignWidget?wid=CBFCIBAA3AAABLblqZhD_H9Z6wlwlhi9HgnMlxUkxv9O4Da6Wup4QyROF6Ev-0BGnkrRVBxCtC9Y642eshIU*',
  /* THE NAMES ON THE ADOBE FORM, character for character and case for case.
     Underscores, no spaces — which is what Adobe recommends and what the live
     form uses. Rename one side without the other and nothing errors: Adobe
     just leaves the field blank, on every contract, until somebody notices.
     tools/check-sign-link.js holds these to the table in
     docs/adobe-webform-field-map.md, but nothing here can see the Adobe side,
     so a live test link is the only real check after a rename. */
  fields: {
    quoteNo: 'Quote_Number',
    slipNo:  'Slip_Number',
  },
  /* THE STEP AFTER SIGNING. Adobe does not count a signature until the signer
     clicks the link in the "Please confirm your signature" email it sends
     straight afterwards -- and its own last screen ("Just one more step") is
     easy to read as "done". Customers have stopped there, and an unconfirmed
     signature is not a contract. Every surface that sends somebody to sign
     (quote page, scan-to-sign page, every email with a sign button) says this
     one thing in these words, so it is worded once, here. `action` is the
     link's label in Adobe's email, and the surfaces bold it. */
  confirm: {
    headline: 'Signing isn\'t finished until you confirm your email',
    body:     'Right after you sign, Adobe emails you a message titled \u201cPlease confirm your signature.\u201d ' +
              'Open it and click the link inside. Until you do, your signature is not official and we do not have your agreement. ' +
              'Nothing arrived? Check your junk or spam folder \u2014 it comes from Adobe Sign.',
    action:   'Confirm my email address',
  },
};
/* ========================= END ANNUAL UPDATE ZONE ========================= */

/* The estimate disclaimer itself, in one place. Returns null — not an empty
   string — once pricing is current, so a caller that forgets to check renders
   nothing rather than an empty box, and the guard can assert on it.
     heading/body : the page banner
     short        : the one-paragraph version for the ticket, the PDF and email
   Phrased so it reads correctly on a quote and on an invoice, since the same
   text rides both. */
function pricingNotice(){
  if(!PRICING.provisional) return null;
  const r = PRICING.ratesLabel, n = PRICING.nextLabel;
  return {
    heading: 'Heads up — these prices are ' + r + ' estimates',
    body: 'Our ' + n + ' winter rates are not published yet, so every price shown here uses last season\'s ' +
          r + ' rates and is an estimate. A deposit reserves your storage space and your place in the ' +
          'retrieval order — it does not lock in the prices shown. We expect ' + n + ' pricing very soon; ' +
          'your quote will be updated to those rates and we will send you the new total. ' +
          'Questions? Call us at (815) 433-2200.',
    short: 'Estimate only — priced at ' + r + ' rates. ' + n + ' rates are not published yet. A deposit ' +
           'reserves your storage space and your place in the retrieval order, but does not lock in the prices ' +
           'shown. Totals will be updated to ' + n + ' rates as soon as they are released.'
  };
}

/* The one sentence in the fine print that says whether paying holds a price.
   It is the heart of what a customer is being asked to trust, so it is built
   here rather than written out once on the page and again in the PDF. Takes
   the quote's own pay-by date when it has one, so an old quote keeps the date
   it was quoted under. */
function pricesValidSentence(payBy){
  const by = payBy || SEASON.payByDate;
  return PRICING.provisional
    ? 'Settling in full by ' + by + ' by cash, check, debit card, Zelle, or ACH avoids the card fee, but does not hold the prices shown: they are ' +
      PRICING.ratesLabel + ' estimates and will be updated to ' + PRICING.nextLabel + ' rates.'
    : 'Prices shown are valid when balances are settled in full by ' + by + ' by cash, check, debit card, Zelle, or ACH.';
}

/* Every balance owed says WHEN it is due (Chris, Nov 2026: "any reference to
   a balance owed needs a due date on it" — customers said they never got
   another bill). One wording for the page, the PDF and every email.
   o: { noStorage, dueToday, payBy (long date), payByShort, now, lateSignup }.
   Once the pay-by day is over it reads "was due", never a bare "Balance" --
   unless staff marked the quote a late sign-up (manual.lateSignup): someone
   who only just inquired, or whom Quest had not reached yet, is not late, and
   "was due" would tell them they were (Chris, Nov 2026). Then it is due now. */
function balanceDueLabel(o){
  o = o || {};
  if (o.noStorage) return 'Balance due when the work is completed';
  if (o.dueToday) return 'Balance due now';
  const short = o.payByShort || SEASON.payByShort;
  const pb = new Date(String(o.payBy || SEASON.payByDate));
  const t = o.now ? new Date(o.now).getTime() : Date.now();
  const past = !isNaN(pb.getTime()) && t >= new Date(pb.getFullYear(), pb.getMonth(), pb.getDate() + 1).getTime();
  if (past && o.lateSignup) return 'Balance due now';
  return past ? 'Balance (was due ' + short + ')' : 'Balance due by ' + short;
}

/* Every phrase that promises a customer something is being locked in. While
   pricing is provisional a deposit buys a SPACE, not a price, and each of
   these says so; flipping the flag restores the ordinary wording. Page, PDF
   and email all read their copy from here — nothing hardcodes "lock in"
   ahead of a price we cannot yet honour. */
function lockinCopy(){
  const p = PRICING.provisional, n = PRICING.nextLabel;
  return {
    signHeading:   p ? 'Sign & reserve your spot' : 'Sign & lock it in',
    depositRow:    p ? 'Deposit due today to reserve your spot' : 'Deposit due today to lock in',
    depositEmail:  p ? 'Deposit to reserve your spot' : 'Deposit to lock in your spot',
    depositOptSub: p ? 'Reserves your storage space and retrieval window · balance due by ' + SEASON.payByShort + ', at ' + n + ' rates'
                     : 'Locks in your selections and retrieval window · balance due by ' + SEASON.payByShort,
    fullOptSub:    p ? 'Nothing further due — unless ' + n + ' rates change your total, and we will tell you if they do'
                     : 'Done and dusted — nothing due later',
    signPlaceholder: p ? 'pay your deposit online below to reserve your spot'
                       : 'pay your deposit online below to lock in your spot',
    reservedNote:  p ? ' Your deposit holds that spot at whatever the ' + n + ' rate turns out to be — it is not a price lock.'
                     : ''
  };
}

/* ============ PER-QUOTE PRICING EXCEPTIONS ============
   One-off negotiated rates for a specific customer, keyed by quote number.
   Deliberately kept OUTSIDE the Annual Update Zone above: a season-wide rate
   rollover only ever edits that block, so an entry here survives untouched
   through any future update to everyone else's pricing — exactly the point.
   Read ONLY by rateOverride_ below; nothing else ever consults this table,
   so a quote not listed here can never be affected by one that is.
   Remove an entry the moment its exception no longer applies. */
const QUOTE_RATE_OVERRIDES = {
  'QW-26-1991': { insideNT: 6.74 }   // negotiated inside/non-trailer rate — Sep 2026
};

/* The other half of that same one-off: QW-26-1991 is signed, paid in full and
   its price was agreed. It is FIRM through the season below and re-prices
   normally at the next rollover.

   THIS IS ONE CUSTOMER, NOT A RULE. She was leaving for a competitor if we
   could not lock her in, so we locked her in. Nobody else is exempt from a
   pricing update — deposit, signature or neither. It is deliberately a single
   quote number rather than a table, so adding a second customer takes a
   change of shape and a conversation, not just another line.

   It is here, beside the rate override, because both halves are the same
   concession: whoever removes one should be looking straight at the other.

   Why it is needed at all: the override above pins ONE rate. A season
   re-price would still move her winterizing, shrinkwrap, retrieval and wash
   onto the new card, and on a paid-in-full quote that takes the balance off
   zero and bills her for a price we already settled. */
const FIRM_QUOTE_NO = 'QW-26-1991';
const FIRM_QUOTE_THROUGH = '2026-2027';
/* Season labels carry an EN DASH and the line above is hyphenated, so both
   sides are normalised — a missed match here silently does nothing, which is
   the only failure mode that costs anybody money. Labels sort correctly as
   text ('2026-2027' < '2027-2028'), so "not past it yet" is a plain compare. */
function priceIsFirm_(quoteNo, ratesLabel){
  if (String(quoteNo || '') !== FIRM_QUOTE_NO) return false;
  const now = String(ratesLabel || '').replace(/[\u2012-\u2015\u2212]/g, '-').trim();
  return !!now && now <= FIRM_QUOTE_THROUGH;
}
/* Returns the override for this exact quote + rate key, or null if this quote
   has none — callers fall back to the normal PRICES value on null. */
function rateOverride_(s, key){
  const o = QUOTE_RATE_OVERRIDES[s && s.quoteNo];
  return (o && o[key] != null) ? o[key] : null;
}

const LEVEL_DESC = {
  basic:'Drain water, run on anti-freeze, drain & fog, disconnect batteries.',
  full: 'Everything in Basic, plus (as applicable): engine oil & filter change, drive oil change, gimbal ring torque check, fuel conditioner, and 1 fuel filter.',
  fullPwc:'Everything in Basic, plus (as applicable): engine oil & filter change, fuel conditioner. Fuel filter not included for PWC.',
  /* Standalone versions for the quote sheet / PDF — must make sense a year
     later with no Basic line to compare against */
  fullQuote:'Drain water, run on anti-freeze, drain & fog, disconnect batteries, plus (as applicable): engine oil & filter change, drive oil change, gimbal ring torque check, fuel conditioner, and 1 fuel filter.',
  fullPwcQuote:'Drain water, run on anti-freeze, drain & fog, disconnect batteries, plus (as applicable): engine oil & filter change and fuel conditioner. Fuel filter not included for PWC.'
};

const BOAT_ENGINES = [
  {id:'inboard',  name:'Inboard'},
  {id:'io',       name:'Inboard/Outboard (sterndrive)'},
  {id:'outboard', name:'Outboard', sub:'Basic includes drive oil change · Full subject to oil volume adjustment'},
  /* Some boats run a jet drive instead of a prop — same winterizing steps as
     a PWC/jetski, not a shaft-drive or sterndrive boat, so likePwc points the
     price lookup and the description text at the pwc rate/text (aliased
     above) instead of the boat-engine text, which lists steps a jet drive
     doesn't have (drive oil, gimbal ring). */
  {id:'jet', name:'Jet Drive', likePwc:true, sub:'Priced and winterized the same as PWC / Jetski'}
];

const QUOTE_ITEMS = [
  ['bottomTouch','Bottom paint touch-up'],
  ['bottomStrip','Strip bottom paint & reapply'],
  ['propRefurb','Propeller refurbishment'],
  ['extDetail','Exterior detail'],
  ['washWax','Wash & wax'],
  ['intDetail','Interior detail'],
  ['intWipe','Interior wipe-down'],
  /* Quoted rather than priced for now. If it settles at a set cost, move it
     into PRICES and add a normal line — the state key stays the same, so
     quotes already carrying the request keep working. */
  ['impeller','Impeller change']
];

/* ----------------------------------------------------------------------------
   THE SERVICE MENU — what staff can add to, or take off, a quote from the
   console without re-opening the customer's builder.
   ----------------------------------------------------------------------------
   Every entry is keyed by the SAME state key the customer page's own control
   writes, so a service staff add here is indistinguishable to the engine from
   one the customer ticked: it prices from PRICES, follows a re-measure, and
   re-prices at next season's rates like everything else. That is the whole
   point — a service typed into the Adjustment card is a frozen dollar figure
   that never follows the rate card, and it is why this list exists.

   The console never writes these into d.state (the customer's own answers).
   They ride the manual journal as `manual.services`, the same overlay a
   re-measure and a penalty use — effectiveState_ in the .gs applies it.

     key     : the engine state key
     kind    : 'flag'  — on or off
               'count' — a whole number (0 turns it off)
               'choice'— one of `options` ([value, label])
     units   : the unit types that can carry it (golf carts and e-bikes are
               one flat line each, so nothing here applies to them)
     needs   : another key that has to be on for this one to price at all
     price   : a flat PRICES key, shown as a hint beside the control
     perFt   : a per-foot PRICES key, shown as "$x / ft"
     request : a QUOTE_ITEMS entry — adding it opens a quote request for staff
               to price, exactly as the customer ticking it would

   Motors, service level, dimensions, trailer and storage are deliberately NOT
   here: they are one bound control group on the console's unit-details card
   (sanitizeEngines_), and the penalties (pumpout, late retrieval) have their
   own card because they are charges the customer is never offered. */
const SERVICE_MENU = [
  { key:'dtTrans',   label:'Transmission or V-drive',          kind:'count',  units:['boat'], group:'Drive train',   price:'dtTrans' },
  { key:'dtTransom', label:'I/O transom service',              kind:'count',  units:['boat'], group:'Drive train',   price:'dtTransom' },
  { key:'ballast',   label:'Ballast drain (tanks)',            kind:'count',  units:['boat'], group:'Water systems', price:'ballast' },
  { key:'waterCold', label:'Water system — cold only',    kind:'flag',   units:['boat'], group:'Water systems', price:'waterCold' },
  { key:'waterHead', label:'Water system incl. 1 head',        kind:'flag',   units:['boat'], group:'Water systems', price:'waterHead' },
  { key:'addlHeads', label:'Additional heads',                 kind:'count',  units:['boat'], group:'Water systems', price:'addlHeads', needs:'waterHead' },
  { key:'ac',        label:'Air conditioning (up to 2 units)', kind:'flag',   units:['boat'], group:'Water systems', price:'ac' },
  { key:'genBasic',  label:'Generator — basic',           kind:'flag',   units:['boat'], group:'Water systems', price:'genBasic' },
  { key:'genFull',   label:'Generator — oil & filter',    kind:'flag',   units:['boat'], group:'Water systems', price:'genFull' },
  { key:'retrieval', label:'Retrieval',                        kind:'choice', units:['boat'], group:'Retrieval',
    options:[['none','None — customer drops off & picks up'],
             ['quest','Quest retrieves, sets & relaunches (no trailer)'],
             ['custTrailer','Retrieve & relaunch on the customer\'s trailer']],
    note:'Priced only for outside or no storage — inside storage already includes it.' },
  { key:'wrap',      label:'Shrinkwrap',                       kind:'flag',   units:['boat'], group:'Shrinkwrap' },
  { key:'inWater',   label:'Wrapped while in-water',           kind:'flag',   units:['boat'], group:'Shrinkwrap',    perFt:'wrapInWaterFt', needs:'wrap' },
  { key:'powerwash', label:'Powerwash hull',                   kind:'flag',   units:['boat'], group:'Washing',       perFt:'powerwashFt',
    note:'Not charged while acid wash is on — acid wash replaces it.' },
  { key:'acidWash',  label:'Acid wash hull',                   kind:'flag',   units:['boat'], group:'Washing',       perFt:'acidNarrowFt' },
  { key:'skiDetail', label:'Jetski detail (per ski)',          kind:'count',  units:['jetski'], group:'Detailing',   price:'skiDetail' }
].concat(QUOTE_ITEMS.map(function(p){
  return { key:p[0], label:p[1], kind:'flag', units:['boat'], group:'Quoted on request', request:true };
}));

/* Money formatter for the `calc` recipe strings. Deliberately NOT
   toLocaleString: Apps Script's Intl support is less predictable than the
   browser's, and calc strings are compared byte-for-byte by the drift alarm.
   Verified identical to the page's old formatter across every rate in use. */
function fmtMoney_(n){ return '$'+Number(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g,','); }

/* Feet and inches, everywhere a dimension is shown. Nobody measures a boat in
   decimal feet — they read 30 ft 6 in off a tape — so the page collects it that
   way and every downstream surface prints it that way. The engine still
   CALCULATES in decimal feet, because that is what the per-foot and per-sqft
   rates multiply; this is a display and input concern only.

   Rounds to the nearest inch, and rolls 12" up to the next foot so nothing
   ever reads 29' 12". Anything unparseable comes back as-is rather than
   becoming 0' 0" — a dimension we cannot read must look wrong, not look like
   a very small boat. */
function fmtFtIn(v){
  if(v===''||v===null||v===undefined) return '';
  const n=Number(v);
  if(!isFinite(n)) return String(v);
  const neg=n<0, a=Math.abs(n);
  let ft=Math.floor(a), inch=Math.round((a-ft)*12);
  if(inch===12){ ft+=1; inch=0; }
  return (neg?'-':'')+ft+"'"+(inch?' '+inch+'"':'');
}

/* The inverse, for the page's two-box input. Kept beside fmtFtIn so the pair
   can never disagree about what a foot is. */
function ftInToDecimal(ft,inch){
  const f=Number(ft)||0, i=Number(inch)||0;
  const v=f+(i/12);
  return v ? Math.round(v*1000)/1000 : 0;
}

/* The deposit rule. Lived only on the customer page, which was fine while it
   was one ternary; with the pontoon carve-out it is a rule, and a rule both
   sides may need to state belongs here. Returns the BASE — callers still cap
   it at the quote total, since a deposit larger than the bill is nonsense. */
function depositBaseFor(s){
  /* No storage purchased means nothing is being locked in for the season —
     there is no deposit-now/balance-later split, the whole total comes due
     when the work itself is finished. A sentinel far above any real total
     makes the caller's Math.min(base,total) always resolve to the CURRENT
     total, so it stays correct even after a later edit changes that total;
     a frozen dollar amount would stop matching the moment the total moved. */
  if(s.storage==='none') return Number.MAX_SAFE_INTEGER;
  if(s.unit!=='boat') return RULES.depositTrailer;
  if(s.hasTrailer) return RULES.depositTrailer;
  return s.isPontoon ? RULES.depositNoTrailerPontoon : RULES.depositNoTrailer;
}

/* The total length-with-trailer, from the boat's own length and how far the
   trailer adds to it. Customers are asked for the overhang, not the total —
   guessing at a whole rig's length badly is easy, but "how far does the
   trailer stick out past your boat" is something most owners can eyeball or
   measure directly. This is the one formula that turns that into the LWT the
   rest of the system has always priced from, so page and server can never
   compute two different totals from the same overhang. */
function lwtFromOverhang(loa, overhang){
  const l=Number(loa)||0, o=Number(overhang)||0;
  /* Both pieces or neither — a boat length with no overhang yet typed must
     stay 0 (not-yet-priced), the same way a bare LWT box used to. Otherwise
     an unanswered overhang box would silently price as "trailer adds
     nothing," never asking the question at all. */
  if(!l || !o) return 0;
  return Math.round((l+o)*1000)/1000;
}

/* What Full service ADDS over Basic, per engine type. The customer is choosing
   an upgrade, so the page shows the difference; the quote still carries the
   full price, because that is what they are charged. */
function fullDelta(engineId){
  const b=PRICES.basic[engineId], f=PRICES.full[engineId];
  return (b===undefined||f===undefined) ? null : Math.round((f-b)*100)/100;
}

/* Shrinkwrap sub-calc. Pure: reads only the state passed in.
   Returns {label, amt, type} and, for the per-foot tier, a `split` of the
   individual lines to add. amt === null means "cannot price yet". */
function wrapAuto(s){
  const loa=s.loa||0, beam=s.beam||0;
  if(!loa) return {label:'Enter your LOA on the first step to see pricing', amt:null, type:''};
  if(loa<=RULES.wrapFlat20MaxLOA) return {label:`Package rate — ${RULES.wrapFlat20MaxLOA}' and under`, amt:PRICES.wrapFlat20, type:`Package ≤${RULES.wrapFlat20MaxLOA}'`};
  if(loa<=RULES.wrapFlat24MaxLOA) return {label:`Package rate — ${RULES.wrapFlat24MaxLOA}' and under`, amt:PRICES.wrapFlat24, type:`Package ≤${RULES.wrapFlat24MaxLOA}'`};
  if(!beam) return {label:`Over ${RULES.wrapFlat24MaxLOA}' — priced per foot; enter your beam on the first step`, amt:null, type:''};
  const labor=PRICES.wrapLaborFt*loa, mat=PRICES.wrapMatSqft*loa*beam;
  return {label:`Over ${RULES.wrapFlat24MaxLOA}' — labor $${PRICES.wrapLaborFt}/ft + materials $${PRICES.wrapMatSqft}/sqft`, amt:labor+mat, type:'Per-foot labor + materials',
          split:[['Shrinkwrap labor',labor,`${loa} ft × ${fmtMoney_(PRICES.wrapLaborFt)}`],['Shrinkwrap materials',mat,`${loa}×${beam} sqft × $${PRICES.wrapMatSqft}`]]};
}

/* ----------------------------------------------------------------------------
   Rule advisories. The engine REPORTS violations; it never enforces them and
   never moves a unit. Callers decide:
     - customer page: hides the option up front (buildStorage), so a customer
       is never offered storage their boat won't fit in;
     - console remeasure: reprices in the CURRENT location and shows the flag,
       because relocating an already-stored boat is a customer conversation.
   Chris was explicit that a remeasure must not auto-relocate.
---------------------------------------------------------------------------- */
function computeFlags_(s){
  const flags=[];
  const beam=s.beam||0;
  // Mirrors buildStorage()'s hideInside test exactly: regular inside only.
  // Premium inside is deliberately still offered to wide non-trailered boats.
  if(s.unit==='boat' && !s.hasTrailer && s.storage==='inside' && beam > RULES.insideBeamMaxNT){
    flags.push({
      code:'beamOversizeInside',
      field:'beam',
      value:beam,
      limit:RULES.insideBeamMaxNT,
      msg:`Beam ${beam}' exceeds the Inside storage limit (${RULES.insideBeamMaxNT}') for a non-trailered boat — discuss relocation with the customer.`
    });
  }
  return flags;
}

/* ============================================================================
   THE ENGINE
   computeQuote(state) -> { lines, need, rq, flags }
     lines : [{sec,label,amt,calc,desc}]  amt 0 = included, null never used here
     need  : missing-input prompts, shown to the customer
     rq    : open quote-request labels (priced later by staff)
     flags : rule advisories; see computeFlags_
   Pure. Does not read or write anything outside the state passed in.
============================================================================ */
function computeQuote(s){
  const L=[], loa=s.loa||0, beam=s.beam||0, lwt=s.lwt||0, T=s.hasTrailer, u=s.unit;
  const need=[];
  /* tbd: a line that prices at 0 today but is not free — staff fill it in
     afterward, and the ticket renderer prints "TBD" instead of "incl.". No
     line uses it right now (the slipholder discount did, until it moved to
     hhoDiscountLine); it stays so the next one does not have to rebuild it. */
  const add=(sec,label,amt,calc,desc,tbd)=>L.push({sec,label,amt,calc,desc,tbd});

  /* ---- flat-rate units ---- */
  if(u==='golf'){
    add('Storage','Golf cart storage (incl. Heritage Harbor pickup & delivery)', PRICES.golfCart);
    return {lines:L, need, rq:[], flags:computeFlags_(s)};
  }
  if(u==='ebike'){
    add('Storage','E-bike storage — includes tune-up', PRICES.ebikeStorage);
    return {lines:L, need, rq:[], flags:computeFlags_(s)};
  }

  /* ---- jetski ---- */
  if(u==='jetski'){
    const g=s.engines.pwc;
    if(g.qty>0){
      const rate=PRICES[g.level].pwc;
      add('Winterization', `${g.level==='full'?'Full service':'Basic'} — PWC / Jetski${g.qty>1?` × ${g.qty}`:''}`, rate*g.qty, `${g.qty} × ${fmtMoney_(rate)}`, g.level==='full'?LEVEL_DESC.fullPwcQuote:LEVEL_DESC.basic);
    }
    if(s.skiDetail>0) add('Detailing', `Jetski detail${s.skiDetail>1?` × ${s.skiDetail}`:''}`, PRICES.skiDetail*s.skiDetail, `${s.skiDetail} × ${fmtMoney_(PRICES.skiDetail)}`);
    if(s.storage==='inside'){
      const len=s.skiLen||0, wid=s.skiWid||0;
      if(len&&wid) add('Storage','Inside storage — on trailer', PRICES.insideT*len*wid, `${len}×${wid} sqft × $${PRICES.insideT}`);
      else need.push('stored length & width for inside storage');
      add('Retrieval','Retrieve, set & relaunch — included with inside storage', 0);
    }
    if(s.lateRetrieval) add('Misc','Late retrieval surcharge (after '+SEASON.payByShort+')', PRICES.lateRetrieval);
    if(s.hho && !s.slipNo) need.push('your Heritage Harbor slip number');
    return {lines:L, need, rq:[], flags:computeFlags_(s)};
  }

  /* ---- boat ---- */
  for(const e of BOAT_ENGINES){
    /* A quote saved before a given engine id existed (jet drive, or whatever
       comes next) has no key for it at all — not zero, absent. Treat absent
       as zero rather than crashing every price/PDF/email on every quote
       that predates the id, on both the page and the server. */
    const g=s.engines[e.id] || {qty:0, level:'basic'};
    if(g.qty>0){
      const rate=PRICES[g.level][e.id];
      const fullText = e.likePwc ? LEVEL_DESC.fullPwcQuote : LEVEL_DESC.fullQuote;
      add('Engine winterization', `${g.level==='full'?'Full service':'Basic'} — ${e.name}${g.qty>1?` × ${g.qty}`:''}`, rate*g.qty, `${g.qty} × ${fmtMoney_(rate)}`, g.level==='full'?fullText:LEVEL_DESC.basic);
    }
  }
  if(s.dtTrans>0) add('Drive train','Transmission or V-drive'+(s.dtTrans>1?` × ${s.dtTrans}`:''), PRICES.dtTrans*s.dtTrans, `${s.dtTrans} × ${fmtMoney_(PRICES.dtTrans)}`);
  if(s.dtTransom>0) add('Drive train','I/O transom service'+(s.dtTransom>1?` × ${s.dtTransom}`:''), PRICES.dtTransom*s.dtTransom, `${s.dtTransom} × ${fmtMoney_(PRICES.dtTransom)}`);

  if(s.ballast>0) add('Water systems',`Ballast drain × ${s.ballast} tank${s.ballast>1?'s':''}`, PRICES.ballast*s.ballast, `${s.ballast} × ${fmtMoney_(PRICES.ballast)}`);
  if(s.waterCold) add('Water systems','Water system — cold only', PRICES.waterCold);
  if(s.waterHead) add('Water systems','Water system incl. 1 head', PRICES.waterHead);
  if(s.waterHead && s.addlHeads>0) add('Water systems',`Additional heads × ${s.addlHeads}`, PRICES.addlHeads*s.addlHeads, `${s.addlHeads} × ${fmtMoney_(PRICES.addlHeads)}`);
  if(s.pumpout) add('Water systems','Pumpout service charge', PRICES.pumpout);
  if(s.ac) add('Water systems','Air conditioning (up to 2 units)', PRICES.ac);
  if(s.genBasic) add('Water systems','Generator — basic', PRICES.genBasic);
  if(s.genFull) add('Water systems','Generator — oil & filter', PRICES.genFull);

  if(s.storage==='outside'){
    if(loa) add('Storage','Outside storage', PRICES.outsidePerFt*loa, `${loa} ft × ${fmtMoney_(PRICES.outsidePerFt)}`); else need.push('LOA for outside storage');
  }
  if(s.storage==='inside'||s.storage==='insidePrem'){
    const prem=s.storage==='insidePrem';
    const name=(prem?'Premium inside':'Inside (non-heated)')+' storage'+(prem?' (pending Quest approval)':'');
    if(T){
      const r=prem?PRICES.insidePremT:PRICES.insideT;
      if(lwt&&beam) add('Storage',name+' — on trailer', r*lwt*beam, `${lwt}×${beam} sqft × $${r}`); else need.push('LWT & beam for on-trailer inside storage');
    }else{
      const ntOverride=prem?null:rateOverride_(s,'insideNT');
      const r=prem?PRICES.insidePremNT:(ntOverride!=null?ntOverride:PRICES.insideNT);
      if(loa&&beam) add('Storage',name+' — non-trailer', r*loa*beam, `${loa}×${beam} sqft × $${r}`); else need.push('LOA & beam for inside storage');
    }
  }

  const insideSel=s.storage==='inside'||s.storage==='insidePrem';
  if(!insideSel){
    if(s.retrieval==='quest' && !T){
      const rate=loa<=RULES.retrieveSmallMaxLOA?PRICES.retrieveSmall:PRICES.retrieveLarge;
      if(loa) add('Retrieval',`Retrieve, set & relaunch (${loa<=RULES.retrieveSmallMaxLOA?'≤':'>'}${RULES.retrieveSmallMaxLOA}')`, rate*loa, `${loa} ft × ${fmtMoney_(rate)}`); else need.push('LOA for retrieval');
    }else if(s.retrieval==='custTrailer' && T){
      add('Retrieval','Retrieve & relaunch, customer trailer', PRICES.retrieveCustTrailer);
    }
  }
  if(insideSel) add('Retrieval','Retrieve, set & relaunch — included with inside storage', 0);

  if((s.storage==='outside'||insideSel) && !T){
    const pont=!!s.isPontoon;
    add('Blocking & washing','Blocking, stands & handling (non-trailer'+(pont?', pontoon':'')+')',
        pont?PRICES.blockingPontoon:PRICES.blocking);
  }

  if(s.wrap){
    const w=wrapAuto(s);
    if(w.amt==null){ need.push(loa?'beam for shrinkwrap':'LOA for shrinkwrap'); }
    else if(w.split){ for(const pair of w.split) add('Shrinkwrap',pair[0],pair[1],pair[2]); }
    else add('Shrinkwrap',`Shrinkwrap package (${w.type})`, w.amt);
    if(s.inWater){
      if(loa) add('Shrinkwrap','Additional in-water wrap labor', PRICES.wrapInWaterFt*loa, `${loa} ft × ${fmtMoney_(PRICES.wrapInWaterFt)}`); else need.push('LOA for in-water wrap');
    }
  }

  if(s.powerwash && !s.acidWash){
    if(loa) add('Blocking & washing','Powerwash hull', PRICES.powerwashFt*loa, `${loa} ft × ${fmtMoney_(PRICES.powerwashFt)}`); else need.push('LOA for powerwash');
  }
  if(s.acidWash){
    if(loa&&beam){
      const r=beam<=RULES.acidBeamMax?PRICES.acidNarrowFt:PRICES.acidWideFt;
      add('Blocking & washing',`Acid wash hull (${beam<=RULES.acidBeamMax?'≤':'>'}${RULES.acidBeamMax}' beam)`, r*loa, `${loa} ft × ${fmtMoney_(r)}`);
    } else need.push(loa?'beam for acid wash':'LOA & beam for acid wash');
  }
  if(s.lateRetrieval) add('Misc','Late retrieval surcharge (after '+SEASON.payByShort+')', PRICES.lateRetrieval);
  /* Slipholders get no line here. The discount is never priced from the
     customer's own selections — see hhoDiscountLine. */
  if(s.hho && !s.slipNo) need.push('your Heritage Harbor slip number');

  const rq=QUOTE_ITEMS.filter(function(p){return s[p[0]];}).map(function(p){return p[1];});
  return {lines:L, need, rq, flags:computeFlags_(s)};
}

/* ---- Heritage Harbor slipholder discount ----
   The customer only tells us they are a slipholder and which slip. Nothing on
   the quote page prices the discount, so there is no figure to watch climb
   while they pile on services they mean to cancel later. Staff approve it in
   the console, and the approval lives in the manual journal as `manual.hho`:

     { status:'approved'|'declined', amt:null|number, by, at }

   amt null  = follow the tier table, re-worked out from the services total
               every time the lines change — remove the detailing and the
               discount drops to whatever tier the smaller total earns.
   amt number = a staff-set figure that stays put whatever the total does.

   No journal entry means "awaiting approval": nothing is applied.

   The services total leaves out staff Adjustments (a late fee or another
   discount must not move the tier) and the discount line itself. Both the
   page and the server call withHhoDiscount() last, after everything else, so
   the two cannot disagree about the base. */
const HHO_DISCOUNT_SEC = 'Discounts';
function hhoDiscountFor(servicesTotal){
  const t=Number(servicesTotal)||0;
  for(const tier of RULES.hhoTiers) if(t>=tier[0]) return tier[1];
  return 0;
}
function hhoServicesTotal(lines){
  return (lines||[]).reduce(function(a,l){
    return (l.hho||l.sec==='Adjustments') ? a : a+Number(l.amt||0);
  },0);
}
function hhoDiscountLine(lines, s, op){
  if(!op || op.status!=='approved') return null;
  const fixed = op.amt!=null && op.amt!=='' && isFinite(Number(op.amt));
  const amt = fixed ? Math.abs(Number(op.amt)) : hhoDiscountFor(hhoServicesTotal(lines));
  if(!(amt>0)) return null;
  const slip=String((s&&s.slipNo)||'').trim();
  return { sec:HHO_DISCOUNT_SEC, label:'Heritage Harbor slipholder discount'+(slip?' — slip '+slip:''),
           calc:'', amt:-amt, hho:true,
           desc: fixed ? '' : 'Tiered on your final services total, so adding or removing services can change it' };
}
/* Drop any discount line already there and put the current one back, so this
   is safe to call as often as the lines change. */
function withHhoDiscount(lines, s, op){
  const out=(lines||[]).filter(function(l){ return !l.hho; });
  const line=hhoDiscountLine(out, s, op);
  if(line) out.push(line);
  return out;
}

/* Which spreadsheet tab a quote belongs on. Shared because BOTH sides decide
   it now: the page on save, and the console when staff move a unit. Two copies
   of this would put a quote on one tab and look for it on another. */
function storageTabFor(s){
  if(s.unit==='golf') return 'Golf Cart';
  if(s.unit==='ebike') return 'E-Bike';
  if(s.storage==='outside') return 'Outside';
  if(s.storage==='inside') return 'Inside';
  if(s.storage==='insidePrem') return 'Premium Inside';
  return 'No Storage';
}

/* The link that carries a customer into the Adobe Sign web form with their
   quote already filled in. Shared because both sides hand it out: the page
   embeds it in the sign step, the server puts it behind the "Review & sign"
   button in every customer email. The server's copy is the one that matters
   most — it is built fresh at send time from the quote's CURRENT slip, so a
   slip staff corrected in the console reaches Adobe, and quotes saved before
   the web form existed still get a working button.

   Pre-fill rides the URL FRAGMENT (#), not a query string (?): Acrobat Sign
   reads `#Field_Name=value&Other_Field=value`, key and value both encoded.
   Anything already after a # on the configured URL is dropped rather than
   appended to, so pasting a URL that already carries a fragment cannot produce
   two of them. Pass `embed:true` for the copy that goes in our own iframe.

   Returns '' when there is no web form configured yet or no quote number to
   send — an empty string every caller already treats as "no signing link",
   which is what keeps the placeholder showing and the email button hidden.
   The slip is optional by design: most units have none, and sending an empty
   one would blank a field staff may have filled in on the Adobe side. */
function signUrlFor(o){
  const base = String((SIGNING && SIGNING.webFormUrl) || '').trim().split('#')[0];
  const qn   = String((o && o.quoteNo) || '').trim();
  if(!base || !qn) return '';
  const slip = String((o && o.slipNo) || '').trim();
  /* The KEY is encoded as well as the value. A no-op for the two underscore
     names above, and deliberately kept: it is what makes a future field name
     with a space in it safe, and a raw space in a URL is not a URL — email
     clients each guess differently about where it ends. */
  const pair = (k, v) => encodeURIComponent(k) + '=' + encodeURIComponent(v);
  const parts = [ pair(SIGNING.fields.quoteNo, qn) ];
  if(slip) parts.push(pair(SIGNING.fields.slipNo, slip));
  /* `hosted=false` is what Adobe's own iframe snippet carries: it tells the
     widget it is embedded in somebody else's page rather than sitting on an
     Adobe-hosted page of its own. The quote page embeds; an emailed button
     opens the form directly, and must NOT carry it. */
  const url = (o && o.embed) && base.indexOf('hosted=') < 0
    ? base + (base.indexOf('?') > -1 ? '&' : '?') + 'hosted=false'
    : base;
  return url + '#' + parts.join('&');
}

/* A quote number as a human types it, turned into the one form the sheet
   stores. The scan-to-sign page (sign.html) is where this matters: somebody at
   the service counter reads "1255" off a printed quote and types the digits,
   and whatever comes out of here is written into a field that is READ-ONLY on
   the Adobe contract — so a wrong guess is a signed agreement pointing at the
   wrong row, with nothing the customer can do about it.

   Two forms are accepted and nothing else:
     QW-26-1255 / qw261255 / "QW 26 1255"  ->  QW-26-1255   (year supplied)
     1255                                  ->  QW-<yy>-1255 (year guessed)
   The bare-digit form guesses the current calendar year, which is exactly how
   both the page and the server MINT a quote number, so it is right for every
   quote issued this season. It is still a guess for one carried over from last
   season — which is why sign.html writes the result back into the input rather
   than keeping it to itself: what the customer is about to send is what they
   can see and correct.

   Anything else returns '' — a caller must treat that as "not a quote number"
   rather than forwarding a guess. Both sides normalize with this one function
   so the number the page shows and the number the server looks up cannot
   disagree. */
function normalizeQuoteNo(raw, nowYear){
  const s = String(raw == null ? '' : raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
  let m = s.match(/^QW(\d{2})(\d{3,5})$/);
  if(m) return 'QW-' + m[1] + '-' + m[2];
  m = s.match(/^(\d{3,5})$/);
  if(m) return 'QW-' + String(nowYear || new Date().getFullYear()).slice(2) + '-' + m[1];
  return '';
}

/* The human-readable dimension line shown in the sheet, the PDF and emails.
   Shared for the same reason: the console can now change dimensions, so it has
   to be able to rewrite this string exactly the way the page first wrote it. */
function dimsString(s){
  if(s.unit==='boat'){
    return [ s.loa?('LOA '+fmtFtIn(s.loa)):'', s.beam?('B '+fmtFtIn(s.beam)):'',
             (s.hasTrailer&&s.lwt)?('LWT '+fmtFtIn(s.lwt)):'',
             s.hasTrailer?'trailer':'no trailer' ].filter(Boolean).join(' · ');
  }
  if(s.unit==='jetski'){
    return [ s.skiLen?('stored L '+fmtFtIn(s.skiLen)):'',
             s.skiWid?('stored W '+fmtFtIn(s.skiWid)):'' ].filter(Boolean).join(' · ');
  }
  if(s.unit==='golf') return s.hhoAddr?('HHO: '+s.hhoAddr):'';
  return '';
}

/* One phone format for the whole system: (815) 555-0123, everywhere a number
   is shown. Shared for the same reason as dimsString — the page formats what
   somebody types, the server formats what it writes to the sheet, prints on
   the PDF and sends in an email, and the two must not disagree.

   It only ever reformats a number it is sure of: ten digits, or eleven
   starting with the country code. Anything else — an extension, an
   international number, a half-typed one, or a note somebody put in the box —
   comes back exactly as it went in. Mangling a number nobody can call is worse
   than showing it unformatted. Formatting an already-formatted number returns
   the same string, so it is safe to apply more than once. */
function fmtPhone(v){
  const raw = String(v == null ? '' : v).trim();
  let d = raw.replace(/\D/g, '');
  if(d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
  if(d.length !== 10) return raw;
  return '(' + d.slice(0,3) + ') ' + d.slice(3,6) + '-' + d.slice(6);
}

/* The same rule applied while somebody is still typing, for the live mask on
   the quote page. Partial input is formatted as far as it goes; anything that
   is not a plain 10-digit US number is left alone so the field never fights
   the person filling it in. */
function fmtPhonePartial(v){
  const raw = String(v == null ? '' : v);
  if(/[a-zA-Z]/.test(raw)) return raw;         // "ext", "call after 5" — leave it
  let d = raw.replace(/\D/g, '');
  if(d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
  if(d.length > 10) return raw;                 // longer than a US number: not ours to format
  if(d.length > 6) return '(' + d.slice(0,3) + ') ' + d.slice(3,6) + '-' + d.slice(6);
  if(d.length > 3) return '(' + d.slice(0,3) + ') ' + d.slice(3);
  if(d.length > 0) return '(' + d;
  return '';
}

/* The dimension fields that actually drive price, per unit type. The console's
   editor renders exactly these, so a new priced dimension shows up there by
   adding it here rather than by remembering to touch the console too. */
const DIM_FIELDS = {
  boat:   [['loa','LOA (ft)'],['beam','Beam (ft)'],['lwt','Length with trailer (ft)']],
  jetski: [['skiLen','Stored length (ft)'],['skiWid','Stored width (ft)']],
  golf:   [],
  ebike:  []
};

/* ----------------------------------------------------------------------------
   THE SEASON STAMP that rides in every payload as `d.season`.
   ----------------------------------------------------------------------------
   The dates a quote was written under, frozen into the payload so the PDF and
   the emails can print them without re-reading the live constants. `sn.payBy`,
   `sn.lateStart` and `sn.payByShort` are what the PDF's totals block and fine
   print render, and pricesValidSentence() takes `sn.payBy` deliberately so a
   quote that is genuinely still last season's keeps the date it was quoted
   under.

   It lives in the engine because THREE places now write it and they must write
   the same shape: the customer page on every save, the old-sheet importer, and
   the season re-price. It used to be built inline on the page alone, which was
   true while a customer save was the only way a quote came into being — and it
   is why an imported quote had no `season` at all (a PDF reading "Total — ...
   by " with nothing after it) and why a re-priced quote kept last season's
   dates against this season's prices.

   `pricingProvisional` / `ratesLabel` are a RECORD of what the customer was
   shown, so a quote written while rates were provisional can be told apart
   later. Nothing renders from them — every surface reads the live engine flag,
   which is what makes the disclaimer clear everywhere at the rollover. */
function seasonStamp(){
  return {
    label:              SEASON.seasonLabel,
    payBy:              SEASON.payByDate,
    payByShort:         SEASON.payByShort,
    lateStart:          SEASON.lateChargeStart,
    storageStart:       SEASON.storageStart,
    storageEnd:         SEASON.storageEnd,
    lateRetrievalFee:   PRICES.lateRetrieval,
    lateRetrievalLabel: 'Late retrieval surcharge (after ' + SEASON.payByShort + ')',
    pricingProvisional: !!PRICING.provisional,
    ratesLabel:         PRICING.ratesLabel
  };
}
/* STAFF QUOTES THE CUSTOMER STILL HAS TO ANSWER.
   ---------------------------------------------------------------------------
   Chris, Nov 2026: "When items are quoted, they should sit in limbo until
   approved or declined by a customer." A request staff price (manual.priced)
   now carries a `status`, and only an ACCEPTED one is a line on the quote:
     pending  — priced, sent (or about to be), waiting on the customer
     call     — the customer pressed "Call me, I have questions"
     declined — the customer (or staff, on their word) said no
     accepted — yes; it is a line and it is in the total
   An entry with NO status was priced before this existed. It has been a line
   on the quote all along — some of those customers have paid against it — so
   it reads as accepted, and nothing already sent moves.

   It is in the engine because the page and the server both replay the journal
   (computeLines on the page, applyManualOps_ on the server) and must agree on
   which priced requests count, or a customer re-save would move money. */
const OFFER_STATES = { pending:'Waiting on your answer', call:'You asked us to call',
                       declined:'Declined', accepted:'Accepted' };
function offerStatus(pr){
  const s = String((pr && pr.status) || '');
  return Object.prototype.hasOwnProperty.call(OFFER_STATES, s) ? s : 'accepted';
}
function offerOnQuote(pr){ return offerStatus(pr) === 'accepted'; }
/* Waiting on somebody: the customer (pending) or us (call). */
function offerOpen(pr){ const s = offerStatus(pr); return s === 'pending' || s === 'call'; }
/* The priced requests that went through the approval flow — the ones a
   customer sees on the "your quotes" page. Legacy entries are just lines. */
function offersOf(manual){
  return ((manual && manual.priced) || []).filter(function(pr){ return pr && pr.status; });
}
// ENGINE-END

function doPost(e) {
  try {
    /* The transcript webhook posts, and its body is AssemblyAI's shape rather
       than ours. Decided before the payload is treated as a quote save, and
       read from the QUERY for the key but the BODY for the id — the id is the
       only thing worth keeping out of a URL that lands in an execution log. */
    const hp = (e && e.parameter) || {};
    if (String(hp.hook || '') === 'transcript') {
      let hb = null;
      try { hb = JSON.parse((e.postData && e.postData.contents) || '{}'); } catch (err) { hb = null; }
      return ContentService.createTextOutput(JSON.stringify(transcriptWebhook_(hp, hb)))
        .setMimeType(ContentService.MimeType.JSON);
    }

    let d = JSON.parse(e.postData.contents);

    // ---- Staff console API (the GitHub admin site posts here) ----
    if (d.api === 'console') return consoleServe_(d, 'POST');
    // ---- The service tracker's feed (server to server, shared key) ----
    if (d.api === 'tracker') return trackerServe_(d);
    // ---- The nightly inbox scan (GitHub Action, shared key) ----
    if (d.api === 'inbox') return inboxServe_(d);
    // ---- A customer answering a staff quote (service-quotes.html) ----
    if (d.api === 'offers') return offersServe_(d);
    // ---- A customer picking a Synchrony term (finance.html) ----
    if (d.api === 'finance') return financeServe_(d);

    const ss = SpreadsheetApp.getActiveSpreadsheet();

    /* 1) READ every prior copy of this quote. Its payload governs merging and
       locking, and its reminder/photo cells carry over.

       Nothing is deleted here. The destination tab is not settled until after
       the merge below, because a staff relocation (manual.measured.storage)
       can move the quote to a different tab than the one the browser posted.
       Deleting against the posted tab and then writing to the rebuilt one
       would leave the quote on two tabs at once. Deletion happens in step 3b,
       once the final tab is known. */
    const postedTab = d.storageTab || 'No Storage';
    const prior = priorQuoteCopies_(ss, d.quoteNo, postedTab);
    const carriedReminder = prior.carriedReminder;
    const oldPayloadJson = prior.oldPayloadJson;
    const oldPhotos = prior.oldPhotos;
    const copies = prior.copies;   // {sheet, row} for every copy found, in scan order

    // 2) Merge / LOCK. Once a payment exists, the customer page may no longer
    //    change the quote — a locked save keeps the official version and only
    //    adopts the incoming status/pay intent.
    let manualRes = null;
    let cross = null;
    let driftNote = '';
    let oldD = {};
    try { oldD = oldPayloadJson ? JSON.parse(oldPayloadJson) : {}; } catch (err) {}
    const lockedByPayment = !!(oldD.payments && oldD.payments.length);
    if (lockedByPayment) {
      const incomingStatus = d.status, incomingPay = d.payMode, wantsEmail = d.emailCustomer;
      reconcileManual_(oldD);
      d = oldD;
      d.status = incomingStatus || d.status;
      d.payMode = incomingPay || d.payMode;
      d.emailCustomer = wantsEmail;
      d.ts = new Date().toISOString();
      /* (locked path already keeps the whole official payload, note included) */
      d._manualNote = 'LOCKED (payment on file): customer save kept the official quote; only status updated.';
    } else {
      if (oldD.payments && oldD.payments.length) d.payments = oldD.payments;
      /* The staff note lives only on this side. The customer's browser has
         never heard of it, so their posted payload does not carry one and the
         note would be lost on every save if it were not carried across. */
      if (oldD.staffNote) d.staffNote = oldD.staffNote;
      if (oldD.staffNoteBy) d.staffNoteBy = oldD.staffNoteBy;
      if (oldD.staffNoteAt) d.staffNoteAt = oldD.staffNoteAt;
      /* Same for the not-storing mark: staff-only, so a customer re-save would
         otherwise put them straight back on the 9am reminder. */
      if (oldD.notStoring) d.notStoring = oldD.notStoring;
      /* The Harbor Haul Out log lives only on this side too, and it is
         append-only — so a customer save that dropped it would destroy
         observations nobody can reconstruct, silently, at the worst possible
         moment (they re-save right after we photograph a crack). Carried
         across exactly like the note. Reads the pre-rename d.yardNotes as a
         fallback, so a quote saved before the rename keeps its history. */
      if (oldD.placementNotes && oldD.placementNotes.length) d.placementNotes = oldD.placementNotes;
      else if (oldD.yardNotes && oldD.yardNotes.length) d.placementNotes = oldD.yardNotes;
      /* A season's worth of placement progress — pulled, dropped off, stored —
         that the customer's browser has never heard of and would otherwise
         wipe on their next save, putting boats that are already in a building
         back on the crew's to-do list. Same pre-rename fallback. */
      if (oldD.placement) d.placement = oldD.placement;
      else if (oldD.yard) d.placement = oldD.yard;
      /* Same reason, and worse consequences: an alert wiped by a customer save
         is a warning the crew stops seeing without anybody deciding to take it
         down. Same pre-rename fallback. */
      if (oldD.placementAlert) d.placementAlert = oldD.placementAlert;
      else if (oldD.yardAlert) d.placementAlert = oldD.yardAlert;
      /* The mechanics' winterization ticks, from the service tracker. The
         customer's browser has never heard of them, so a save that dropped
         them would put the winterize alert back on a boat already done. */
      if (oldD.winterWork) d.winterWork = oldD.winterWork;
      /* Staff's answer to "is this Heritage Harbor customer a slipholder?"
         (hhFlagOf_). The browser has never heard of it either, and losing it
         would put a customer staff already cleared back on the to-confirm list. */
      if (oldD.hhList) d.hhList = oldD.hhList;
      /* Where a slip number came from when it was filled in from the slip
         list (adminHhSlipFillApply). The slip itself is in the journal. */
      if (oldD.slipFill) d.slipFill = oldD.slipFill;
      /* The price history (notePriceChange_). Staff-side and append-only like
         the Harbor Haul Out log: a save that dropped it would erase the record
         of what this customer was quoted before, which is the question it
         exists to answer. */
      if (oldD.priceLog && oldD.priceLog.length) d.priceLog = oldD.priceLog;
      /* Last names staff corrected away from (adminSetContact). The browser
         has never heard of them, and dropping them would break every link
         emailed before the correction the moment the customer re-saved. */
      if (oldD.formerLastNames && oldD.formerLastNames.length) d.formerLastNames = oldD.formerLastNames;
      reconcileManual_(oldD);
      if (!d.manual && oldD.manual) d.manual = oldD.manual;
      /* Priced requests, and the customer's answers to them, are written only
         on this side (adminPriceRequest, offerDecide_). The browser carries a
         copy from whenever it loaded the quote — so a customer who accepted a
         quote from the email and then re-saved an older tab would put it back
         to "pending" and take the line off. The stored copy always wins. */
      if (d.manual && oldD.manual && d.manual !== oldD.manual) d.manual.priced = (oldD.manual.priced || []).slice();
      /* Price it ourselves from the customer's selections, then replay the
         staff journal onto those clean lines exactly once. A lead row has no
         selections yet, so there is nothing to price and nothing to compare. */
      if (!isStartedQuote_(d)) {
        cross = rebuildLinesFromState_(d);
        if (d.manual) manualRes = applyManualOps_(d);
        else if (cross.rebuilt) recomputeTotals_(d);
        driftNote = driftNoteFor_(d, cross);
        /* Persist it: the row is written further down, so setting it here puts
           the warning in the stored payload and not only in a passing email. */
        if (driftNote) d._driftNote = driftNote; else delete d._driftNote;
      } else if (d.manual) {
        manualRes = applyManualOps_(d);
      }
    }

    // 3) Target tab (locked quotes stay on their original tab)
    /* A quote parked on the Import tab STAYS parked, however it is edited.
       Its payload carries the storage tab the engine just recomputed, so it
       knows where it belongs the moment somebody sends it -- but until a human
       does, a draft nobody agreed to must not turn up on the crew's haul-out
       list, in the storage view or on the balance report. Now that the quote
       page can open a draft, a save from it is the obvious way that would have
       happened: editing a draft is not sending it. recordEmail_ ->
       leaveImportTab_ is the one release, and a save that does email the
       customer (step 4 below) goes through exactly that. IMPORT_TAB. */
    const parked = copies.some(function (c) { return isImportTab_(c.sheet.getName()); });
    const tabName = parked ? IMPORT_TAB : (d.storageTab || 'No Storage');
    let sh = ss.getSheetByName(tabName);
    if (!sh) {
      sh = ss.insertSheet(tabName);
      sh.appendRow(HEADERS);
      sh.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
      sh.setFrozenRows(1);
    }

    /* 3b) NOW clear the stale copies, with the destination finally settled.
       Keep the first copy already sitting on the destination tab (step 5 will
       overwrite it in place, preserving its position) and delete every other
       copy anywhere. Deleting bottom-up within a sheet keeps the remaining row
       numbers valid as we go. */
    pruneQuoteCopies_(copies, tabName);

    // 4) PDF after merge/lock — always the official version.
    //    A started quote has no selections yet, so there is nothing to render:
    //    skip it, and make sure no customer copy can be sent for a lead row.
    const startedRow = isStartedQuote_(d);
    if (startedRow) d.emailCustomer = 0;
    /* After pricing, before the payload is serialised into the row. A locked
       save keeps the official total, so nothing moves and nothing is noted. */
    if (!startedRow) notePriceChange_(d, oldPayloadJson ? oldD.total : null, 'Customer saved the quote');
    const pdfUrl = startedRow ? '' : savePdf_(d);

    // 5) Row in the new column order
    const paid0 = paymentsTotal_(d);
    const row = [
      d.lastName || String(d.owner || '').split(' ').slice(-1)[0] || '',
      d.firstName || String(d.owner || '').split(' ').slice(0, -1).join(' ') || '',
      d.quoteNo || '',
      Number(d.total || 0) - paid0,
      new Date(d.ts || Date.now()),
      d.status || '',
      d.unit || '',
      fmtPhone(d.phone || ''),
      d.email || '',
      d.ymm || '',
      d.dims || '',
      Number(d.total || 0),
      Number(d.deposit || 0),
      d.payMode || '',
      d.items || '',
      d.quotesRequested || '',
      d.notes || '',
      pdfUrl || '',
      /* The sign link, rebuilt from this save rather than trusted from the
         browser, so the column agrees with the link the emails send. */
      signUrlFor_(d) || d.adobeUrl || '',
      '',
      JSON.stringify(d),
      paid0,
      oldPhotos || (d.photosUrl || '')
    ];
    /* Where the quote already sits on the destination tab, known from the
       step-1 scan rather than re-scanned: pruneQuoteCopies_ kept the FIRST
       copy on this tab, and within the tab it only deleted rows BELOW that
       one, so its row number is still good — trusting it here is exactly as
       safe as the prune that just used it. */
    const kept = copies.filter(function (c) { return c.sheet.getName() === tabName; })[0];
    const existing = kept ? kept.row : -1;
    /* let, not const: a save that emails the customer their copy releases a
       parked draft below, and the row physically moves to another tab. */
    let rowNum = existing > 0 ? existing : sh.getLastRow() + 1;
    if (existing > 0) {
      /* Re-read the reminder and photos from the live row, in one span — the
         9am trigger can have stamped a reminder between the step-1 scan and
         now (the PDF render sits in between), and losing that mark would send
         the customer a second reminder tomorrow. */
      const live = sh.getRange(rowNum, COL.REM, 1, COL.PHOTOS - COL.REM + 1).getValues()[0];
      row[COL.REM - 1] = live[0] || carriedReminder;
      row[COL.PHOTOS - 1] = live[COL.PHOTOS - COL.REM] || row[COL.PHOTOS - 1];
    } else row[COL.REM - 1] = carriedReminder;
    if (sh.getRange(1, HEADERS.length).getValue() !== HEADERS[HEADERS.length-1]) {
      sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    }
    sh.getRange(rowNum, 1, 1, row.length).setValues([row]);
    sh.getRange(rowNum, COL.TOTAL, 1, 2).setNumberFormat('$#,##0.00');
    sh.getRange(rowNum, COL.ITEMS).setWrap(true);
    writeMoneyCols_(sh, rowNum, d);
    if (manualRes) d._manualNote = 'Quest changes re-applied: ' + manualRes.applied +
      (manualRes.skipped ? ' · could NOT re-apply ' + manualRes.skipped + ' (' + manualRes.notes.join('; ') + ') — REVIEW THIS QUOTE' : '');

    // 3) Email service@
    /* WHERE THE QUOTE WILL ACTUALLY BE when Chris opens this notice. A save
       that emails the customer their copy releases a parked draft a few lines
       down, so a notice naming the Import tab would send him looking for a row
       that is no longer on it. */
    const releasing = parked && !!(d.emailCustomer && d.email);
    sendNotification_(d, releasing ? (d.storageTab || 'No Storage') : tabName, existing > 0, pdfUrl);

    // 4) Customer copy, when the Email-me button was used
    /* THE CUSTOMER ASKING FOR THEIR OWN COPY IS A SEND, and it counts as the
       same event as Chris emailing the quote from the console: recordEmail_
       releases the reminder hold and moves the row off the Import tab, so a
       boat the customer has now been told about becomes visible to the crew
       who have to pull it. Then follow the row — everything below this line
       would otherwise be talking about a row that has just been deleted. */
    if (d.emailCustomer && d.email) {
      sendCustomerEmail_(d);
      const after = recordEmail_(sh, rowNum, d, 'quote copy', 'Quote page');
      if (after && after.sh) { sh = after.sh; rowNum = after.rowNum; }
    }
    /* A customer save moves a balance and can move a quote to another tab, so
       the storage sheet staff are about to open must not be the one cached before
       it happened. */
    rememberQuoteRow_(d.quoteNo, sh.getName(), rowNum);
    invalidateStorageView_();
    return ContentService.createTextOutput('ok');
  } catch (err) {
    console.error('Quote log failed: ' + err);
    return ContentService.createTextOutput('error');
  }
}

/* ================= QUOTE LOOKUP (load-my-quote on the page) =================
 * GET ?quote=QW-26-XXXX&ln=LastName&callback=fn  ->  JSONP with saved state.
 * Requires BOTH the quote number and a matching last name, so quote numbers
 * alone can't be enumerated to pull up someone else's contact details. */
/* ---------------------------------------------------------------------------
   THE STAFF CONSOLE API — one dispatcher, answering on BOTH verbs
   ---------------------------------------------------------------------------
   The console posts here. In September 2026 those posts started coming back
   with `doGet`'s customer-facing "Enter both your quote number and last name."
   — which is only reachable by a GET with no parameters, so the body was being
   dropped somewhere between the browser and `doPost` and the request was
   landing on `doGet`. Staff saw a customer error message inside the console and
   could neither look a quote up nor print an invoice.

   The fix is to stop depending on the POST body surviving. This map is now
   shared: `doPost` serves it, and `doGet` serves it too from a query string
   (`?api=console&fn=…&token=…&args=…`) — the same transport the customer page
   has used to load quotes all season, so it is proven in production here.

   Two rules make that safe, and both are enforced below rather than remembered:

   1. **Only CONSOLE_GET_FNS_ may answer on GET**, and everything in it is
      read-only. A GET is retryable — the console retries one automatically when
      a POST comes back wrong — and retrying a payment, an adjustment or a send
      is exactly the thing that must never happen. A GET naming a write is
      refused by the server, not merely omitted by the client.
   2. **Every reply carries `_api: 'console'`.** That stamp is how the console
      tells a real answer from whatever else came back — a `doGet` fallthrough,
      an error page, a captive portal. Without it the console cannot distinguish
      "the server said no" from "the server never heard the question", and it
      showed the wrong one to Chris for a week.

   `auth` is on the GET list deliberately, though a PIN in a query string is not
   free: a fetch URL never enters browser history, it reaches Quest's own Apps
   Script log, and the alternative is nobody being able to sign in to the
   console at all on the day POST breaks. Being locked out of the whole console
   is the worse failure. */
const CONSOLE_GET_FNS_ = {
  /* Sign-in. Creates a session and counts a failed PIN, so it is not strictly
     read-only — but see above: without it a broken POST locks staff out. */
  auth: 1,
  /* Pure reads. */
  lookup: 1, quoteHtml: 1, search: 1, storageView: 1, photoInfo: 1,
  /* Reads the Activity Log and Sent mail for one quote; writes nothing. */
  quoteHistory: 1,
  /* Read the Inbox Review tab (and GitHub's last run); change nothing. */
  inboxScanState: 1, inboxList: 1,
  listStaff: 1, autoPause: 1, draftList: 1, hhListInfo: 1, receivables: 1,
  /* Possible duplicates: reads every quote tab, writes and deletes nothing. */
  duplicates: 1,
  /* The Synchrony follow-up list: reads one Script Property, writes nothing. */
  financeFollowups: 1,
  /* Does nothing, on purpose: the console and the yard app call it as they
     open so Apps Script has a warm container by the time the first real call
     arrives, and it is the cleanest reading of what an empty call costs. */
  ping: 1,
  /* "Get ready": fills the read caches ahead of the first real tap. Reads
     only — see adminWarmup. */
  warmup: 1,
  /* "What became of the write I sent?" — see the idempotency section below.
     It is on this list because it is the one question staff must still be able
     to ask when the POST route is the thing that is broken. It reads a cached
     answer and touches nothing. */
  jobStatus: 1,
  /* Previews. Every one of these renders or proposes and writes nothing —
     that is the invariant they already had to hold (docs/ref/EMAILS.md,
     docs/ref/STAFF-CONSOLE.md), and check-console-transport.js pins it. */
  emailPreview: 1, dimsPreview: 1, servicesPreview: 1, bulkPreview: 1, repricePreview: 1,
  importList: 1, importPreview: 1, backupPreview: 1,
  /* A read: it reports where the run has got to and writes nothing. The other
     four are writes and stay POST-only. */
  bulkImpState: 1
};

function consoleFns_(p) {
  return {
    auth:        function (a) { return adminAuth(a[0]); },
    ping:        function (a) { return adminPing(); },
    warmup:      function (a) { return adminWarmup(p.token); },
    lookup:      function (a) { return adminLookup(p.token, a[0]); },
    quoteHistory:function (a) { return adminQuoteHistory(p.token, a[0]); },
    quoteHtml:   function (a) { return adminQuoteHtml(p.token, a[0]); },
    dimsPreview: function (a) { return adminDimsPreview(p.token, a[0], a[1]); },
    dimsApply:   function (a) { return adminDimsApply(p.token, a[0], a[1], a[2]); },
    keysApply:   function (a) { return adminKeysApply(p.token, a[0], a[1]); },
    penalty:     function (a) { return adminPenalty(p.token, a[0], a[1], a[2]); },
    lateSignup:  function (a) { return adminLateSignup(p.token, a[0], a[1]); },
    servicesPreview: function (a) { return adminServicesPreview(p.token, a[0], a[1]); },
    servicesApply:   function (a) { return adminServicesApply(p.token, a[0], a[1]); },
    hho:         function (a) { return adminHho(p.token, a[0], a[1], a[2], a[3]); },
    staffNote:   function (a) { return adminSetStaffNote(p.token, a[0], a[1]); },
    notStoring:  function (a) { return adminSetNotStoring(p.token, a[0], a[1], a[2]); },
    notStoringBulk: function (a) { return adminSetNotStoringBulk(p.token, a[0], a[1]); },
    hhConfirm:   function (a) { return adminHhConfirm(p.token, a[0], a[1]); },
    hhListInfo:  function (a) { return adminHhListInfo(p.token); },
    /* Replaces the whole Heritage Harbor list tab — a write, so POST only. */
    hhListUpload:function (a) { return adminHhListUpload(p.token, a[0], a[1], a[2]); },
    /* The preview only reads, but walks every payload — POST like re-price's. */
    hhSlipFillPreview: function (a) { return adminHhSlipFillPreview(p.token); },
    /* Writes slip numbers onto many quotes: a write, POST only, carries a rid. */
    hhSlipFillApply:   function (a) { return adminHhSlipFillApply(p.token, a[0]); },
    customerNote:function (a) { return adminSetCustomerNote(p.token, a[0], a[1], a[2]); },
    /* Name, phone, email. A write: POST only, carries a rid. */
    contact:     function (a) { return adminSetContact(p.token, a[0], a[1]); },
    placementNote:    function (a) { return adminAddPlacementNote(p.token, a[0], a[1], a[2]); },
    placementState:   function (a) { return adminSetPlacementState(p.token, a[0], a[1], a[2]); },
    placementAlert:   function (a) { return adminSetPlacementAlert(p.token, a[0], a[1]); },
    pay:         function (a) { return adminRecordPayment(p.token, a[0], a[1], a[2], a[3]); },
    adjust:      function (a) { return adminAdjust(p.token, a[0], a[1], a[2], a[3]); },
    financeCharge:     function (a) { return adminFinanceCharge(p.token, a[0], a[1], a[2], a[3], a[4]); },
    financeDisclosure: function (a) { return adminFinanceDisclosure(p.token, a[0], a[1]); },
    financeDismiss:    function (a) { return adminFinanceDismiss(p.token, a[0]); },
    financeFollowups:  function (a) { return adminFinanceFollowups(p.token); },
    sendEmail:   function (a) { return adminSendEmail(p.token, a[0], a[1], a[2], a[3]); },
    search:      function (a) { return adminSearch(p.token, a[0]); },
    lateFee:     function (a) { return adminLateFee(p.token, a[0], a[1], a[2], a[3]); },
    storageView: function (a) { return adminStorageView(p.token, a[0]); },
    receivables: function (a) { return adminReceivables(p.token, a[0]); },
    duplicates:  function (a) { return adminDuplicates(p.token); },
    draftList:   function (a) { return adminDraftList(p.token); },
    jobStatus:   function (a) { return adminJobStatus(p.token, a[0]); },
    photoInfo:   function (a) { return adminPhotoInfo(p.token, a[0]); },
    uploadPhoto: function (a) { return adminUploadPhoto(p.token, a[0], a[1], a[2], a[3], a[4]); },
    /* A write: it creates a Drive session. Deliberately NOT on CONSOLE_GET_FNS_
       — a link that mints an upload slot is a link that can be followed twice. */
    uploadSession: function (a) { return adminUploadSession(p.token, a[0], a[1], a[2], a[3], a[4], a[5]); },
    /* "Did that file land?" — asked when the browser could not read Drive's own
       answer. POST like the session it follows: it walks a Drive folder. */
    uploadCheck: function (a) { return adminUploadCheck(p.token, a[0], a[1], a[2], a[3], a[4]); },
    uploadContract: function (a) { return adminUploadContract(p.token, a[0], a[1], a[2], a[3]); },
    editLine:    function (a) { return adminEditLine(p.token, a[0], a[1], a[2], a[3], a[4]); },
    emailPreview:function (a) { return adminEmailPreview(p.token, a[0], a[1], a[2], a[3]); },
    priceRequest:function (a) { return adminPriceRequest(p.token, a[0], a[1], a[2], a[3]); },
    /* Accept / decline on the customer's word, re-open, or withdraw to re-price.
       A write: POST only, carries a rid. */
    offerDecision:function (a) { return adminOfferDecision(p.token, a[0], a[1], a[2], a[3]); },
    setSeasonDone:function (a) { return adminSetSeasonDone(p.token, a[0], a[1], a[2], a[3]); },
    listStaff:   function (a) { return adminListStaff(p.token); },
    autoPause:   function (a) { return adminAutoPause(p.token); },
    inboxScanState: function (a) { return adminInboxScanState(p.token); },
    inboxScanRun:   function (a) { return adminInboxScanRun(p.token, a[0]); },
    inboxList:      function (a) { return adminInboxList(p.token, a[0]); },
    inboxMark:      function (a) { return adminInboxMark(p.token, a[0], a[1]); },
    setAutoPause:function (a) { return adminSetAutoPause(p.token, a[0], a[1]); },
    setPerm:     function (a) { return adminSetPerm(p.token, a[0], a[1], a[2]); },
    resetPin:    function (a) { return adminResetPin(p.token, a[0]); },
    addStaff:    function (a) { return adminAddStaff(p.token, a[0], a[1], a[2]); },
    removeStaff: function (a) { return adminRemoveStaff(p.token, a[0]); },
    /* Admin-only and irreversible from inside the console — deliberately NOT on
       CONSOLE_GET_FNS_, so it can only ever arrive as a POST carrying a rid. */
    deleteQuote: function (a) { return adminDeleteQuote(p.token, a[0], a[1], a[2], a[3]); },
    backupPreview: function (a) { return adminBackupPreview(p.token, a[0], a[1]); },
    backupRestore: function (a) { return adminBackupRestore(p.token, a[0], a[1], a[2]); },
    bulkPreview: function (a) { return adminBulkPreview(p.token, a[0]); },
    bulkSend:    function (a) { return adminBulkSend(p.token, a[0], a[1]); },
    /* Both writes — one creates Gmail drafts, the other rewrites payloads and
       can move a row off the Import tab — so neither is on CONSOLE_GET_FNS_. */
    bulkDraft:   function (a) { return adminBulkDraft(p.token, a[0], a[1]); },
    draftSweep:  function (a) { return adminDraftSweep(p.token); },
    repricePreview: function (a) { return adminRepricePreview(p.token); },
    repriceApply:   function (a) { return adminRepriceApply(p.token, a[0], a[1]); },
    importList:     function (a) { return adminImportList(p.token); },
    importPreview:  function (a) { return adminImportPreview(p.token, a[0], a[1], a[2], a[3]); },
    importApply:    function (a) { return adminImportApply(p.token, a[0], a[1]); },
    quickQuote:     function (a) { return adminQuickQuote(p.token, a[0], a[1]); },
    bulkImpStart:   function (a) { return adminBulkImportStart(p.token, a[0]); },
    bulkImpState:   function (a) { return adminBulkImportState(p.token); },
    bulkImpStop:    function (a) { return adminBulkImportStop(p.token); },
    bulkImpNudge:   function (a) { return adminBulkImportNudge(p.token); },
    bulkImpRepair:  function (a) { return adminBulkImportRepair(p.token); }
  };
}

/* ---------------------------------------------------------------------------
   WRITE ONCE, ANSWER TWICE — the request id
   ---------------------------------------------------------------------------
   Recording a payment takes real time: the PDF is rebuilt, two emails go out.
   When that ran long, Google stopped waiting and the console was handed a 404
   — so staff were told the payment had failed while the customer's receipt was
   already in their inbox, with the new balance on it. The next thing a person
   does with a failed payment is record it again.

   The console now stamps every write with a `rid` it generates, and we keep
   that request's answer for fifteen minutes:

   - first time we see a rid, claim it and do the work;
   - see it again with the work still running, say so — do not start it twice;
   - see it again once the work is finished, hand back the SAME answer.

   Retrying a write therefore stopped being dangerous, which is what lets the
   console go and find out what really happened instead of guessing. The claim
   is taken under the script lock so two copies of one tap cannot both win it.

   A call with no rid behaves exactly as it always did. Nothing depends on the
   cache being there: if CacheService is unavailable the claim fails open to
   "do the work", which is the behaviour from before this existed. */
const RID_TTL_ = 900;          // how long an answer stays replayable, seconds
const RID_RUNNING_TTL_ = 400;  // just over the Apps Script execution ceiling
const RID_RUNNING_ = '\u0000running';

function ridKey_(rid) { return 'RID_' + String(rid || ''); }

/* Returns {prior} when this rid has already been answered, {running:true} when
   it is in flight, {} when the caller now owns it and should do the work. */
function claimRid_(rid) {
  let cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { return {}; }
  const key = ridKey_(rid);
  let lock = null, held = false;
  try { lock = LockService.getScriptLock(); held = lock.tryLock(10000); } catch (e) { held = false; }
  try {
    const prior = cache.get(key);
    if (prior === RID_RUNNING_) return { running: true };
    if (prior) { try { return { prior: JSON.parse(prior) }; } catch (e) { return {}; } }
    cache.put(key, RID_RUNNING_, RID_RUNNING_TTL_);
    return {};
  } catch (e) {
    return {};
  } finally {
    if (held) { try { lock.releaseLock(); } catch (e) {} }
  }
}

/* Park the answer where a retry of the same rid will find it. An answer too
   large to cache is replaced by a short one that still says the work is done —
   never by nothing, because "no record" is what makes a person pay twice. */
function finishRid_(rid, out) {
  try {
    const cache = CacheService.getScriptCache();
    let s = JSON.stringify(out || {});
    if (s.length > CACHE_CHUNK_) {
      s = JSON.stringify({ ok: (out && Number(out.ok) === 1) ? 1 : 0, _trimmed: 1,
        msg: 'Done — reload to see the result.',
        error: (out && Number(out.ok) === 1) ? '' : String((out && out.error) || 'Failed.') });
    }
    cache.put(ridKey_(rid), s, RID_TTL_);
  } catch (e) {}
}

/* ONE RUNNER AT A TIME, for jobs that must never overlap themselves.
   ---------------------------------------------------------------------------
   The rid above stops one tap from running twice. It cannot stop two taps:
   each is a new rid. On 19 Sep 2026 the backup restore was clicked twice, four
   seconds apart; both runs read the sheet before either had written, both saw
   QW-26-6349 as missing, and both put it back — one quote on two rows. On 22
   Sep two bulk-import slices overlapped for four minutes, each read the same
   place in the worklist, and eleven customers were imported twice.

   A lease is a named claim in Script Properties with an expiry. The check and
   the claim happen under the script lock, so of two callers only one can win;
   the loser is told so and writes nothing. The expiry is what keeps a runner
   that was killed (the six-minute ceiling) from locking the job out forever.

   Why not just hold the script lock for the whole job: that one lock also
   serialises quote numbering (uniqueQuoteNo_) and every console write's rid
   claim. A four-minute import holding it would stall every customer save.
   The lease is held for minutes; the lock only for the instant of the claim.

   Fails CLOSED: if the lock cannot be had, the claim is refused. Both callers
   are jobs a person can simply start again; running them twice is the harm. */
const LEASE_PREFIX_ = 'LEASE_';

function claimLease_(name, ttlMs) {
  const props = PropertiesService.getScriptProperties();
  const key = LEASE_PREFIX_ + name;
  let lock = null, held = false;
  try { lock = LockService.getScriptLock(); held = lock.tryLock(10000); } catch (e) { held = false; }
  if (!held) return '';
  try {
    let cur = null;
    try { cur = JSON.parse(props.getProperty(key) || 'null'); } catch (e) { cur = null; }
    if (cur && Number(cur.until) > Date.now()) return '';
    const token = Utilities.getUuid();
    props.setProperty(key, JSON.stringify({ token: token, until: Date.now() + ttlMs }));
    return token;
  } catch (e) {
    return '';
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

/* Only the holder releases: a runner that outlived its lease must not free a
   claim somebody else has since taken. */
function releaseLease_(name, token) {
  if (!token) return;
  const props = PropertiesService.getScriptProperties();
  const key = LEASE_PREFIX_ + name;
  try {
    const cur = JSON.parse(props.getProperty(key) || 'null');
    if (cur && cur.token === token) props.deleteProperty(key);
  } catch (e) {}
}

/* The console's "what happened to my write?" probe. Read-only by construction:
   it reports a stored answer and never makes one. */
function adminJobStatus(token, rid) {
  requireAuth_(token, 'view');
  let raw = null;
  try { raw = CacheService.getScriptCache().get(ridKey_(rid)); } catch (e) { raw = null; }
  if (!raw) return { ok: 1, state: 'unknown' };
  if (raw === RID_RUNNING_) return { ok: 1, state: 'running' };
  let r = null;
  try { r = JSON.parse(raw); } catch (e) { r = null; }
  return r ? { ok: 1, state: 'done', reply: r } : { ok: 1, state: 'unknown' };
}

/* Serve one console call. `verb` is how it arrived; a write that arrives on a
   GET is refused here, so the allow-list cannot be bypassed by crafting a URL. */
function consoleServe_(p, verb) {
  const started = Date.now();
  const reply = function (obj) {
    const o = (obj && typeof obj === 'object') ? obj : { ok: 0, error: 'The server gave no answer.' };
    o._api = 'console';   // the stamp: proof this came from the console API
    /* What this execution spent, so the console can tell a slow sheet from a
       slow start-up, redirect or signal — the gap between this and the round
       trip the phone timed is the part no sheet tidying can reach. */
    o.serverMs = Date.now() - started;
    return ContentService.createTextOutput(JSON.stringify(o))
      .setMimeType(ContentService.MimeType.JSON);
  };
  try {
    const fn = String((p && p.fn) || '');
    const FNS = consoleFns_(p || {});
    if (!FNS[fn]) return reply({ ok: 0, error: 'Unknown function.' });
    if (verb === 'GET' && !CONSOLE_GET_FNS_[fn]) {
      return reply({ ok: 0, error: 'That action has to be sent as a POST — it changes something, and a link that changes something can be followed twice.' });
    }
    /* Anything not on the read-only allow-list is a write. Deriving it from
       that list rather than from a second list of write names is the point:
       a function added later is a write until somebody deliberately says it is
       not, so it gets the request-id protection and it drops the storage-view
       cache without anyone having to remember either. */
    const isWrite = !CONSOLE_GET_FNS_[fn];
    const rid = String((p && p.rid) || '');
    if (!isWrite || !rid) {
      const plain = FNS[fn]((p && p.args) || []);
      if (isWrite) { invalidateStorageView_(); withQuote_(p, plain); }
      return reply(plain);
    }
    const claim = claimRid_(rid);
    if (claim.prior) { claim.prior._replay = 1; return reply(claim.prior); }
    if (claim.running) {
      return reply({ ok: 0, pending: 1,
        error: 'That is still being processed — do not send it again. Give it a moment and reload the quote.' });
    }
    let out;
    try { out = FNS[fn]((p && p.args) || []); }
    catch (err) { out = { ok: 0, error: String(err.message || err) }; }
    finishRid_(rid, out);
    invalidateStorageView_();
    /* After finishRid_, so the replayable answer stays small: a replay simply
       has no `quote` on it, and the console fetches the quote the old way. */
    withQuote_(p, out);
    return reply(out);
  } catch (err) {
    return reply({ ok: 0, error: String(err.message || err) });
  }
}

/* The console's "save, then reload the quote" was two trips to Apps Script for
   every button on the quote screen: start-up, redirect and signal paid twice.
   A write can now carry `withQuote: <quote no>` and the refreshed quote comes
   back on the same answer as `quote` — the same thing a `lookup` returns, read
   after the write in the same execution, so it cannot be the stale copy.

   Only on success, and never allowed to spoil the write's own answer: if the
   read fails the answer simply has no `quote`, and the console asks for it the
   old way. The service tracker's writer portal has worked like this since
   Sep 2026 (withJobPage_ there). */
function withQuote_(p, out) {
  const qn = String((p && p.withQuote) || '').trim();
  if (!qn || !out || typeof out !== 'object' || Number(out.ok) !== 1) return;
  try {
    const q = adminLookup(p.token, qn);
    if (q && Number(q.ok) === 1) out.quote = q;
  } catch (e) { /* the write stands; the console reloads the quote itself */ }
}

function adminPing() { return { ok: 1 }; }

/* GET READY — the console's and Harbor Haul Out's "Get ready" button (Oct 2026).
   `ping` wakes Apps Script and nothing else; the first real tap of the day was
   still slow because everything BEHIND the container was cold too: the
   storage view and receivables caches (ten minutes), and the quote → row index
   (six hours) that lets a lookup skip the full scan. Chris's report: "it's the
   first time using the app in a while that's the slowest".

   This does exactly the reads the first taps would do, ahead of them, and
   keeps their answers in the same caches those taps read — so it can make an
   answer faster but never different. A cache that is already warm is a hit
   here too, so pressing it twice, or the page re-warming every few minutes
   while it is open, costs next to nothing. Writes nothing to the sheet, sends
   nothing; on the GET allow-list like every other read. Each step is timed
   and a step that fails is reported, not thrown — the point is the steps that
   did work. */
function adminWarmup(token) {
  const T0 = Date.now();
  const steps = [];
  const step = function (what, fn) {
    const t = Date.now();
    try { const note = fn(); steps.push({ what: what, ms: Date.now() - t, note: note || '' }); }
    catch (e) { steps.push({ what: what, ms: Date.now() - t, error: String(e.message || e) }); }
  };
  requireAuth_(token, 'view');
  steps.push({ what: 'sign-in check', ms: Date.now() - T0 });
  let units = 0;
  step('storage list + quote index', function () {
    const sv = storageViewBuild_();
    (sv.groups || []).forEach(function (g) { if (!g.lead) units += (g.rows || []).length; });
    return sv.reads === 'cache' ? 'already warm' : 'loaded (' + sv.reads + ' read)';
  });
  step('receivables', function () {
    const r = receivablesBuild_();
    return r && r.cached ? 'already warm' : 'loaded';
  });
  return { ok: 1, units: units, steps: steps, ms: Date.now() - T0 };
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  const cb = String(p.callback || '').replace(/[^\w$.]/g, '');
  const out = function (obj) {
    if (cb) {
      return ContentService.createTextOutput(cb + '(' + JSON.stringify(obj) + ')')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
    return ContentService.createTextOutput(JSON.stringify(obj))
      .setMimeType(ContentService.MimeType.JSON);
  };
  /* AssemblyAI calling back with a transcript. Before everything, for the same
     reason the console API is: anything that reaches the bottom of doGet gets
     answered by the customer quote-loader, and a webhook told "Enter both your
     quote number and last name." would look to AssemblyAI like a success. */
  if (String(p.hook || '') === 'transcript') return out(transcriptWebhook_(p, null));
  /* The console API over GET — the fallback transport, see consoleServe_.
     First thing in doGet on purpose: it must be decided before any branch that
     could fall through to the customer quote-load, which is what was answering
     these calls with "Enter both your quote number and last name." */
  if (p.api === 'console') {
    let args = [];
    try { args = JSON.parse(p.args || '[]'); } catch (e0) { args = []; }
    return consoleServe_({ fn: p.fn, token: p.token, args: Array.isArray(args) ? args : [] }, 'GET');
  }

  // staff console
  if (p.page === 'admin') {
    return HtmlService.createHtmlOutput(adminPage_())
      .setTitle('Quest Staff Console')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  /* Resume check: does this person already have an UNFINISHED quote?
     Called from the contact gate before a new quote number is minted, so a
     customer who wanders off and comes back does not accumulate duplicates.

     Scope is deliberately narrow: it only ever looks at the lead tab, and it
     requires BOTH the email and the last name to match. Lead rows hold no
     pricing and no selections -- just contact details the caller has already
     typed -- so the worst this can reveal is that an address started a quote.
     It must never be widened to real quote tabs: that would turn an email
     address into a way to pull somebody's priced quote, which today needs the
     quote number. */
  /* A quote number set aside for a customer who is about to start building.
     Writes nothing to the spreadsheet and reveals nothing about it: the reply
     is one number that is, by construction, NOT in use. The page asks for this
     at the contact gate because its save POST is no-cors and cannot be told a
     number afterwards (see reserveQuoteNo_ in index.html). */
  if (p.action === 'newquoteno') {
    try { return out({ ok: 1, quoteNo: uniqueQuoteNo_('') }); }
    catch (err) { return out({ ok: 0 }); }
  }
  if (p.action === 'findlead') {
    try {
      const em = String(p.email || '').trim().toLowerCase();
      const ln = String(p.ln || '').trim().toLowerCase();
      if (!em || !ln) return out({ ok: 0 });
      const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(STARTED_TAB);
      if (!sh) return out({ ok: 0 });
      const last = sh.getLastRow();
      if (last < 2) return out({ ok: 0 });
      const rows = sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
      for (let i = rows.length - 1; i >= 0; i--) {   // most recent first
        const r = rows[i];
        if (String(r[COL.EMAIL - 1] || '').trim().toLowerCase() !== em) continue;
        if (String(r[COL.LAST - 1] || '').trim().toLowerCase() !== ln) continue;
        const ts = r[COL.TS - 1];
        return out({
          ok: 1,
          quoteNo: String(r[COL.QN - 1] || ''),
          startedAt: (ts instanceof Date) ? ts.toLocaleDateString() : '',
          unit: String(r[COL.UNIT - 1] || '')
        });
      }
      return out({ ok: 0 });
    } catch (err) { return out({ ok: 0, error: String(err) }); }
  }

  /* ---------------------------------------------------------------------
     SCAN-TO-SIGN LOOKUP — the narrow read behind sign.html.

     A customer at the service counter scans a QR code, types their quote
     number, and this confirms back to them that they grabbed the right quote
     off the right piece of paper before they are handed to the Adobe
     contract. It exists as its own action, rather than reusing ?action=load,
     for one reason: that one needs a last name AND hands back the entire
     priced quote, and this page has neither the last name nor any business
     seeing the money.

     WHAT IT IS ALLOWED TO RETURN, and why it is this little: quote numbers
     are four digits and this page is public, so anything returned here is
     returned to anyone who guesses a number. So it returns a MASKED last
     initial and the unit description — enough for the person holding the
     paper to recognise their own boat, not enough to be worth guessing for.
     No phone, no email, no address, no totals, no selections. Widening this
     shape turns a counter convenience into an enumeration tool; if a future
     change needs more, it needs a different door with a last name on it.

     The lead tab is skipped: somebody who poked at pricing and wandered off
     is not signing a storage agreement, and lead rows are not customers.

     Failure is always SILENT AND IDENTICAL — { ok: 0 } — whether the quote is
     unknown, the sheet is unreachable or the throttle tripped. sign.html
     treats every one of them the same way: show a soft warning and let the
     customer carry on to the contract. A lookup outage must never stand
     between somebody and signing.
  --------------------------------------------------------------------- */
  if (p.action === 'signlookup') {
    try {
      const qnS = normalizeQuoteNo(String(p.quote || ''));
      if (!qnS) return out({ ok: 0 });
      if (!signLookupAllowed_()) return out({ ok: 0 });
      return out(signLookup_(qnS));
    } catch (err) {
      console.error('Sign lookup failed: ' + err);
      return out({ ok: 0 });
    }
  }

  /* The customer's "your quotes" page reading what is waiting on them.
     Quote number AND last name, like ?action=load — and it returns less than
     that does. Never a write: the answers arrive by POST (offersServe_). */
  /* The finance page reading the balance and the term options. Same pair,
     same narrow answer; the choice arrives by POST (financeServe_). */
  if (p.action === 'finance') {
    try { return out(financeRead_(p.quote, p.ln)); }
    catch (err) { console.error('Finance read failed: ' + err); return out({ ok: 0, error: 'Something went wrong — please call (815) 433-2200.' }); }
  }
  if (p.action === 'offers') {
    try { return out(offersRead_(p.quote, p.ln)); }
    catch (err) { console.error('Offers read failed: ' + err); return out({ ok: 0, error: 'Something went wrong — please call (815) 433-2200.' }); }
  }
  // season-done survey from the quote email
  if (p.action === 'seasondone') {
    try {
      const qn2 = String(p.quote || '').trim().toUpperCase();
      const ln2 = String(p.ln || '').trim().toLowerCase();
      const choice = String(p.done || '');
      // if they picked "date" but haven't supplied one yet, show a tiny date form
      if (choice === 'date' && !p.d) {
        const feeAmt = 225; // display only; server recomputes from the quote's own season data
        return HtmlService.createHtmlOutput(
          '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>' +
          'body{font-family:Arial,Helvetica,sans-serif;background:#EBF1F6;margin:0;color:#14293E}' +
          '.card{max-width:460px;margin:8vh auto;background:#fff;border:1px solid #C7D5E0;border-radius:14px;padding:26px 24px;box-shadow:0 2px 12px rgba(20,41,62,.1)}' +
          'h2{margin:0 0 6px}.sub{color:#5C7185;font-size:14px;margin-bottom:16px}' +
          'label{display:block;font-size:12px;letter-spacing:.05em;text-transform:uppercase;color:#5C7185;margin:12px 0 5px}' +
          'input,textarea{width:100%;box-sizing:border-box;padding:12px;font-size:16px;border:1.5px solid #C7D5E0;border-radius:9px;font-family:inherit}' +
          '.warn{display:none;background:#FBEEE2;border:1px solid #E4B48F;color:#A6541F;border-radius:9px;padding:11px 13px;font-size:13.5px;margin-top:10px}' +
          '.warn.show{display:block}button{margin-top:16px;width:100%;background:#14293E;color:#fff;border:0;border-radius:9px;padding:14px;font-size:16px;font-weight:bold;cursor:pointer}' +
          '</style></head><body><div class="card">' +
          '<h2>When will you be done?</h2><div class="sub">Pick the date you expect to be finished on the water for the season, so we can schedule your haul-out.</div>' +
          '<form>' +
          '<input type="hidden" name="action" value="seasondone"><input type="hidden" name="quote" value="' + encodeURIComponent(qn2) + '">' +
          '<input type="hidden" name="ln" value="' + encodeURIComponent(ln2) + '"><input type="hidden" name="done" value="date">' +
          '<label>Your finish date</label><input type="date" id="d" name="d" required>' +
          '<div class="warn" id="warn">Heads up: dates after November 15 include a <b>late retrieval surcharge of $' + feeAmt + '</b>, which we\'ll add to your balance.</div>' +
          '<label>Notes (optional)</label><textarea name="note" rows="3" placeholder="Anything we should know about timing or access?"></textarea>' +
          '<button type="submit">Save my date</button></form></div>' +
          '<script>var el=document.getElementById("d");el.addEventListener("change",function(){' +
          'var v=new Date(el.value+"T00:00:00");var cut=new Date(v.getFullYear(),10,15);' +
          'document.getElementById("warn").className=(!isNaN(v)&&v>cut)?"warn show":"warn";});</scr'+'ipt></body></html>');
      }
      const ss2 = SpreadsheetApp.getActiveSpreadsheet();
      let done = false, surcharge = false;
      ss2.getSheets().forEach(function (sh2) {
        if (done || sh2.getRange(1, 3).getValue() !== 'Quote #') return;
        if (isImportTab_(sh2.getName())) return;      // a draft was never emailed — IMPORT_TAB
        const r2 = findQuoteRow_(sh2, qn2);
        if (r2 <= 0) return;
        let d2 = null;
        try { d2 = JSON.parse(sh2.getRange(r2, COL.PAYLOAD).getValue() || '{}'); } catch (e1) { d2 = null; }
        if (!lastNameMatches_(sh2.getRange(r2, COL.LAST).getValue(), ln2, d2)) return;
        try {
          if (!d2) throw new Error('unreadable payload');
          surcharge = applySeasonDone_(d2, choice, p.d || '', p.note || '');
          notePriceChange_(d2, sh2.getRange(r2, COL.TOTAL).getValue(), 'Customer answered the season-done survey');
          sh2.getRange(r2, COL.PAYLOAD).setValue(JSON.stringify(d2));
          sh2.getRange(r2, COL.TOTAL).setValue(Number(d2.total || 0));
          writeMoneyCols_(sh2, r2, d2);
          savePdf_(d2);
          const label = choice === 'now' ? 'Done now' : choice === 'call' ? 'Will call when done' : 'Done by ' + (p.d || 'a set date');
          sh2.getRange(r2, COL.STATUS).setValue('Season timing: ' + label);
        } catch (e2) {}
        done = true;
      });
      const msg = choice === 'now' ? 'Thanks — we\'ll get you on the haul-out list.'
        : choice === 'call' ? 'Got it — just call us when you\'re ready and we\'ll schedule your haul-out.'
        : 'Thanks — we\'ve noted ' + esc_(p.d || 'your date') + '.' + (surcharge ? ' Since that\'s after Nov 15, a late retrieval surcharge has been added to your balance.' : '');
      return HtmlService.createHtmlOutput(
        '<div style="font-family:Arial;max-width:480px;margin:60px auto;text-align:center;color:#14293E">' +
        '<h2>' + (done ? 'All set — thank you!' : 'We couldn\'t match that quote.') + '</h2>' +
        '<p style="color:#5C7185">' + (done ? msg : 'Please call us at (815) 433-2200 and we\'ll note it for you.') + '</p></div>');
    } catch (e3) {
      return HtmlService.createHtmlOutput('<p style="font-family:Arial">Something went wrong — call (815) 433-2200.</p>');
    }
  }
  // one-click launch-window preference from the spring email
  if (p.action === 'launchpref') {
    try {
      const qn2 = String(p.quote || '').trim().toUpperCase();
      const ln2 = String(p.ln || '').trim().toLowerCase();
      const pref = { early: 'As early as possible', any: 'Any time', late: 'As late as possible' }[String(p.pref)] || '';
      const ss2 = SpreadsheetApp.getActiveSpreadsheet();
      let done = false;
      if (qn2 && pref) ss2.getSheets().forEach(function (sh2) {
        if (done || sh2.getRange(1, 3).getValue() !== 'Quote #') return;
        const r2 = findQuoteRow_(sh2, qn2);
        if (r2 <= 0) return;
        let d2 = null;
        try { d2 = JSON.parse(sh2.getRange(r2, COL.PAYLOAD).getValue() || '{}'); } catch (e1) { d2 = null; }
        if (!lastNameMatches_(sh2.getRange(r2, COL.LAST).getValue(), ln2, d2)) return;
        try {
          if (!d2) throw new Error('unreadable payload');
          d2.launchPref = pref;
          sh2.getRange(r2, COL.PAYLOAD).setValue(JSON.stringify(d2));
        } catch (e2) {}
        sh2.getRange(r2, COL.STATUS).setValue('Launch pref: ' + pref);
        done = true;
      });
      return HtmlService.createHtmlOutput(
        '<div style="font-family:Arial;max-width:480px;margin:60px auto;text-align:center;color:#14293E">' +
        '<h2>' + (done ? 'Got it — thank you!' : 'Hmm, we couldn\'t match that quote.') + '</h2>' +
        '<p style="color:#5C7185">' + (done ? 'Your launch preference (<b>' + pref + '</b>) is noted. We\'ll email you when you\'re up next.' : 'Please call us at (815) 433-2200 and we\'ll note your preference.') + '</p></div>');
    } catch (e3) {
      return HtmlService.createHtmlOutput('<p style="font-family:Arial">Something went wrong — call (815) 433-2200.</p>');
    }
  }
  try {
    let qn = String(p.quote || '').trim().toUpperCase();
    const ln = String(p.ln || '').trim().toLowerCase();
    if (!qn || !ln) return out({ ok: 0, error: 'Enter both your quote number and last name.' });
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheets = ss.getSheets();
    /* The customer is sitting on the quote page waiting for this, so the scan
       rides quoteTabGrids_: last name and quote number for every quote tab in
       two Sheets-API trips, then one read for the matched row's payload. The
       per-tab reads below stay as the fallback and must land on the same row
       (tools/check-fast-reads.js compares the two answers). */
    const grids = quoteTabGrids_(ss, sheets, [[COL.LAST, COL.QN]]);
    qn = resolveShortQn_(qn, ln, grids);
    for (let i = 0; i < sheets.length; i++) {
      const sh = sheets[i];
      let rowNum = -1;
      let rowLn = '';
      if (grids) {
        if (!grids[i]) continue;
        const g = grids[i][0];
        for (let r = 1; r < g.length && rowNum <= 0; r++) {
          if (String(g[r][COL.QN - COL.LAST]) === qn) {
            rowNum = r + 1;
            rowLn = String(g[r][0] || '').trim().toLowerCase();
          }
        }
        if (rowNum <= 0) continue;
      } else if (sh.getRange(1, 3).getValue() !== 'Quote #') continue;
      /* THE IMPORT TAB IS IN THIS SCAN, DELIBERATELY.
         -------------------------------------------------------------------
         An imported quote is still a draft -- the crew must not see it, the
         9am trigger must never email it, and both of those are still true
         everywhere else. But this path is a PULL, not a push: it hands one
         quote back to somebody who typed its number AND its last name, the
         same pair that opens every other quote on this sheet. Staff are the
         only people holding that pair for a draft (the console prints the
         customer's own link beside every quote, drafts included) and the
         number appears nowhere else, so skipping the tab here protected
         nothing -- and it cost the one surface that can correct an imported
         quote's SELECTIONS before anybody sends it. The console can edit
         lines and dimensions; only the quote page can change what was
         ticked.
         What keeps a draft a draft is the row's hold marker and its tab, and
         both survive an edit (see step 3 of doPost). A human send is still
         the only thing that releases either. IMPORT_TAB. */
      if (rowNum <= 0) {
        rowNum = findQuoteRow_(sh, qn);
        if (rowNum <= 0) continue;
        rowLn = String(sh.getRange(rowNum, COL.LAST).getValue() || '').trim().toLowerCase();
      }
      const payloadJson = sh.getRange(rowNum, COL.PAYLOAD).getValue();
      /* A last name staff corrected away from still opens it — the customer's
         emailed link carries the old spelling (lastNameMatches_). */
      if (rowLn !== ln) {
        let dOld = null;
        try { dOld = payloadJson ? JSON.parse(payloadJson) : null; } catch (e) { dOld = null; }
        if (!lastNameMatches_(rowLn, ln, dOld)) return out({ ok: 0, error: 'Quote not found. Check the quote number and last name.' });
      }
      if (!payloadJson) return out({ ok: 0, error: 'This quote was saved before loading existed — call (815) 433-2200 and we\'ll pull it up.' });
      const d = JSON.parse(payloadJson);
      if (!d.state) return out({ ok: 0, error: 'This quote can\'t be reloaded — call (815) 433-2200 and we\'ll pull it up.' });
      if (reconcileManual_(d)) sh.getRange(rowNum, COL.PAYLOAD).setValue(JSON.stringify(d)); // persist migration
      /* Hand back the EFFECTIVE state, not the raw customer one. If Quest has
         re-measured the unit or moved it to another storage location, that is
         what the quote is priced at and what the customer must see when they
         reload — otherwise their page renders their original selections, shows
         a total that no longer matches their invoice, and posts a state that
         disagrees with the server on the next save. */
      /* quoteNo: the full number, because the customer may have typed only its
         last digits (resolveShortQn_) and the page saves back onto whatever
         number it holds. */
      return out({ ok: 1, quoteNo: qn, state: effectiveState_(d) || d.state, manual: d.manual || null, payments: d.payments || [],
                   official: { total: d.total, deposit: d.deposit } });
    }
    return out({ ok: 0, error: 'Quote not found. Check the quote number and last name.' });
  } catch (err) {
    console.error('Quote lookup failed: ' + err);
    return out({ ok: 0, error: 'Something went wrong looking up the quote.' });
  }
}

// NOTE: Quote # deliberately stays in column 3 across layouts
function findQuoteRowFrom_(sh, quoteNo, startRow) {
  if (!quoteNo) return -1;
  const last = sh.getLastRow();   // one trip, asked once — it used to be asked twice
  if (last < startRow) return -1;
  const col = sh.getRange(startRow, 3, last - startRow + 1, 1).getValues();
  for (let i = 0; i < col.length; i++) {
    if (String(col[i][0]) === String(quoteNo)) return i + startRow;
  }
  return -1;
}

/* ============ QUOTE NUMBERS THAT CANNOT COLLIDE ============
   ---------------------------------------------------------------------------
   Every write path finds a quote BY ITS NUMBER: saveQuoteRow_ overwrites the
   row findQuoteRow_ returns, and savePdf_ replaces the Drive file whose title
   contains it. So two quotes sharing a number is not a cosmetic clash — the
   second customer silently overwrites the first, and takes their PDF with them.

   The old number was four random digits drawn on the page: 9,000 slots, no
   check against anything. That held up while quotes arrived a few a day, and
   stops holding up the moment a batch is created at once — importing a couple
   of hundred of last season's customers is about a 90% chance of at least one
   collision, and nothing would announce it.

   EXISTING NUMBERS ARE NEVER TOUCHED. This only governs numbers minted from
   here on: it reads what is already taken and picks something that is not.

   Two things can be taken, and both are checked:
     - a number on the sheet, read from the Quote # column only. Never the
       payload column: that is kilobytes a row, and reading it to mint a number
       is exactly the kind of full-payload scan that made the storage view time
       out (CLAUDE.md section 7).
     - a number RESERVED minutes ago by a customer who is still filling in the
       form and has not saved yet. Held in Script Properties with a timestamp
       and expired after RESERVE_TTL_MIN_, so an abandoned quote releases its
       number instead of burning it forever.

   Serialized with LockService, because two customers passing the contact gate
   in the same second is the case this exists to stop. Failing to get the lock
   is not fatal — the caller still gets a number, just one drawn without the
   guarantee, which is exactly where we were before. */
const QNO_RESERVE_KEY_ = 'QNO_RESERVATIONS';
const QNO_RESERVE_TTL_MIN_ = 90;
const QNO_LOCK_MS_ = 8000;

/* Every quote number currently on the spreadsheet, as a lookup object.
   Quote # is column 3 on every quote tab (COL.QN), which is also how a tab is
   recognised as a quote tab at all. */
function takenQuoteNos_() {
  const taken = {};
  const add = function (v) {
    const qn = String(v || '').trim();
    if (qn) taken[qn.toUpperCase()] = 1;
  };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  /* This runs while a customer stands at the contact gate waiting for their
     quote number, so the scan rides quoteTabGrids_ — two Sheets-API trips for
     every tab — and falls back to the per-tab reads when the service does not
     answer. Same numbers either way (tools/check-fast-reads.js holds it to
     that). */
  const grids = quoteTabGrids_(ss, sheets, [[COL.QN, COL.QN]]);
  sheets.forEach(function (sh, i) {
    if (grids && grids[i]) {
      const col = grids[i][0];
      for (let r = 1; r < col.length; r++) add(col[r][0]);
      return;
    }
    /* Quote tabs, plus the deleted-quote archive. A number that has been used
       once is never handed out again: reissuing one would have the Activity
       Log, the archive and a live row all describing a different customer
       under the same number, and savePdf_ would replace one customer's PDF
       with another's. The archive's header row says 'Quote # (deleted)' in
       column 3 precisely so every OTHER sweep skips it, which is why it is
       matched here by name rather than by that header — and why the batch
       read above never covers it: the archive is read the slow way even when
       the service answers. */
    if (sh.getName() !== DELETED_TAB) {
      if (grids) return;   // the batch read already said this is not a quote tab
      if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
    }
    const last = sh.getLastRow();
    if (last < 2) return;
    sh.getRange(2, COL.QN, last - 1, 1).getValues().forEach(function (r) { add(r[0]); });
  });
  return taken;
}

/* The unexpired reservations, pruned. Returns {map, changed} so the caller can
   avoid writing the property back when nothing aged out. */
function readReservations_() {
  const props = PropertiesService.getScriptProperties();
  let raw = {};
  try { raw = JSON.parse(props.getProperty(QNO_RESERVE_KEY_) || '{}') || {}; } catch (e) { raw = {}; }
  const cutoff = Date.now() - QNO_RESERVE_TTL_MIN_ * 60 * 1000;
  const live = {};
  let changed = false;
  Object.keys(raw).forEach(function (qn) {
    if (Number(raw[qn] || 0) >= cutoff) live[qn] = raw[qn]; else changed = true;
  });
  return { map: live, changed: changed };
}

/* Mint a quote number nothing else is using.
   `proposed` is honoured when it is free — that is what lets a caller that
   already has a number (an import carrying one, a retry) keep it rather than
   churn a new one. Anything not free is replaced.

   Four digits first, so numbers stay the short thing staff read down a phone.
   If the four-digit space is genuinely crowded the draw widens to five, which
   normalizeQuoteNo already accepts on both sides (it matches 3 to 5 digits),
   so a wider number round-trips through the customer page and the console
   without any other change. */
function uniqueQuoteNo_(proposed) {
  const yy = String(new Date().getFullYear()).slice(2);
  const lock = LockService.getScriptLock();
  let locked = false;
  try { locked = lock.tryLock(QNO_LOCK_MS_); } catch (e) { locked = false; }
  try {
    const taken = takenQuoteNos_();
    const res = readReservations_();
    const free = function (qn) {
      const k = qn.toUpperCase();
      return !taken[k] && !res.map[k];
    };

    let pick = normalizeQuoteNo(proposed || '', new Date().getFullYear());
    if (!pick || !free(pick)) {
      pick = '';
      /* 400 draws at four digits. With the whole 9,000 free this lands first
         try; it only runs long when the space is nearly full, and that is the
         case the widening below exists for. */
      for (let i = 0; i < 400 && !pick; i++) {
        const c = 'QW-' + yy + '-' + String(Math.floor(1000 + Math.random() * 9000));
        if (free(c)) pick = c;
      }
      for (let i = 0; i < 400 && !pick; i++) {
        const c = 'QW-' + yy + '-' + String(Math.floor(10000 + Math.random() * 90000));
        if (free(c)) pick = c;
      }
      /* Both spaces exhausted is not survivable by guessing — walk the
         five-digit range in order and take the first gap. */
      for (let n = 10000; n < 100000 && !pick; n++) {
        const c = 'QW-' + yy + '-' + String(n);
        if (free(c)) pick = c;
      }
    }
    if (!pick) throw new Error('no free quote number in QW-' + yy + '-*');

    res.map[pick.toUpperCase()] = Date.now();
    try {
      PropertiesService.getScriptProperties()
        .setProperty(QNO_RESERVE_KEY_, JSON.stringify(res.map));
    } catch (e) { /* the reservation is an optimisation; the sheet scan is the guarantee */ }
    return pick;
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (e) {} }
  }
}

/* The customer quote-loader takes the last digits of a quote number with the
   last name: "1255" + "White" opens QW-26-1255. The year is not guessed — the
   digits are matched against the end of every quote number on the quote tabs
   whose last name is the one typed, and the newest season wins if two share
   them. No match (or no batch read) falls back to normalizeQuoteNo's
   current-year guess, and the lookup below still demands the last name, so
   this opens nothing the full number plus the last name did not already open:
   the "QW-26-" prefix was never a secret. A full number passes through as
   typed, merely tidied ("qw261255" -> QW-26-1255). */
function resolveShortQn_(raw, ln, grids) {
  const s = String(raw || '').trim().toUpperCase();
  const digits = s.replace(/[\s\-]/g, '');
  if (!/^\d{3,6}$/.test(digits)) return normalizeQuoteNo(s) || s;
  let best = '';
  (grids || []).forEach(function (t) {
    if (!t) return;
    const g = t[0];
    for (let r = 1; r < g.length; r++) {
      const cellQn = String(g[r][COL.QN - COL.LAST] || '').trim();
      if (String(g[r][0] || '').trim().toLowerCase() !== ln) continue;
      if (qnEndsWith_(cellQn, digits) && cellQn > best) best = cellQn;
    }
  });
  return best || normalizeQuoteNo(digits) || s;
}

function findQuoteRow_(sh, quoteNo) {
  return findQuoteRowFrom_(sh, quoteNo, 2);
}

/* Step 1 of a customer save, as one testable read: every prior copy of the
   quote, in tab order, plus the cells a save carries over — the reminder, the
   stored payload and the photos, taken from the FIRST copy that has each.

   This scan is what a customer sat waiting on: it used to pay a header read
   plus a column scan for every tab in the spreadsheet, one trip each, before
   the PDF was even started. It now rides quoteTabGrids_ — every tab's Quote #
   column in two Sheets-API trips — and falls back to the per-tab reads
   whenever the service does not answer, giving EXACTLY the same result either
   way (tools/check-fast-reads.js holds it to that). The carried cells are one
   span read per copy (REM..PHOTOS) instead of three single cells.

   A tab whose header check fails is still offered to rescueClobberedHeader_,
   exactly as before: a tab whose header row was overwritten by an import is
   still a quote tab, and the quote stranded in row 1 is invisible to every
   scan below. Repairing it here rather than skipping past it matters because
   step 5 of the save rewrites a stale header row, which on such a tab would
   finish the job the import started and destroy that customer's row outright.
   A repaired tab is re-scanned with the per-tab reads, because the batch read
   predates the repair. */
function priorQuoteCopies_(ss, quoteNo, postedTab) {
  const found = { copies: [], carriedReminder: '', oldPayloadJson: '', oldPhotos: '' };
  const collect = function (sheet, r) {
    const span = sheet.getRange(r, COL.REM, 1, COL.PHOTOS - COL.REM + 1).getValues()[0];
    const remCell = String(span[0] || '');
    /* A lead's follow-up marker lives in the reminder column (the lead tab
       is skipped by dailyReminderCheck, so the column is free there). It
       must NOT ride along when the quote graduates to a real tab, or the
       genuine 10-day reminder would see a reminder already sent and stay
       silent forever. */
    if (!(isLeadFollowUpMark_(remCell) && !isStartedTab_(postedTab))) {
      found.carriedReminder = found.carriedReminder || remCell;
    }
    found.oldPayloadJson = found.oldPayloadJson || String(span[COL.PAYLOAD - COL.REM] || '');
    found.oldPhotos = found.oldPhotos || String(span[COL.PHOTOS - COL.REM] || '');
    found.copies.push({ sheet: sheet, row: r });
  };
  const scanTab = function (sh) {
    let r = findQuoteRow_(sh, quoteNo);
    while (r > 0) {
      collect(sh, r);
      r = findQuoteRowFrom_(sh, quoteNo, r + 1);
    }
  };
  const sheets = ss.getSheets();
  const grids = quoteTabGrids_(ss, sheets, [[COL.QN, COL.QN]]);
  sheets.forEach(function (other, i) {
    if (grids) {
      if (!grids[i]) {
        if (rescueClobberedHeader_(other)) scanTab(other);
        return;
      }
      const col = grids[i][0];
      for (let r = 1; r < col.length; r++) {
        if (String(col[r][0]) === String(quoteNo)) collect(other, r + 1);
      }
      return;
    }
    if (other.getRange(1, 3).getValue() !== 'Quote #' && !rescueClobberedHeader_(other)) return;
    scanTab(other);
  });
  return found;
}

/* ======================= EVERY TAB IN ONE TRIP ==========================
   Each getRange/getValue/getLastRow is its own round trip to Google, and each
   costs about the same whether it fetches one cell or ten thousand. A scan of
   the quote tabs asked three or four of them PER TAB — is this a quote tab,
   where does it end, then the columns — so the storage view, the search and a
   cold quote lookup paid for every tab in the spreadsheet one trip at a time.

   The Sheets advanced service answers all of it in `values.batchGet`. The
   service tracker has run the same kind of read in production since Sep 2026.

   It FAILS SAFE: no service, not authorised, a refused call or an answer of the
   wrong shape returns null, and every caller falls back to the reads it always
   did. The price of the service being unavailable is the old speed, never a
   different answer. The first refusal switches it off for the rest of the
   execution rather than paying for the same failure on every tab.

   TWO trips, not one, on purpose. The first asks every tab for its header cell
   (C1); the second reads only the tabs that say 'Quote #'. Reading the spans of
   every tab in one go would drag the whole Activity Log, the backups and the
   deleted-quote archive across the wire to be thrown away — the per-tab code
   never read those past their header, and neither does this.

   `spans` are [firstCol, lastCol] pairs. The answer is aligned with `sheets`:
   null for a tab that is not a quote tab, otherwise one grid per span, from
   ROW 1 to the last row any span returned, padded to full width with '' — the
   same shape getValues gives. UNFORMATTED_VALUE, so a balance comes back a
   number exactly as getValues returns it. Dates come back as display text
   rather than Date objects, which is why no caller of this reads a date column.

   It flushes first: the API reads Google's copy directly and would not see a
   write this execution is still holding (the save a `withQuote` read follows). */
let _tabGridsOff_ = false;
function colA1_(n) {
  if (!(n >= 1 && n <= 26)) throw new Error('colA1_ only covers A..Z');
  return String.fromCharCode(64 + n);
}
function tabA1_(sh) { return "'" + String(sh.getName()).replace(/'/g, "''") + "'!"; }
/* Which route the last grid read took: 'batch' (the Sheets API, two trips
   for the whole spreadsheet), 'tabs' (one getSheetValues per tab) or '' (no
   read yet). Reported on console replies as `reads`, because the fallback is
   SILENT by design and a phone at the harbor cannot tell a fast path that is
   working from a slow one that is quietly running instead. */
let _gridsRoute_ = '';
function quoteTabGrids_(ss, sheets, spans) {
  if (!sheets.length || !spans.length) return null;
  const fast = quoteTabGridsBatch_(ss, sheets, spans);
  if (fast) { _gridsRoute_ = 'batch'; return fast; }
  const slow = quoteTabGridsSlow_(ss, sheets, spans);
  _gridsRoute_ = slow ? 'tabs' : '';
  return slow;
}
/* The fallback, rewritten (Sep 2026) after Harbor Haul Out was clocked at
   fifty seconds for one storage view. The old fallback lived in every caller
   and cost three or four trips PER TAB — is this a quote tab, where does it
   end, then each column span — and at the second or so a Sheets trip costs
   from a web-app request, ten tabs was most of a minute. getSheetValues(-1)
   is ONE trip per tab and returns every populated row, so the header test and
   every span come out of the same answer. A non-quote tab is read whole rather
   than to its header, which is the price of one trip instead of two; the only
   big one is the Activity Log, and it is a few hundred short rows.
   Returns the same shape as the batch read. `null` only when the sheet object
   cannot do it (a stub without getSheetValues), so every caller's own per-tab
   fallback still exists behind this one. */
function quoteTabGridsSlow_(ss, sheets, spans) {
  if (typeof sheets[0].getSheetValues !== 'function') return null;
  let maxCol = 0;
  spans.forEach(function (sp) { if (sp[1] > maxCol) maxCol = sp[1]; });
  const out = sheets.map(function () { return null; });
  sheets.forEach(function (sh, i) {
    const all = sh.getSheetValues(1, 1, -1, maxCol) || [];
    if (!all.length || all[0][COL.QN - 1] !== 'Quote #') return;
    out[i] = spans.map(function (sp) {
      const w = sp[1] - sp[0] + 1;
      return all.map(function (r) {
        const row = new Array(w);
        for (let c = 0; c < w; c++) {
          const v = r[sp[0] - 1 + c];
          row[c] = (v === undefined || v === null) ? '' : v;
        }
        return row;
      });
    });
  });
  return out;
}
function quoteTabGridsBatch_(ss, sheets, spans) {
  if (_tabGridsOff_) return null;
  if (typeof Sheets === 'undefined' || !Sheets.Spreadsheets || !Sheets.Spreadsheets.Values) return null;
  try {
    SpreadsheetApp.flush();
    const opt = { majorDimension: 'ROWS', valueRenderOption: 'UNFORMATTED_VALUE',
                  dateTimeRenderOption: 'FORMATTED_STRING' };
    const heads = Sheets.Spreadsheets.Values.batchGet(ss.getId(), Object.assign({
      ranges: sheets.map(function (sh) { return tabA1_(sh) + colA1_(COL.QN) + '1'; }) }, opt));
    const hv = (heads && heads.valueRanges) || [];
    if (hv.length !== sheets.length) { _tabGridsOff_ = true; return null; }
    const quoteIdx = [];
    hv.forEach(function (r, i) {
      if ((((r && r.values) || [])[0] || [])[0] === 'Quote #') quoteIdx.push(i);
    });
    const out = sheets.map(function () { return null; });
    if (!quoteIdx.length) return out;
    const ranges = [];
    quoteIdx.forEach(function (i) {
      spans.forEach(function (sp) { ranges.push(tabA1_(sheets[i]) + colA1_(sp[0]) + '1:' + colA1_(sp[1])); });
    });
    const res = Sheets.Spreadsheets.Values.batchGet(ss.getId(), Object.assign({ ranges: ranges }, opt));
    const vr = (res && res.valueRanges) || [];
    if (vr.length !== ranges.length) { _tabGridsOff_ = true; return null; }
    quoteIdx.forEach(function (sheetIdx, k) {
      const raw = spans.map(function (sp, j) { return vr[k * spans.length + j].values || []; });
      let height = 0;
      raw.forEach(function (g) { if (g.length > height) height = g.length; });
      out[sheetIdx] = raw.map(function (g, j) {
        const w = spans[j][1] - spans[j][0] + 1;
        const grid = [];
        for (let r = 0; r < height; r++) {
          const src = g[r] || [];
          const row = new Array(w);
          for (let c = 0; c < w; c++) row[c] = (src[c] === undefined || src[c] === null) ? '' : src[c];
          grid.push(row);
        }
        return grid;
      });
    });
    return out;
  } catch (e) {
    _tabGridsOff_ = true;
    return null;
  }
}

/* ---------- PDF generation & Drive archive ---------- */

/* The PDF this execution last filed, kept so the email that follows does not
   have to go and fetch it back. Payment, adjustment and customer-save all do
   the same thing: build the PDF, then attach it to a message seconds later.
   getPdfBlob_ used to answer that by searching Drive and downloading the file
   again — a round trip we had already paid for, and a race, because Drive's
   index is not instant and the search could still be handing back the copy
   savePdf_ had just trashed. */
let _freshPdf_ = null;

function savePdf_(d) {
  try {
    const folder = seasonFolderFor_(d);
    const fileName = (d.quoteNo || 'quote') + ' — ' + (d.owner || 'Unknown') + '.pdf';
    /* Replace any previous PDF for this quote number, in EVERY season folder
       rather than only the one we are about to write to. A quote whose
       pricing became final changes folder, and the copy left behind in the
       old one would be a second PDF for the same quote carrying a different
       total — with nothing to say which is current. */
    trashQuotePdfs_(d.quoteNo);

    const blob = Utilities.newBlob(quoteHtml_(d), MimeType.HTML, fileName)
                          .getAs(MimeType.PDF)
                          .setName(fileName);
    const file = folder.createFile(blob);
    _freshPdf_ = { qn: String(d.quoteNo || ''), blob: blob };
    return file.getUrl();
  } catch (err) {
    console.error('PDF save failed: ' + err);
    return ''; // logging still proceeds without the PDF
  }
}

/* ============ WHICH SEASON FOLDER A QUOTE'S PAPERWORK LIVES IN ============
   ---------------------------------------------------------------------------
   Chris's rule: a quote filed under the season whose rates it is ACTUALLY
   priced at. While PRICES still holds 2025-2026 numbers every quote we hand
   out is an estimate at last season's rates, so it belongs in last season's
   folder — except one. We negotiated a real 2026-2027 price for a specific
   customer, and that quote is a current quote, not an estimate, so it files
   under 2026-2027 today.

   QUOTE_RATE_OVERRIDES is already the record of "we agreed a price for this
   one in real money", so it decides this. A second flag would be a second
   thing to remember, and the one that gets forgotten.

   At the rollover `PRICING.provisional` goes false, every quote becomes
   current, and all of them file under 2026-2027 from then on. Because
   saveQuoteRow_ regenerates the PDF on every write, the season re-price
   re-files the whole season by itself — nothing to move by hand. */

/* Folder names are NOT derived from the label by one formatter, on purpose.
   "Winter Quotes 2025-26" already exists with a season of PDFs in it and its
   URLs are stored on the sheet, so renaming it would break every stored link;
   it keeps its short spelling. Everything from 2026-2027 on uses the long
   form, which matches the spreadsheet name and the season labels on the page
   and in emails. A season not listed here still gets a sane folder rather
   than landing somewhere silently wrong. */
const SEASON_FOLDERS_ = {
  '2025-2026': DRIVE_FOLDER_NAME,          // 'Winter Quotes 2025-26' — the existing one
  '2026-2027': 'Winter Quotes 2026-2027'
};
function seasonFolderName_(label) {
  /* The season labels use an EN DASH (2025–2026); folder names use a hyphen.
     Normalising first is what stops '2025–2026' missing the table and quietly
     creating a second, near-identically-named folder next to the real one. */
  const key = String(label || '').replace(/[\u2012-\u2015\u2212]/g, '-').trim();
  return SEASON_FOLDERS_[key] || ('Winter Quotes ' + (key || 'unfiled'));
}

/* The season whose rates this quote is priced at — see the rule above. */
function quoteRateSeason_(d) {
  if (!PRICING.provisional) return PRICING.ratesLabel;   // the card landed; everything is current
  const qn = d && d.quoteNo;
  if (qn && QUOTE_RATE_OVERRIDES[qn]) return PRICING.nextLabel;   // a negotiated, real price
  return PRICING.ratesLabel;                             // an estimate at last season's rates
}

function folderByName_(name) {
  const it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

/* The folder for THIS quote's paperwork. */
function seasonFolderFor_(d) {
  return folderByName_(seasonFolderName_(quoteRateSeason_(d)));
}

/* Every season folder a quote's paperwork could be sitting in. Used when
   LOOKING for something rather than filing it: a quote that has changed
   folder must still be findable in the one it came from, or an email quietly
   goes out with no PDF on it. */
function allSeasonFolderNames_() {
  const seen = {}, out = [];
  const add = function (n) { if (n && !seen[n]) { seen[n] = 1; out.push(n); } };
  Object.keys(SEASON_FOLDERS_).forEach(function (k) { add(SEASON_FOLDERS_[k]); });
  add(seasonFolderName_(PRICING.ratesLabel));
  add(seasonFolderName_(PRICING.nextLabel));
  return out;
}

/* The CURRENT season's folder, for things that belong to the season rather
   than to one quote — the pre-restore snapshot, for instance. Follows the
   rollover automatically; today it resolves to the same folder it always has. */
function getFolder_() {
  return folderByName_(seasonFolderName_(PRICING.ratesLabel));
}

function esc_(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function usd_(n) {
  n = Number(n || 0);
  return '$' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/* ================= MANUAL QUOTE ADJUSTMENTS =================
 * In the spreadsheet: click any cell in a quote's row, then use the
 * "Quest Quotes" menu -> "Adjust selected quote...". Enter an amount
 * (negative for discounts, e.g. -50 for a courtesy discount) and a
 * description. The quote's totals, PDF, and spreadsheet row update, and
 * the customer is emailed the revised quote automatically if we have
 * their email address. Run repeatedly for multiple adjustments. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Quest Quotes')
    .addItem('Adjust selected quote (no email)…', 'adjustSelectedQuote')
    .addItem('Adjust & email customer…', 'adjustAndEmail')
    .addItem('Email updated quote to customer…', 'emailUpdatedQuote')
    .addItem('Email quote / invoice to customer (not "updated")', 'emailInvoicePlain')
    .addItem('Show customer link for selected quote…', 'showQuoteLink')
    .addItem('Edit / remove line items…', 'editLineItems')
    .addItem('Price a quote request…', 'priceQuoteRequest')
    .addSeparator()
    .addItem('Record payment / deposit…', 'recordPayment')
    .addItem('Add late fee…', 'addLateFee')
    .addItem('Send late-fee warning email…', 'sendLateFeeWarning')
    .addSeparator()
    .addItem('Create / open photo folder…', 'photoFolder')
    .addItem('Send "We have your unit" email…', 'sendStoredEmail')
    .addItem('Send end-of-season note (this quote)…', 'sendFallNote')
    .addItem('Send end-of-season note to ALL…', 'sendFallNoteAll')
    .addItem('Send spring relaunch alert (this quote)…', 'sendSpringAlert')
    .addItem('Send spring relaunch alert to ALL stored…', 'sendSpringAlertAll')
    .addItem('Send "You\'re up next" email…', 'sendUpNextEmail')
    .addItem('Send "Back in the water" email…', 'sendSplashEmail')
    .addToUi();
}

function recomputeTotals_(d) {
  /* The Heritage Harbor slipholder discount is tiered on the services total,
     so it is worked out again here — the one place every mutation already
     passes through — rather than in each of them. Remove a service anywhere
     (line editor, customer re-save, re-measure, re-price) and an approved
     tiered discount follows the new total; a staff-fixed one stays put. With
     no approval in the journal this only strips a stale line. */
  d.lines = withHhoDiscount(d.lines || [], effectiveState_(d) || d.state || {}, d.manual && d.manual.hho);
  const newTotal = (d.lines || []).reduce(function (a, l) { return a + Number(l.amt || 0); }, 0);
  const depBase = Number(d.depositBase || d.deposit || 0);
  d.total = newTotal.toFixed(2);
  d.deposit = Math.min(depBase, newTotal).toFixed(2);
  d.totalCC = (newTotal * (1 + ADJ_CC_PCT / 100)).toFixed(2);
  d.totalLate = (newTotal * (1 + ADJ_LATE_PCT / 100)).toFixed(2);
  d.totalLateCC = (newTotal * (1 + ADJ_LATE_PCT / 100) * (1 + ADJ_CC_PCT / 100)).toFixed(2);
  d.items = (d.lines || []).map(function (l) { return l.label + ': ' + (l.amt ? usd_(l.amt) : 'incl.'); }).join('\n');
}

/* The manual-ops journal (d.manual) records every staff change so it can be
 * re-applied whenever the page rebuilds the quote from wizard selections:
 *   manual.removed:     [label, ...]                    lines deleted
 *   manual.edits:       [{label, newAmt, newLabel}]     lines changed (label = original wizard label)
 *   manual.priced:      [{rqLabel, label, amt, sec, status, ...}] quote-requests given a price;
 *                       only status 'accepted' (or none — priced before approvals) is a line.
 *                       pending / call / declined wait on the customer — offerDecide_
 *   manual.adjustments: [{label, amt}]                  added charge/discount lines
 *   manual.services:    {stateKey: value}               services staff added or took off from
 *                       the console (SERVICE_MENU) — applied by effectiveState_, priced by the engine
 *   manual.hho:         {status, amt, by, at}           slipholder discount approval —
 *                       replayed by recomputeTotals_, see hhoDiscountLine in the engine */
function applyManualOps_(d) {
  const m = d.manual;
  const res = { applied: 0, skipped: 0, notes: [] };
  if (!m) { recomputeTotals_(d); return res; }
  d.lines = d.lines || [];
  (m.removed || []).forEach(function (lb) {
    const i = d.lines.findIndex(function (l) { return l.label === lb; });
    if (i > -1) { d.lines.splice(i, 1); res.applied++; }
    else { res.skipped++; res.notes.push('removal of "' + lb + '"'); }
  });
  (m.edits || []).forEach(function (e2) {
    const l = d.lines.find(function (x) { return x.label === e2.label; });
    if (l) {
      if (e2.newAmt != null) { l.amt = Number(e2.newAmt); l.calc = ''; }
      if (e2.newLabel) l.label = e2.newLabel;
      res.applied++;
    } else { res.skipped++; res.notes.push('edit of "' + e2.label + '"'); }
  });
  (m.priced || []).forEach(function (pr) {
    /* A priced request is only a LINE once the customer accepts it
       (offerOnQuote, in the engine — the page's replay asks the same thing).
       Pending, call-me and declined quotes still close the open request: they
       have a price, so nobody is asked to price them again. */
    if (offerOnQuote(pr)) {
      d.lines.push({ sec: pr.sec || 'Additional services', label: pr.label, calc: '', amt: Number(pr.amt), desc: '' });
      res.applied++;
    }
    if (d.quotesRequested) {
      d.quotesRequested = String(d.quotesRequested).split('; ').filter(function (x) { return x !== pr.rqLabel; }).join('; ');
    }
  });
  (m.adjustments || []).forEach(function (a) {
    d.lines.push({ sec: 'Adjustments', label: a.label, calc: '', amt: Number(a.amt), desc: '' });
    res.applied++;
  });
  recomputeTotals_(d);
  return res;
}

/* Migration: adjustments made before the journal feature live only in d.lines.
 * Rebuild journal entries from any Adjustments-section lines it doesn't know. */
function reconcileManual_(d) {
  const adjLines = (d.lines || []).filter(function (l) { return l.sec === 'Adjustments'; });
  if (!adjLines.length) return false;
  const m = ensureManual_(d);
  let changed = false;
  adjLines.forEach(function (l) {
    const known = m.adjustments.some(function (a) { return a.label === l.label && Number(a.amt) === Number(l.amt); });
    if (!known) { m.adjustments.push({ label: l.label, amt: Number(l.amt) }); changed = true; }
  });
  return changed;
}

function ensureManual_(d) {
  d.manual = d.manual || {};
  d.manual.removed = d.manual.removed || [];
  d.manual.edits = d.manual.edits || [];
  d.manual.priced = d.manual.priced || [];
  d.manual.adjustments = d.manual.adjustments || [];
  return d.manual;
}

function originalLabelFor_(m, current) {
  const e2 = (m.edits || []).find(function (x) { return x.newLabel === current; });
  return e2 ? e2.label : current;
}

/* ================= SAVE-TIME PRICE CROSS-CHECK =================
 * The page and this script now run the SAME rules (see the engine block near
 * the top), so the server can price a quote itself instead of trusting the
 * browser's arithmetic. Two things follow from that.
 *
 * 1. THE LINE ITEMS ARE REBUILT FROM THE CUSTOMER'S OWN SELECTIONS.
 *    CLAUDE.md section 4 describes the intended flow: "the page recomputes
 *    clean lines from their selections, and applyManualOps_() replays every
 *    staff change on top". Until the server had an engine that could only be
 *    half true -- the page posts lines it has ALREADY replayed the journal
 *    onto, and this script then replayed it a second time. Adjustments and
 *    priced requests were appended twice (the total went UP on every customer
 *    re-save), while removals and edits could not find their targets and were
 *    reported as "could NOT re-apply -- REVIEW", which is why that warning
 *    could fire on quotes where nothing was actually wrong.
 *
 *    Rebuilding clean lines here means the journal is applied exactly once, by
 *    this script, where the official copy lives.
 *
 * 2. DISAGREEMENT IS REPORTED, NOT BANKED. If the server's figure differs from
 *    what the page saved, the save still completes with the server's number and
 *    a drift note rides along on the service@ notification. A stale browser
 *    tab, a hand-edited payload, or a future rule change that lands in one copy
 *    of the engine and not the other all surface here instead of quietly
 *    moving money.
 *
 * Fails open by design: a payload with no usable state -- an older quote, or
 * anything that reaches doPost without the wizard state -- keeps exactly the
 * behavior it had before.
 */
/* The state the quote is actually priced at.
 *
 * d.state is what the CUSTOMER selected. manual.measured is what QUEST
 * measured or assigned afterwards -- a re-measured beam, a storage location we
 * moved them to. The override lives in the journal, not in d.state, for the
 * reason every other staff change does (CLAUDE.md section 4): the customer page
 * posts its own state on the next save, and anything written into d.state would
 * be replaced by whatever is still typed in their browser. Keeping the two
 * apart also means we can always still see what they originally told us.
 */
function effectiveState_(d) {
  const base = (d && d.state) || null;
  if (!base) return null;
  const meas = d.manual && d.manual.measured;
  const svc  = d.manual && d.manual.services;
  const pen  = d.manual && d.manual.penalties;
  if (!meas && !svc && !pen) return base;
  const s = JSON.parse(JSON.stringify(base));
  if (meas) Object.keys(meas).forEach(function (k) { s[k] = meas[k]; });
  /* Services staff added or took off from the console (SERVICE_MENU in the
     engine). Same overlay, same reason: the customer's page posts its own
     state on their next save, and a service written into d.state would be
     undone by whatever is still ticked in their browser. Whatever is in here
     is Quest's decision and wins over the customer's answer — on or off. */
  if (svc) Object.keys(svc).forEach(function (k) { s[k] = svc[k]; });
  /* Penalties last, so a later re-measure cannot quietly drop one. They ride
     the same overlay as measurements rather than getting their own line-
     building code: the engine already knows how to price a pumpout and a late
     retrieval, so a rate change flows through and a re-price keeps them. And
     like every other staff change they live in the journal, never in
     d.state — that is the customer's own answer and stays theirs. */
  if (pen) Object.keys(pen).forEach(function (k) { if (pen[k]) s[k] = true; });
  return s;
}

/* The two charges that are penalties rather than choices: the customer is not
   offered them on the quote page, staff apply them when they are earned. */
const PENALTY_KEYS_ = { pumpout: 'Pumpout service charge',
                        lateRetrieval: 'Late retrieval surcharge' };

/* Late sign-up (Chris, Nov 2026): "in case someone signs up late I don't
   want to send something and make them sound already late if I just haven't
   reached out or they just inquired." Wording only -- no money moves, the
   status column keeps what it said -- but the PDF is rebuilt so the copy
   attached to the next email matches. */
function adminLateSignup(token, qn, on) {
  const who = requireAuth_(token, 'adjust');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const want = !!on;
  if (lateSignupOf_(d) === want) return { ok: 1, on: want, msg: 'Already ' + (want ? 'marked' : 'not marked') + ' as a late sign-up.' };
  const m = ensureManual_(d);
  if (want) m.lateSignup = true; else delete m.lateSignup;
  saveQuoteRow_(ctx, String(ctx.sh.getRange(ctx.rowNum, COL.STATUS).getValue() || '') || undefined);
  auditLog_(who.name, (want ? 'Marked ' : 'Unmarked ') + qn + ' as a late sign-up');
  return { ok: 1, on: want, msg: want
    ? 'Marked as a late sign-up: past the pay-by date its balance now reads "due now", not "was due". The customer has not been emailed.'
    : 'No longer a late sign-up: past the pay-by date its balance reads "was due" again.' };
}

function adminPenalty(token, qn, which, on) {
  const who = requireAuth_(token, 'adjust');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const key = String(which || '');
  if (!PENALTY_KEYS_.hasOwnProperty(key)) return { ok: 0, error: 'Unknown charge.' };
  const d = ctx.d;
  if (!d.state) return { ok: 0, error: 'This quote is too old to re-price automatically.' };
  const m = ensureManual_(d);
  m.penalties = m.penalties || {};
  const want = !!on;
  if (m.penalties[key] === want) {
    return { ok: 1, msg: PENALTY_KEYS_[key] + ' was already ' + (want ? 'applied' : 'off') + '.', total: usd_(d.total) };
  }
  const before = Number(d.total || 0);
  m.penalties[key] = want;
  rebuildLinesFromState_(d);
  recomputeTotals_(d);
  saveQuoteRow_(ctx);
  const after = Number(d.total || 0);
  auditLog_(who.name, (want ? 'Applied ' : 'Removed ') + PENALTY_KEYS_[key] + ' on ' + qn +
    ' — total ' + usd_(before) + ' -> ' + usd_(after));
  return { ok: 1, msg: PENALTY_KEYS_[key] + (want ? ' applied. ' : ' removed. ') +
    'Total ' + usd_(before) + ' \u2192 ' + usd_(after) + '. The customer has not been emailed.',
    total: usd_(after), on: want };
}

/* ---- Adding or removing services from the console ----
   The catalogue is SERVICE_MENU in the engine: every entry is the state key the
   customer's own control writes, so a service added here is priced by the same
   rules, follows a re-measure, and re-prices at next season's rates. It rides
   the manual journal as `manual.services` — never d.state — for the reason
   every other staff change does (effectiveState_).

   A value in the journal is Quest's decision and wins over the customer's
   answer either way: staff can add a powerwash the customer phoned in, or
   take off the detailing they decided against. */
function serviceMenuFor_(kind) {
  return SERVICE_MENU.filter(function (m) { return m.units.indexOf(String(kind || '')) > -1; });
}
function serviceItem_(key, kind) {
  return serviceMenuFor_(kind).filter(function (m) { return m.key === key; })[0] || null;
}
/* One value, cleaned to the shape the engine reads for that kind of item.
   A count of '' is refused rather than read as 0 — Number('') is 0, and an
   emptied box would silently delete a charge. Zero has to be typed. */
function cleanServiceValue_(item, v) {
  if (item.kind === 'flag') {
    if (typeof v === 'string') return ['1', 'true', 'on', 'yes'].indexOf(v.trim().toLowerCase()) > -1;
    return !!v;
  }
  if (item.kind === 'count') {
    const txt = (v === null || v === undefined) ? '' : String(v).trim();
    if (txt === '') throw new Error('Enter a number for ' + item.label + ' (type 0 to take it off).');
    const n = Number(txt);
    if (!isFinite(n) || n < 0 || n !== Math.floor(n)) throw new Error('Enter a whole number for ' + item.label + '.');
    if (n > 20) throw new Error(n + ' for ' + item.label + ' looks wrong. Check before saving.');
    return n;
  }
  if (item.kind === 'choice') {
    const val = String(v || '');
    if (!(item.options || []).some(function (o) { return o[0] === val; })) throw new Error('Pick an option for ' + item.label + '.');
    return val;
  }
  throw new Error('Unknown service kind.');
}
/* `changes` is { key: value } from the console. Only keys on this unit's menu
   are accepted, and a change to the exact value already in force is dropped
   so the journal only ever holds what somebody actually decided. Throws on a
   bad value; the caller turns that into the console's error message. */
function sanitizeServices_(changes, st) {
  const out = {};
  const kind = String((st && st.unit) || '');
  Object.keys(changes || {}).forEach(function (k) {
    const item = serviceItem_(k, kind);
    if (!item) throw new Error('"' + k + '" is not a service that can be added to this unit.');
    const v = cleanServiceValue_(item, changes[k]);
    const cur = item.kind === 'flag' ? !!st[k] : item.kind === 'count' ? Number(st[k] || 0) : String(st[k] || 'none');
    if (v !== cur) out[k] = v;
  });
  /* A dependent service with nothing to depend on would price at nothing and
     confuse everyone: say so instead. Checked against the state as it will be
     AFTER this change, so turning both on in one go is fine. */
  Object.keys(out).forEach(function (k) {
    const item = serviceItem_(k, kind);
    if (!item.needs) return;
    const on = item.kind === 'count' ? out[k] > 0 : !!out[k];
    const parentOn = out[item.needs] !== undefined ? !!out[item.needs] : !!st[item.needs];
    if (on && !parentOn) {
      const parent = serviceItem_(item.needs, kind);
      throw new Error(item.label + ' needs "' + (parent ? parent.label : item.needs) + '" on as well.');
    }
  });
  return out;
}
/* The hint beside each control: the flat rate, the per-foot rate, or what a
   quote request is. Display only; the engine prices from PRICES itself. */
function serviceHint_(item, st) {
  if (item.request) return item.key === 'impeller' && PRICES.impellerStartingAt
    ? 'quoted \u2014 from ' + usd_(PRICES.impellerStartingAt) : 'quoted after';
  if (item.price) return usd_(PRICES[item.price]) + (item.kind === 'count' ? ' each' : '');
  if (item.perFt) {
    if (item.key === 'acidWash') return usd_(PRICES.acidNarrowFt) + '/ft, ' + usd_(PRICES.acidWideFt) + '/ft over ' + RULES.acidBeamMax + "' beam";
    return usd_(PRICES[item.perFt]) + '/ft';
  }
  if (item.key === 'wrap') {
    const w = wrapAuto(st || {});
    return w.amt == null ? 'needs LOA' + (st && st.loa ? ' & beam' : '') : usd_(w.amt);
  }
  return '';
}
/* Everything the console's services card needs to draw itself pre-filled
   with what is in force now, and to say which of it is Quest's doing. */
function servicesInfo_(d) {
  const st = effectiveState_(d);
  if (!st) return { editable: false, why: 'This quote was saved before selections were stored, so services can\'t be added automatically. Use the Adjustment card.' };
  const kind = String(st.unit || '');
  const menu = serviceMenuFor_(kind);
  if (!menu.length) return { editable: false, why: 'A ' + (kind === 'golf' ? 'golf cart' : kind === 'ebike' ? 'e-bike' : kind) + ' is one flat storage line — there are no services to add. Use the Adjustment card for anything extra.' };
  const svc = (d.manual && d.manual.services) || {};
  const cust = (d.manual && d.manual.customerState) || d.state || {};
  const valOf = function (item, src) {
    return item.kind === 'flag' ? !!src[item.key] : item.kind === 'count' ? Number(src[item.key] || 0) : String(src[item.key] || 'none');
  };
  const hhoI = hhoInfo_(d);
  return {
    editable: true, unitKind: kind,
    /* The slipholder discount is not a menu item — it is an approval — but the
       customer who forgot to mention their slip is fixed from this card. */
    hho: { offer: !hhoI.asked && hhoI.status === 'pending', asked: hhoI.asked, status: hhoI.status, tier: hhoI.tier, slip: hhoI.slip },
    items: menu.map(function (item) {
      return {
        key: item.key, label: item.label, kind: item.kind, group: item.group,
        options: item.options || null, needs: item.needs || '', note: item.note || '',
        request: !!item.request,
        value: valOf(item, st),
        customerValue: valOf(item, cust),
        byStaff: svc.hasOwnProperty(item.key),
        hint: serviceHint_(item, st)
      };
    })
  };
}
/* Price the change on a copy and report the line diff. Writes nothing:
   verify.sh holds it to that. */
function servicesProposal_(d, changes) {
  const before = effectiveState_(d);
  if (!before) return { ok: 0, error: 'This quote has no stored selections, so services can\'t be added automatically. Use the Adjustment card instead.' };
  const clean = sanitizeServices_(changes, before);
  if (!Object.keys(clean).length) return { ok: 0, error: 'Nothing changed.' };

  const beforeLines = (d.lines || []).map(function (l) { return { label: l.label, amt: Number(l.amt || 0) }; });
  const beforeTotal = Number(d.total || 0);
  const beforeRq = String(d.quotesRequested || '').split('; ').filter(function (x) { return x; });

  const clone = JSON.parse(JSON.stringify(d));
  const m = ensureManual_(clone);
  m.services = Object.assign({}, m.services || {}, clean);
  const cross = rebuildLinesFromState_(clone);
  if (!cross.rebuilt) return { ok: 0, error: 'Could not re-price: ' + cross.reason };
  applyManualOps_(clone);

  const afterLines = (clone.lines || []).map(function (l) { return { label: l.label, amt: Number(l.amt || 0) }; });
  const afterTotal = Number(clone.total || 0);
  const afterRq = String(clone.quotesRequested || '').split('; ').filter(function (x) { return x; });
  const paid = paymentsTotal_(d);
  const b = afterTotal - paid;
  return {
    ok: 1,
    changes: clean,
    diff: lineDiff_(beforeLines, afterLines),
    requestsOpened: afterRq.filter(function (x) { return beforeRq.indexOf(x) < 0; }),
    requestsClosed: beforeRq.filter(function (x) { return afterRq.indexOf(x) < 0; }),
    /* The engine asks for a missing measurement rather than pricing a guess —
       "LOA for powerwash" — and the console has to be able to say that. */
    need: cross.need || [],
    beforeTotal: usd_(beforeTotal), afterTotal: usd_(afterTotal),
    delta: (afterTotal - beforeTotal >= 0 ? '+' : '\u2212') + usd_(Math.abs(afterTotal - beforeTotal)),
    deltaNum: Math.round((afterTotal - beforeTotal) * 100) / 100,
    paid: usd_(paid),
    newBalance: b < -0.005 ? 'CREDIT ' + usd_(-b) : usd_(Math.max(0, b))
  };
}
function adminServicesPreview(token, qn, changes) {
  requireAuth_(token, 'adjust');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  try { return servicesProposal_(ctx.d, changes); }
  catch (err) { return { ok: 0, error: String(err.message || err) }; }
}
function adminServicesApply(token, qn, changes) {
  const who = requireAuth_(token, 'adjust');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const st = effectiveState_(d);
  if (!st) return { ok: 0, error: 'This quote has no stored selections, so services can\'t be added automatically. Use the Adjustment card instead.' };
  let clean;
  try { clean = sanitizeServices_(changes, st); }
  catch (err) { return { ok: 0, error: String(err.message || err) }; }
  if (!Object.keys(clean).length) return { ok: 0, error: 'Nothing changed.' };

  const beforeTotal = Number(d.total || 0);
  const beforeRq = String(d.quotesRequested || '').split('; ').filter(function (x) { return x; });
  const m = ensureManual_(d);
  /* Keep what the customer originally asked for, once, the same way a
     re-measure does: the page round-trips the effective state, so after their
     next save d.state carries our additions too. */
  if (!m.customerState && d.state) m.customerState = JSON.parse(JSON.stringify(d.state));
  m.services = Object.assign({}, m.services || {}, clean);

  const cross = rebuildLinesFromState_(d);
  if (!cross.rebuilt) return { ok: 0, error: 'Could not re-price: ' + cross.reason + '. Nothing was changed.' };
  applyManualOps_(d);
  saveQuoteRow_(ctx);

  const afterTotal = Number(d.total || 0);
  const afterRq = String(d.quotesRequested || '').split('; ').filter(function (x) { return x; });
  const opened = afterRq.filter(function (x) { return beforeRq.indexOf(x) < 0; });
  const said = Object.keys(clean).map(function (k) {
    const item = serviceItem_(k, st.unit);
    const v = clean[k];
    const label = item ? item.label : k;
    if (item && item.kind === 'flag') return (v ? '+ ' : '\u2212 ') + label;
    if (item && item.kind === 'choice') return label + ': ' + (((item.options || []).filter(function (o) { return o[0] === v; })[0] || [v, v])[1]);
    return label + ' \u00d7 ' + v;
  }).join(', ');
  const delta = afterTotal - beforeTotal;
  auditLog_(who.name, 'Services changed on ' + d.quoteNo + ': ' + said +
    ' \u00b7 ' + usd_(beforeTotal) + ' \u2192 ' + usd_(afterTotal) +
    (opened.length ? ' \u00b7 request opened: ' + opened.join('; ') : ''));
  const paid = paymentsTotal_(d);
  const bal = afterTotal - paid;
  return {
    ok: 1,
    msg: said + '. ' + usd_(beforeTotal) + ' \u2192 ' + usd_(afterTotal) +
      ' (' + (delta >= 0 ? '+' : '\u2212') + usd_(Math.abs(delta)) + ').' +
      (opened.length ? ' Quote request opened for ' + opened.join(', ') + ' \u2014 price it under Line items.' : '') +
      ' No email sent yet.',
    total: usd_(afterTotal),
    balance: bal < -0.005 ? 'CREDIT ' + usd_(-bal) : usd_(Math.max(0, bal)),
    requestsOpened: opened
  };
}

/* ---- Heritage Harbor slipholder discount (console) ----
   The customer only says they are a slipholder and which slip; the quote page
   shows no discount and no amount. Staff see the tier's suggestion here and
   approve it, change it, or remove it. The decision is journalled as
   manual.hho and applied by recomputeTotals_ — see hhoDiscountLine in the
   engine for what `amt` null vs a number means. Nobody is emailed. */
function hhoInfo_(d) {
  const st = effectiveState_(d) || d.state || {};
  const op = (d.manual && d.manual.hho) || null;
  const lines = d.lines || [];
  const base = hhoServicesTotal(lines);
  const tier = hhoDiscountFor(base);
  const cur = lines.find(function (l) { return l.hho; });
  const fixed = !!(op && op.amt != null);
  return {
    asked: !!st.hho,
    slip: String((st.slipNo !== undefined ? st.slipNo : d.slipNo) || '').trim(),
    status: op ? op.status : 'pending',
    fixed: fixed, fixedAmt: fixed ? Number(op.amt) : null,
    base: usd_(base), tier: tier,
    applied: cur ? Math.abs(Number(cur.amt || 0)) : 0,
    by: (op && op.by) || '', at: (op && op.at) || '',
    /* A slipholder discount typed in by hand through the Adjustment card
       before this card existed would stack with an approval here. */
    lookalike: lines.filter(function (l) {
      return l.sec === 'Adjustments' && /heritage|slip\s*-?holder/i.test(l.label);
    }).map(function (l) { return l.label + ' (' + usd_(l.amt) + ')'; }),
    tiers: RULES.hhoTiers
  };
}

/* One decision, three ways in: the console card, the console line editor and
   the sheet-menu line editor. Mutates d and re-totals; the caller saves. */
function hhoSetDecision_(d, action, amt, byName) {
  const m = ensureManual_(d);
  const before = Number(d.total || 0);
  if (action === 'decline') {
    m.hho = { status: 'declined', amt: null, by: byName, at: new Date().toISOString() };
  } else if (action === 'approve') {
    let fixed = null;
    const raw = String(amt == null ? '' : amt).replace(/[$,\s]/g, '');
    if (raw !== '') {
      const a = Math.abs(Number(raw));
      if (!isFinite(a)) return { ok: 0, error: 'Enter a valid amount.' };
      if (a < 0.005) return { ok: 0, error: 'Enter an amount above $0 — or use Remove if there is no discount.' };
      /* Typing the tier's own figure means "the tier", which keeps following
         the total. Only a different figure is pinned. */
      const tier = hhoDiscountFor(hhoServicesTotal(d.lines));
      if (Math.abs(a - tier) > 0.005) fixed = Math.round(a * 100) / 100;
    }
    m.hho = { status: 'approved', amt: fixed, by: byName, at: new Date().toISOString() };
  } else {
    return { ok: 0, error: 'Unknown action.' };
  }
  recomputeTotals_(d);
  const after = Number(d.total || 0);
  const cur = (d.lines || []).find(function (l) { return l.hho; });
  const what = action === 'decline' ? 'Slipholder discount removed.'
    : cur ? 'Slipholder discount approved at ' + usd_(Math.abs(cur.amt)) +
            (m.hho.amt == null ? ' (follows the tier).' : ' (fixed).')
    : 'Slipholder discount approved, but the services total is under the lowest tier, so it is $0 for now.';
  return { ok: 1, msg: what + ' Total ' + usd_(before) + ' \u2192 ' + usd_(after) + '.', before: before, after: after };
}

function hhoLineEdit_(d, action, newAmt, byName) {
  return action === 'delete' ? hhoSetDecision_(d, 'decline', null, byName)
                             : hhoSetDecision_(d, 'approve', newAmt, byName);
}

/* A customer who forgot to say they are a slipholder: staff mark them as one
   and give the slip, from the Add or remove services card. Same journal as
   Keys & slip (manual.measured), never d.state, because the customer's browser
   re-posts hho:false and their own slip on the next save and would undo it.
   The discount is then approved at the tier like any other. Mutates d; the
   caller saves. */
function hhoAddForgotten_(d, slip, amt, byName) {
  const st = effectiveState_(d);
  if (!st) return { ok: 0, error: 'This quote has no stored selections, so this can\'t be added automatically. Use the Adjustment card instead.' };
  if (isLandUnit_({ unit: st.unit || d.unit })) return { ok: 0, error: 'The slipholder discount is for boats and jet skis in a Heritage Harbor slip.' };
  let keys;
  /* A blank box means "the slip already on the quote" — Keys & slip may have
     recorded it — rather than an error. */
  try { keys = sanitizeKeys_({ slipNo: String(slip || '').trim() || String(st.slipNo || d.slipNo || '') }); }
  catch (err) { return { ok: 0, error: String(err.message || err) }; }
  if (!keys.set.slipNo) return { ok: 0, error: 'Enter the slip number — the discount line names it.' };
  const m = ensureManual_(d);
  if (!m.customerState && d.state) m.customerState = JSON.parse(JSON.stringify(d.state));
  m.measured = Object.assign({}, m.measured || {}, { hho: true, slipNo: keys.set.slipNo });
  /* Re-run the engine so the slip on the quote follows, then approve. The
     rebuild prices at today's rates like every other console write. */
  const cross = rebuildLinesFromState_(d);
  if (cross.rebuilt) applyManualOps_(d);
  d.slipNo = keys.set.slipNo;
  return hhoSetDecision_(d, 'approve', amt, byName);
}

function adminHho(token, qn, action, amt, slip) {
  const who = requireAuth_(token, 'adjust');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const act = String(action || '');
  const r = act === 'add'
    ? hhoAddForgotten_(d, slip, amt, who.name)
    : hhoSetDecision_(d, act, amt, who.name);
  if (!r.ok) return r;
  saveQuoteRow_(ctx);
  auditLog_(who.name, (act === 'add' ? 'Slipholder added by staff (slip ' + String(d.slipNo || '') + ') on ' : 'Slipholder discount on ') + (d.quoteNo || qn) + ': ' + r.msg);
  return { ok: 1, msg: r.msg + ' The customer has not been emailed.', total: usd_(d.total), hho: hhoInfo_(d) };
}

function serverPrice_(d) {
  const st = effectiveState_(d);
  if (!st) return { ok: false, reason: 'no wizard state in payload' };
  let r;
  try {
    r = computeQuote(st);
  } catch (err) {
    return { ok: false, reason: 'engine threw: ' + (err && err.message ? err.message : err) };
  }
  if (!r || !r.lines) return { ok: false, reason: 'engine returned no lines' };
  /* Normalise to the exact shape the page posts, so a stored payload does not
     change shape depending on which side computed it. */
  const lines = r.lines.map(function (l) {
    const out = {
      sec: l.sec, label: l.label, calc: l.calc || '',
      amt: Number(l.amt || 0), desc: l.desc || ''
    };
    /* tbd marks a line that prices at 0 today but is not actually free, to be
       priced later by staff. Drop it here and the console and PDF print
       "incl." for something nobody has priced yet, which reads as "this is
       free" rather than "ask Quest." (The slipholder discount used to be one;
       it is now applied from the journal — hhoDiscountLine in the engine.) */
    if (l.tbd) out.tbd = true;
    return out;
  });
  return { ok: true, lines: lines, rq: r.rq || [], need: r.need || [], flags: r.flags || [], state: st };
}

/* Delete every copy of a quote except the first one already on `keepTab`.
 *
 * Row numbers are captured before any deletion, so they only stay valid if we
 * delete from the bottom up. Sorting the whole list by row descending does
 * that within each sheet (relative order inside a sheet is preserved), and
 * deletions in one sheet cannot disturb another's numbering.
 *
 * Returns the deleted entries, which is what makes it testable. */
function pruneQuoteCopies_(copies, keepTab) {
  const onKeep = copies.filter(function (c) { return c.sheet.getName() === keepTab; });
  const doomed = copies
    .filter(function (c) { return c.sheet.getName() !== keepTab; })
    .concat(onKeep.slice(1))
    .sort(function (a, b) { return b.row - a.row; });
  doomed.forEach(function (c) { c.sheet.deleteRow(c.row); });
  return doomed;
}

function linesTotal_(lines) {
  return (lines || []).reduce(function (a, l) { return a + Number(l.amt || 0); }, 0);
}

/* Replace the posted lines with the server's own. Call BEFORE applyManualOps_,
 * so the journal replays onto clean lines exactly once. */
function rebuildLinesFromState_(d) {
  const posted = Number(d.total || 0);
  const sp = serverPrice_(d);
  if (!sp.ok) return { rebuilt: false, reason: sp.reason, postedTotal: posted };
  d.lines = sp.lines;
  d.quotesRequested = sp.rq.join('; ');
  /* A staff re-measure or relocation changes what the sheet and PDF should
     say, so refresh both from the state that actually set the price. */
  d.dims = dimsString(sp.state);
  d.storageTab = storageTabFor(sp.state);
  /* Key location and slip number live at the top level of the payload, which
     is where the sheet, the storage sheets and the emails read them — but the
     customer's browser also holds its own copy and posts it on every save. Take
     them from the state that priced this quote so a staff correction survives
     the customer's next save, exactly as a re-measure does.

     Only ever UPGRADE here. An empty value in the state must not wipe a
     top-level one: older payloads carry a key location at the top level that
     never made it into `state`, and blanking those would quietly lose the only
     record of where the keys are. Deliberate clearing is the staff path's job
     (adminKeysApply), where blanking is what was actually asked for. */
  KEYFIELDS_.forEach(function (k) {
    const v = sp.state[k];
    if (v !== undefined && String(v).trim() !== '') d[k] = v;
  });
  /* Engine flags (e.g. a beam over the Inside limit) are advisory: they are
     recorded for staff, never acted on automatically. Relocating a customer's
     boat is a conversation, not a side effect of a save. */
  if (sp.flags.length) d._flags = sp.flags; else delete d._flags;
  /* Hand back the state that priced it: callers need it to describe what
     changed (the audit log and the console diff both do). */
  return { rebuilt: true, postedTotal: posted, serverRawTotal: linesTotal_(sp.lines), state: sp.state, need: sp.need || [] };
}

/* Compare AFTER the journal has been replayed: by then d.total is the server's
 * official figure and cross.postedTotal is what the browser believed. */
function driftNoteFor_(d, cross) {
  if (!cross || !cross.rebuilt) return '';
  const posted = Number(cross.postedTotal || 0);
  const server = Number(d.total || 0);
  const diff = server - posted;
  if (Math.abs(diff) <= 0.005) return '';
  return 'PRICE DRIFT — the quote page saved $' + posted.toFixed(2) +
    ', this script priced the same selections at $' + server.toFixed(2) +
    ' (' + (diff > 0 ? '+' : '') + diff.toFixed(2) + '). The server figure was stored. ' +
    'Check the quote before sending anything to the customer. Usual causes: a browser tab ' +
    'left open across a price change, or the page and backend running different engine versions.';
}

function paymentsTotal_(d) {
  return (d.payments || []).reduce(function (a, p) { return a + Number(p.amt || 0); }, 0);
}
function writeMoneyCols_(sh, rowNum, d) {
  const paid = paymentsTotal_(d);
  const bal = Number(d.total || 0) - paid; // negative = CREDIT owed to the customer
  sh.getRange(rowNum, COL.PAID).setValue(paid);
  sh.getRange(rowNum, COL.BAL).setValue(bal);
  sh.getRange(rowNum, COL.PAID).setNumberFormat('$#,##0.00');
  sh.getRange(rowNum, COL.BAL).setNumberFormat('$#,##0.00');
  return { paid: paid, bal: bal };
}

function getSelectedQuoteRow_() {
  const ui = SpreadsheetApp.getUi();
  const sh = SpreadsheetApp.getActiveSheet();
  const rowNum = sh.getActiveRange().getRow();
  if (rowNum < 2 || sh.getRange(1, 3).getValue() !== 'Quote #') {
    ui.alert('Click a cell in a quote row first (on one of the quote tabs).');
    return null;
  }
  const quoteNo = sh.getRange(rowNum, COL.QN).getValue();
  const payloadJson = sh.getRange(rowNum, COL.PAYLOAD).getValue();
  if (!payloadJson) {
    ui.alert('Quote ' + quoteNo + ' has no stored data (it may predate the adjustment feature). ' +
             'Re-save it from the quote page first, then adjust.');
    return null;
  }
  const d = JSON.parse(payloadJson);
  reconcileManual_(d); // backfill pre-journal adjustments if any
  return { ui: ui, sh: sh, rowNum: rowNum, quoteNo: quoteNo, d: d };
}

function applyAdjustment_(ctx) {
  const ui = ctx.ui;
  const amtResp = ui.prompt('Adjust quote ' + ctx.quoteNo,
    'Adjustment amount in dollars.\nNegative = discount (e.g. -50), positive = added charge.', ui.ButtonSet.OK_CANCEL);
  if (amtResp.getSelectedButton() !== ui.Button.OK) return false;
  const amt = Number(String(amtResp.getResponseText()).replace(/[$,\s]/g, ''));
  if (!isFinite(amt) || amt === 0) { ui.alert('Enter a non-zero number, e.g. -50 or 125.50'); return false; }
  const descResp = ui.prompt('Adjust quote ' + ctx.quoteNo,
    'Description shown on the quote (e.g. "Courtesy discount — late haul-out last spring").\n' +
    'Slipholder discounts: approve them on the console\'s Heritage Harbor card instead.', ui.ButtonSet.OK_CANCEL);
  if (descResp.getSelectedButton() !== ui.Button.OK) return false;
  const desc = String(descResp.getResponseText()).trim();
  if (!desc) { ui.alert('A description is required — it appears on the customer quote.'); return false; }

  const d = ctx.d;
  d.lines = d.lines || [];
  d.lines.push({ sec: 'Adjustments', label: desc, calc: '', amt: amt, desc: '' });
  ensureManual_(d).adjustments.push({ label: desc, amt: amt });
  recomputeTotals_(d);
  const wasSigned = String(sh_status_(ctx)).indexOf('Signed & paying') === 0 ||
                    String(sh_status_(ctx)).indexOf('Adjusted after signing') === 0;
  d.status = wasSigned ? 'Adjusted after signing — review' : 'Adjusted — not yet sent';
  d.ts = new Date().toISOString();
  notePriceChange_(d, ctx.sh.getRange(ctx.rowNum, COL.TOTAL).getValue(), d.status + ' (sheet menu)');

  const pdfUrl = savePdf_(d);
  const sh = ctx.sh, rowNum = ctx.rowNum;
  sh.getRange(rowNum, COL.STATUS).setValue(d.status);
  sh.getRange(rowNum, COL.TOTAL).setValue(Number(d.total));
  sh.getRange(rowNum, COL.DEP).setValue(Number(d.deposit));
  sh.getRange(rowNum, COL.ITEMS).setValue(d.items).setWrap(true);
  sh.getRange(rowNum, COL.PDF).setValue(pdfUrl);
  sh.getRange(rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  writeMoneyCols_(sh, rowNum, d);
  ctx.lastAdj = { amt: amt, desc: desc, pdfUrl: pdfUrl };
  return true;
}

function sh_status_(ctx) { return ctx.sh.getRange(ctx.rowNum, COL.STATUS).getValue() || ''; }

function sendUpdate_(ctx, noteDefault) {
  const ui = ctx.ui, d = ctx.d;
  if (!d.email) { ui.alert('Quote ' + ctx.quoteNo + ' has no customer email — nothing sent. You can print the updated PDF from the Quote PDF link instead.'); return; }
  const noteResp = ui.prompt('Email updated quote ' + ctx.quoteNo + ' to ' + d.email,
    'Optional note to include (e.g. "Applied your Slipholder discount and added the detail price"). Leave blank for a generic update message.', ui.ButtonSet.OK_CANCEL);
  if (noteResp.getSelectedButton() !== ui.Button.OK) return;
  const note = String(noteResp.getResponseText()).trim() || (noteDefault || '');
  sendCustomerEmail_(d, note, true);
  followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, 'updated', 'Sheet menu'));
  const newStatus = String(sh_status_(ctx)).indexOf('after signing') > -1 ? 'Adjusted after signing & emailed' : 'Adjusted & emailed';
  ctx.sh.getRange(ctx.rowNum, COL.STATUS).setValue(newStatus);
  d.status = newStatus;
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  sendNotification_(d, ctx.sh.getName(), true, ctx.sh.getRange(ctx.rowNum, COL.PDF).getValue());
  ui.alert('Updated quote emailed to ' + d.email + '.\nTotal: ' + usd_(d.total) + ' · Deposit: ' + usd_(d.deposit));
}

/* Menu: adjust only — stack as many as needed, customer hears nothing yet */
function adjustSelectedQuote() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  if (!applyAdjustment_(ctx)) return;
  ctx.ui.alert('Quote ' + ctx.quoteNo + ' adjusted: ' + ctx.lastAdj.desc + ' (' + (ctx.lastAdj.amt < 0 ? '-' : '+') + usd_(Math.abs(ctx.lastAdj.amt)) + ')' +
    '\nNew total: ' + usd_(ctx.d.total) + ' · Deposit: ' + usd_(ctx.d.deposit) +
    '\n\nNo email sent. Add more adjustments, or use "Email updated quote to customer" when ready.');
}

/* Menu: adjust + email in one pass — the quick path for a single discount */
function adjustAndEmail() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  if (!applyAdjustment_(ctx)) return;
  sendUpdate_(ctx, ctx.lastAdj.desc + ' (' + (ctx.lastAdj.amt < 0 ? '-' : '+') + usd_(Math.abs(ctx.lastAdj.amt)) + ')');
}

/* Menu: send only — after stacking adjustments, or to resend the current quote */
function emailUpdatedQuote() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  sendUpdate_(ctx, '');
}

/* Menu: the console's "Send invoice" -- the current quote/invoice with no
   "we've updated" wording and no status change. */
function emailInvoicePlain() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const ui = ctx.ui, d = ctx.d;
  if (!d.email) { ui.alert('Quote ' + ctx.quoteNo + ' has no customer email — nothing sent.'); return; }
  if (ui.alert('Email ' + docTerm_(d).toLowerCase() + ' ' + ctx.quoteNo + ' to ' + d.email + '?', ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  sendCustomerEmail_(d, '', false, null, null, true);
  followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, 'invoice', 'Sheet menu'));
  ui.alert(docTerm_(d) + ' emailed to ' + d.email + '.');
}

function saveQuoteRow_(ctx, statusOverride) {
  const d = ctx.d, sh = ctx.sh, rowNum = ctx.rowNum;
  const prev = String(sh.getRange(rowNum, COL.STATUS).getValue() || '');
  const signed = prev.indexOf('Signed & paying') === 0 || prev.indexOf('Adjusted after signing') === 0;
  d.status = statusOverride || (signed ? 'Adjusted after signing — review' : 'Adjusted — not yet sent');
  d.ts = new Date().toISOString();
  notePriceChange_(d, sh.getRange(rowNum, COL.TOTAL).getValue(), d.status);
  const pdfUrl = savePdf_(d);
  sh.getRange(rowNum, COL.STATUS).setValue(d.status);
  sh.getRange(rowNum, COL.TOTAL).setValue(Number(d.total));
  sh.getRange(rowNum, COL.DEP).setValue(Number(d.deposit));
  sh.getRange(rowNum, COL.ITEMS).setValue(d.items).setWrap(true);
  sh.getRange(rowNum, COL.RQ).setValue(d.quotesRequested || '');
  sh.getRange(rowNum, COL.PDF).setValue(pdfUrl);
  sh.getRange(rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  writeMoneyCols_(sh, rowNum, d);
  return pdfUrl;
}

/* Menu: edit or remove any line on the quote — fix a wrong charge in place,
 * delete an accidental selection, or discount the Slipholder line directly */
function editLineItems() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const ui = ctx.ui, d = ctx.d;
  d.lines = d.lines || [];
  if (!d.lines.length) { ui.alert('Quote ' + ctx.quoteNo + ' has no line items.'); return; }
  const listing = d.lines.map(function (l, i) {
    return (i + 1) + '. ' + l.label + ' — ' + (l.amt ? usd_(l.amt) : 'incl.');
  }).join('\n');
  const pick = ui.prompt('Edit quote ' + ctx.quoteNo + ' — enter a line number',
    listing, ui.ButtonSet.OK_CANCEL);
  if (pick.getSelectedButton() !== ui.Button.OK) return;
  const idx = Math.floor(Number(pick.getResponseText())) - 1;
  if (!(idx >= 0 && idx < d.lines.length)) { ui.alert('Enter a line number between 1 and ' + d.lines.length + '.'); return; }
  const line = d.lines[idx];
  const act = ui.prompt('Line ' + (idx + 1) + ': ' + line.label + ' — ' + (line.amt ? usd_(line.amt) : 'incl.'),
    'Enter one of:\n• DELETE — remove this line\n• a new amount (e.g. 225 or -50)\n• amount|new wording (e.g. 225|Exterior detail & wax)',
    ui.ButtonSet.OK_CANCEL);
  if (act.getSelectedButton() !== ui.Button.OK) return;
  const raw = String(act.getResponseText()).trim();
  const m = ensureManual_(d);

  if (line.hho) {
    const r = hhoLineEdit_(d, raw.toUpperCase() === 'DELETE' ? 'delete' : 'edit',
                           String(raw.split('|')[0]).replace(/[$,\s]/g, ''), 'sheet menu');
    if (!r.ok) { ui.alert(r.error); return; }
    saveQuoteRow_(ctx);
    ui.alert(r.msg + '\n\nNo email sent — use "Email updated quote to customer" when ready.');
    return;
  }

  if (raw.toUpperCase() === 'DELETE') {
    if (line.sec === 'Adjustments') {
      const ai = m.adjustments.findIndex(function (a) { return a.label === line.label; });
      if (ai > -1) m.adjustments.splice(ai, 1);
    } else {
      const orig = originalLabelFor_(m, line.label);
      m.edits = m.edits.filter(function (e2) { return e2.label !== orig; });
      m.removed.push(orig);
    }
    d.lines.splice(idx, 1);
    recomputeTotals_(d);
    saveQuoteRow_(ctx);
    ui.alert('Removed: ' + line.label + '\nNew total: ' + usd_(d.total) +
      '\n\nNo email sent — use "Email updated quote to customer" when ready.');
    return;
  }

  const parts = raw.split('|');
  const newAmt = Number(String(parts[0]).replace(/[$,\s]/g, ''));
  if (!isFinite(newAmt)) { ui.alert('Could not read an amount from "' + parts[0] + '".'); return; }
  const newLabel = parts.length > 1 ? String(parts.slice(1).join('|')).trim() : '';

  if (line.sec === 'Adjustments') {
    const adj = m.adjustments.find(function (a) { return a.label === line.label; });
    if (adj) { adj.amt = newAmt; if (newLabel) adj.label = newLabel; }
  } else {
    const orig = originalLabelFor_(m, line.label);
    let e2 = m.edits.find(function (x) { return x.label === orig; });
    if (!e2) { e2 = { label: orig }; m.edits.push(e2); }
    e2.newAmt = newAmt;
    if (newLabel) e2.newLabel = newLabel;
  }
  line.amt = newAmt; line.calc = '';
  if (newLabel) line.label = newLabel;
  recomputeTotals_(d);
  saveQuoteRow_(ctx);
  ui.alert('Updated: ' + line.label + ' — ' + usd_(newAmt) + '\nNew total: ' + usd_(d.total) +
    '\n\nNo email sent — use "Email updated quote to customer" when ready.');
}

/* Menu: turn a "quote to follow" request into a priced line in its own section */
function priceQuoteRequest() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const ui = ctx.ui, d = ctx.d;
  const rqs = String(d.quotesRequested || '').split('; ').filter(function (x) { return x; });
  if (!rqs.length) { ui.alert('Quote ' + ctx.quoteNo + ' has no open quote requests.'); return; }
  const listing = rqs.map(function (r, i) { return (i + 1) + '. ' + r; }).join('\n');
  const pick = ui.prompt('Price a quote request — quote ' + ctx.quoteNo, listing, ui.ButtonSet.OK_CANCEL);
  if (pick.getSelectedButton() !== ui.Button.OK) return;
  const idx = Math.floor(Number(pick.getResponseText())) - 1;
  if (!(idx >= 0 && idx < rqs.length)) { ui.alert('Enter a number between 1 and ' + rqs.length + '.'); return; }
  const item = rqs[idx];
  const amtResp = ui.prompt('Price: ' + item, 'Enter the price for this service.', ui.ButtonSet.OK_CANCEL);
  if (amtResp.getSelectedButton() !== ui.Button.OK) return;
  const amt = Number(String(amtResp.getResponseText()).replace(/[$,\s]/g, ''));
  if (!isFinite(amt) || amt <= 0) { ui.alert('Enter a positive amount, e.g. 225'); return; }

  /* Same as the console's Price this: priced, waiting on the customer, not
     in the total until they accept (offerDecide_). */
  ensureManual_(d).priced.push({ rqLabel: item, label: item, amt: amt, sec: 'Additional services',
    status: 'pending', pricedBy: 'Sheet menu', pricedAt: new Date().toISOString() });
  d.quotesRequested = rqs.filter(function (x, i2) { return i2 !== idx; }).join('; ');
  recomputeTotals_(d);
  saveQuoteRow_(ctx);
  ui.alert('Quoted: ' + item + ' — ' + usd_(amt) + '\nWaiting on the customer — not in the total until they accept.' +
    '\n\nNo email sent — send "Here are your quotes" from the staff console when ready.');
}

/* ============ STAFF CONSOLE: auth, permissions, actions ============ */
/* Staff records live in Script Properties key 'STAFF' as JSON:
 *   { "Chris": {pin:"1234", admin:true,  perms:{pay:1,adjust:1,email:1,photos:1}}, ... }
 * Run initStaff() ONCE from the editor to seed the roster with random PINs
 * (printed to the execution log — hand them out, then clear the log). */
function initStaff() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('STAFF')) { console.log('STAFF already exists — use the console Admin screen to manage. Delete the STAFF property first if you truly want to re-seed.'); return; }
  const mkpin = function () { return String(Math.floor(1000 + Math.random() * 9000)); };
  const roster = {
    'Chris':  { pin: mkpin(), admin: true,  perms: { pay: 1, adjust: 1, email: 1, photos: 1, keys: 1, measure: 1 } },
    'Jeff':   { pin: mkpin(), admin: true,  perms: { pay: 1, adjust: 1, email: 1, photos: 1, keys: 1, measure: 1 } },
    'John':   { pin: mkpin(), admin: false, perms: { pay: 1, adjust: 0, email: 1, photos: 1, keys: 1, measure: 0 } },
    'Rex':    { pin: mkpin(), admin: false, perms: { pay: 1, adjust: 0, email: 1, photos: 1, keys: 1, measure: 0 } },
    'Jess':   { pin: mkpin(), admin: false, perms: { pay: 1, adjust: 0, email: 1, photos: 1, keys: 1, measure: 0 } },
    'Marina': { pin: mkpin(), admin: false, perms: { pay: 0, adjust: 0, email: 0, photos: 1, keys: 0, measure: 0 } }
  };
  props.setProperty('STAFF', JSON.stringify(roster));
  Object.keys(roster).forEach(function (n) { console.log(n + ' — PIN: ' + roster[n].pin); });
  console.log('Roster created. Admins (Chris, Jeff) can change PINs & permissions from the console.');
}

function getStaff_() {
  return JSON.parse(PropertiesService.getScriptProperties().getProperty('STAFF') || '{}');
}
function saveStaff_(r) {
  PropertiesService.getScriptProperties().setProperty('STAFF', JSON.stringify(r));
}

const SESSION_HOURS = 12;
function adminAuth(pin) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('pinfails') || 0);
  if (fails >= 10) return { ok: 0, error: 'Too many wrong PINs — login is paused for a while. Try again later.' };
  const roster = getStaff_();
  const name = Object.keys(roster).find(function (n) { return roster[n].pin === String(pin).trim(); });
  if (!name) {
    cache.put('pinfails', String(fails + 1), 900);
    if (fails + 1 === 10) {
      try { GmailApp.sendEmail(REPORT_EMAIL, 'Staff console: repeated wrong PINs', 'The staff console login has been paused for 15 minutes after 10 failed PIN attempts.'); } catch (e) {}
    }
    return { ok: 0, error: 'Wrong PIN.' };
  }
  cache.remove('pinfails');
  const token = Utilities.getUuid();
  const sess = { name: name, exp: Date.now() + SESSION_HOURS * 3600 * 1000 };
  PropertiesService.getScriptProperties().setProperty('SESS_' + token, JSON.stringify(sess));
  sweepSessions_();
  const st = roster[name];
  return { ok: 1, token: token, name: name, admin: !!st.admin, perms: resolvedPerms_(st) };
}
/* Every sign-in writes a SESS_ property and nothing removed the expired ones
   — requireAuth_ deletes a session only when somebody presents it after it
   has expired, so a phone that simply stopped opening the app left its entry
   behind for good. Chris's Project Settings page (Sep 2026) was a wall of
   them. Swept here, on each successful sign-in: one read of the property
   store, one delete per expired entry, nothing else touched. Never on a
   read path — requireAuth_ runs on every console call and must stay two
   property reads. */
function sweepSessions_() {
  try {
    const props = PropertiesService.getScriptProperties();
    const all = props.getProperties();
    const now = Date.now();
    Object.keys(all).forEach(function (k) {
      if (k.indexOf('SESS_') !== 0) return;
      let exp = 0;
      try { exp = Number(JSON.parse(all[k]).exp || 0); } catch (e) { exp = 0; }
      if (!(exp > now)) props.deleteProperty(k);
    });
  } catch (e) {}
}

/* Recording where the keys are and which slip a boat is in is physical work, not a
   price change — the people who actually find that out are the crew, who have
   no business changing what a customer owes. So it gets its own permission
   rather than riding on `adjust`.

   Roster entries written before this permission existed carry no `keys` field.
   For those, fall back to "anyone already trusted with payments or
   adjustments", which is most staff, and not the
   photos-only account. Once an admin sets it explicitly the stored value wins,
   including turning it OFF. */
function canKeys_(st) {
  if (!st) return false;
  if (st.admin) return true;
  const p = st.perms || {};
  if (p.keys !== undefined && p.keys !== null && p.keys !== '') return !!Number(p.keys);
  return !!(p.adjust || p.pay);
}
/* Re-measuring is its own permission because it is its own act. It re-prices
   a quote, so it is not `keys` -- but it is also not `adjust`, which is the
   permission to invent a charge out of nothing. Measuring is reading a tape
   over a hull, and the person holding the tape is standing at the harbor.
   Unset falls back to whoever can already record harbor facts (`canKeys_`),
   which is Chris's call, made once he had the card in his hand: the people
   holding the tape are John, Rex and Jess, and gating a re-measure behind
   `adjust` left it with the two admins who never hold one. It stops at the
   same line `keys` stops at -- Marina has neither, and photos alone still buy
   nothing. An explicit setting always wins, including turning it OFF, from the
   console's Staff panel. */
function canMeasure_(st) {
  if (!st) return false;
  if (st.admin) return true;
  const p = st.perms || {};
  if (p.measure !== undefined && p.measure !== null && p.measure !== '') return !!Number(p.measure);
  return canKeys_(st);
}
/* Pricing a quote request — putting a dollar figure on a detail, a wash & wax,
   a bottom-paint job the customer asked us to quote. Its own permission
   because it is its own act: Chris, Nov 4 2026, "make it so John can quote
   details through the haul out app". John looks at the boat and knows what the
   detail costs; `adjust` would also hand him discounts and charges out of
   nothing, which is not what was asked. Unset falls back to `adjust`, so
   everybody who could price a request before still can; an explicit setting
   (the console's Staff panel → Price requests) always wins, including OFF. */
function canQuote_(st) {
  if (!st) return false;
  if (st.admin) return true;
  const p = st.perms || {};
  if (p.quote !== undefined && p.quote !== null && p.quote !== '') return !!Number(p.quote);
  return !!Number(p.adjust || 0);
}
/* The resolved permission set, so the console never has to re-implement the
   fallback above and then disagree with the server about it. */
function resolvedPerms_(st) {
  const p = {};
  Object.keys((st && st.perms) || {}).forEach(function (k) { p[k] = st.perms[k]; });
  p.keys = canKeys_(st) ? 1 : 0;
  p.measure = canMeasure_(st) ? 1 : 0;
  p.quote = canQuote_(st) ? 1 : 0;
  return p;
}

function requireAuth_(token, perm) {
  const raw = PropertiesService.getScriptProperties().getProperty('SESS_' + token);
  if (!raw) throw new Error('Session expired — log in again.');
  const sess = JSON.parse(raw);
  if (Date.now() > sess.exp) {
    PropertiesService.getScriptProperties().deleteProperty('SESS_' + token);
    throw new Error('Session expired — log in again.');
  }
  const roster = getStaff_();
  const st = roster[sess.name];
  if (!st) throw new Error('Account removed.');
  if (perm && perm !== 'view' && !st.admin) {
    const ok = (perm === 'keys') ? canKeys_(st)
             : (perm === 'measure') ? canMeasure_(st)
             : (perm === 'quote') ? canQuote_(st)
             : !!(st.perms && st.perms[perm]);
    if (!ok) throw new Error('Your account doesn\'t have permission for that — ask Chris or Jeff.');
  }
  return { name: sess.name, admin: !!st.admin, perms: resolvedPerms_(st) };
}

function auditLog_(who, action) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName('Activity Log');
    if (!sh) {
      sh = ss.insertSheet('Activity Log');
      sh.appendRow(['Timestamp', 'Who', 'Action']);
      sh.getRange(1, 1, 1, 3).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
    sh.appendRow([new Date(), who, action]);
  } catch (e) {}
}

/* ===========================================================================
   THE SHORT-LIVED CACHE — why the console got slow enough to break
   ---------------------------------------------------------------------------
   Every console action used to re-walk the whole spreadsheet. Opening a quote
   read the Quote # column of every tab; the storage view read all 23 columns
   of every row on every tab, and column 21 is the full JSON payload — several
   kilobytes per quote. By September that was tens of seconds of Sheets traffic
   for one tap, and the answer arrived after Google had already given up on the
   request: staff got `Network error (404)` after minutes of waiting, then the
   same tap worked on the second try.

   Nothing here changes what an answer says. It only stops us fetching the same
   bytes twice in a row:

   - `cachePutBig_` / `cacheGetBig_` split a value across CacheService entries,
     which cap at 100KB each. A missing chunk is a miss, never a half-answer.
   - The storage view is cached for ten minutes and **thrown away by every
     write**, from one place — `consoleServe_` invalidates after any function
     that is not on the read-only allow-list, so a write added later cannot
     forget to. The customer save path does the same at the end of `doPost`.
   - The quote → (tab, row) index is cached for half an hour and **verified
     before it is trusted**: we re-read that one cell and check the quote
     number still matches. A row that moved, or a tab that was rebuilt, simply
     misses and falls back to the full scan.

   Every read here is wrapped: CacheService is an optimisation, and a console
   that breaks when the cache is unavailable would be worse than a slow one.
=========================================================================== */
const CACHE_CHUNK_ = 90 * 1024;          // CacheService caps a value at 100KB
/* Ten minutes, not two: every write drops it anyway (consoleServe_, doPost),
   so the TTL only decides how often an UNCHANGED sheet is re-read — and a
   change made by hand in the spreadsheet itself waits at most this long.
   Harbor Haul Out's Refresh passes `fresh` and skips it altogether. */
const STORAGE_VIEW_TTL_ = 600;           // seconds
/* Bump this whenever adminStorageView's row or group shape changes, so a
   console served from the old cache is not handed rows missing a field it
   now renders from. Costs one cache miss at deploy time and nothing after. */
const STORAGE_VIEW_V_ = 13;
/* Six hours, the most CacheService allows. Safe at any length because the
   hint is verified against the sheet before it is trusted (cachedQuoteRow_),
   and the storage view re-primes every row it reads (rememberQuoteRows_), so
   opening a unit from Harbor Haul Out's list never scans the spreadsheet. */
const QROW_TTL_ = 21600;                 // seconds

function cachePutBig_(key, str, ttl) {
  try {
    const cache = CacheService.getScriptCache();
    const parts = {};
    let n = 0;
    for (let i = 0; i < str.length; i += CACHE_CHUNK_) parts[key + ':' + (n++)] = str.substr(i, CACHE_CHUNK_);
    if (!n || n > 40) return false;      // nothing to store, or too big to be worth it
    parts[key + ':n'] = String(n);
    cache.putAll(parts, ttl);
    return true;
  } catch (e) { return false; }
}
function cacheGetBig_(key) {
  try {
    const cache = CacheService.getScriptCache();
    const n = Number(cache.get(key + ':n') || 0);
    if (!n) return null;
    const want = [];
    for (let i = 0; i < n; i++) want.push(key + ':' + i);
    const got = cache.getAll(want);
    let out = '';
    for (let i = 0; i < n; i++) {
      const part = got[key + ':' + i];
      if (part == null) return null;     // a chunk expired — the whole value is a miss
      out += part;
    }
    return out;
  } catch (e) { return null; }
}
function cacheDropBig_(key) {
  try {
    const cache = CacheService.getScriptCache();
    const n = Number(cache.get(key + ':n') || 0);
    const keys = [key + ':n'];
    for (let i = 0; i < n; i++) keys.push(key + ':' + i);
    cache.removeAll(keys);
  } catch (e) {}
}
/* The receivables view is built from the same rows and dropped by the same
   writes — a payment that is not on the list a moment after it was recorded
   is a payment somebody records twice. */
function invalidateStorageView_() { cacheDropBig_('storageView'); cacheDropBig_('receivables'); }

function qrowKey_(qn) { return 'QROW_' + String(qn || '').trim().toUpperCase(); }
function rememberQuoteRow_(qn, tabName, rowNum) {
  try {
    CacheService.getScriptCache().put(qrowKey_(qn),
      JSON.stringify({ tab: tabName, row: rowNum }), QROW_TTL_);
  } catch (e) {}
}
/* Every row the storage view just read, in one cache call. A unit opened from
   Harbor Haul Out's list is then found in one verified trip rather than a
   scan — the list and the tap that follows it are the same person. */
function rememberQuoteRows_(list) {
  if (!list || !list.length) return;
  try {
    const all = {};
    list.forEach(function (x) { all[qrowKey_(x.qn)] = JSON.stringify({ tab: x.tab, row: x.row }); });
    CacheService.getScriptCache().putAll(all, QROW_TTL_);
  } catch (e) {}
}
/* The cached location, only if the sheet still says so. ONE trip reads the
   whole row and the quote number on it is the proof; it used to be three
   (getLastRow, the quote cell, then the payload cell), and at a second a
   trip that was the difference on a phone. A hint pointing past the sheet
   throws or comes back blank, and either way simply misses. The row travels
   with the answer so adminLookup reads nothing else. */
function cachedQuoteRow_(ss, qn) {
  let hint = null;
  try { hint = JSON.parse(CacheService.getScriptCache().get(qrowKey_(qn)) || 'null'); }
  catch (e) { hint = null; }
  if (!hint || !hint.tab || !(hint.row > 1)) return null;
  const sh = ss.getSheetByName(hint.tab);
  if (!sh) return null;
  let row;
  try { row = sh.getRange(hint.row, 1, 1, COL.PHOTOS).getValues()[0] || []; } catch (e) { return null; }
  if (String(row[COL.QN - 1] || '').trim().toUpperCase() !== String(qn).trim().toUpperCase()) return null;
  return { sh: sh, rowNum: hint.row, row: row };
}
/* A cell of the quote's row: off the row findQuoteCtx_ already holds when it
   has one, one trip otherwise. Reads only — a write that changed the sheet
   in this execution must keep reading the sheet. */
function ctxCell_(ctx, col) {
  if (ctx.row) { const v = ctx.row[col - 1]; return (v === undefined || v === null) ? '' : v; }
  return ctx.sh.getRange(ctx.rowNum, col).getValue();
}

function findQuoteCtx_(qn) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const want = String(qn).trim().toUpperCase();
  /* `row`: the whole sheet row when the caller already has it (the verified
     cache hit brings it; the scan fetches it in the one trip the payload cost
     anyway), so the status and photo cells adminLookup wants are free. `how`
     is reported on the reply as `reads`. */
  const build = function (sh, rowNum, row, how) {
    const payloadJson = row ? row[COL.PAYLOAD - 1] : sh.getRange(rowNum, COL.PAYLOAD).getValue();
    if (!payloadJson) return null;
    const d = JSON.parse(payloadJson);
    reconcileManual_(d);
    rememberQuoteRow_(want, sh.getName(), rowNum);
    return { sh: sh, rowNum: rowNum, quoteNo: d.quoteNo, d: d, row: row || null, how: how || '',
             ui: { alert: function(){}, prompt: function(){} } };
  };
  const hit = cachedQuoteRow_(ss, want);
  if (hit) { const ctx = build(hit.sh, hit.rowNum, hit.row, 'cache'); if (ctx) return ctx; }
  const sheets = ss.getSheets();
  /* A miss used to cost three trips per tab. A batch read of column C on
     every quote tab finds it; the old loop below stays as the fallback. The first
     match in tab order wins, exactly as the loop does. */
  const grids = quoteTabGrids_(ss, sheets, [[COL.QN, COL.QN]]);
  if (grids) {
    for (let i = 0; i < sheets.length; i++) {
      if (!grids[i]) continue;
      const g = grids[i][0];
      for (let r = 1; r < g.length; r++) {
        if (String(g[r][0]) === want) {
          /* The whole row for the price of the payload cell. */
          let row = null;
          try { row = sheets[i].getRange(r + 1, 1, 1, COL.PHOTOS).getValues()[0] || null; } catch (e) { row = null; }
          return build(sheets[i], r + 1, row, _gridsRoute_ || 'batch');
        }
      }
    }
    return null;
  }
  for (let i = 0; i < sheets.length; i++) {
    const sh = sheets[i];
    if (sh.getRange(1, 3).getValue() !== 'Quote #') continue;
    const rowNum = findQuoteRow_(sh, want);
    if (rowNum > 0) return build(sh, rowNum, null, 'scan');
  }
  return null;
}

/* WHAT A SEARCH MATCHES — whatever the customer says first on the phone.
   ---------------------------------------------------------------------------
   Chris, Oct 2026: a customer calls and gives a name, and finding them meant
   two consoles and a search that only knew surnames — "John White" found
   nobody, because no surname contains a space. So every word typed has to turn
   up somewhere in the first name, last name, email, quote number or the
   unit's year/make/model, in any order: "john white", "white john", "white"
   and "sea ray white" all find the same quote. A query made only of digits
   and phone punctuation is a phone number and is matched on digits alone, so
   "815-555-0101", "(815) 555 0101" and "5550101" agree with however the
   cell was typed. Every column used is inside 1..DIMS, which adminSearch
   already reads; nothing here adds a read.

   THE LAST DIGITS OF A QUOTE NUMBER. Chris, Nov 2026: staff read "1255" off a
   printed quote and want to type just that. Three to six bare digits are
   therefore tried as the END of a quote number first ("1255" finds QW-26-1255,
   and QW-25-1255 too if last season's tab is still here, so the year is never
   guessed). The matcher marks those hits 'qn'; adminSearch keeps only them
   when there are any, so a phone that happens to contain 1255 cannot turn a
   one-quote answer into a picker. With no quote ending that way it falls back
   to the phone match, which is what those digits meant before. */
function qnEndsWith_(qnCell, digits) {
  const d = String(qnCell || '').replace(/\D/g, '');
  return d.length >= digits.length && d.slice(-digits.length) === digits;
}
function searchMatcher_(q) {
  const digits = q.replace(/\D/g, '');
  if (/^[\d\s()+.\-]+$/.test(q) && digits.length >= 3) {
    const tryQn = /^\d{3,6}$/.test(q);
    return function (r) {
      if (tryQn && qnEndsWith_(r[COL.QN - 1], digits)) return 'qn';
      return String(r[COL.PHONE - 1] || '').replace(/\D/g, '').indexOf(digits) !== -1;
    };
  }
  const words = q.split(/[\s,]+/).filter(Boolean);
  return function (r) {
    const hay = [r[COL.FIRST - 1], r[COL.LAST - 1], r[COL.EMAIL - 1], r[COL.QN - 1], r[COL.YMM - 1]]
      .join(' ').toLowerCase();
    return words.every(function (w) { return hay.indexOf(w) !== -1; });
  };
}

function adminSearch(token, query) {
  requireAuth_(token, 'view');
  const q = String(query || '').trim().toLowerCase();
  if (q.length < 2) return { ok: 0, error: 'Type at least 2 letters of a name, or part of a phone number.' };
  const match = searchMatcher_(q);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const hits = [];
  const sheets = ss.getSheets();
  /* Every quote tab in one batch when the Sheets service answers
     (quoteTabGrids_); the per-tab reads below when it does not. */
  const grids = quoteTabGrids_(ss, sheets, [[1, COL.DIMS]]);
  sheets.forEach(function (sh, si) {
    let body;
    if (grids) {
      if (!grids[si]) return;
      body = grids[si][0].slice(1);
    } else {
      if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
      const last = sh.getLastRow();
      if (last < 2) return;
      /* Columns 1..DIMS only. Everything this list shows lives in the first
         eleven columns; reading HEADERS.length pulled the itemised services and
         the whole JSON payload of every quote in the season across the wire to
         match a few letters of a surname. */
      body = sh.getRange(2, 1, last - 1, COL.DIMS).getValues();
    }
    body.forEach(function (r) {
      if (!String(r[COL.QN - 1] || '').trim()) return;
      const m = match(r);
      if (!m) return;
      const bal = Number(r[COL.BAL - 1] || 0);
      hits.push({ _byQn: m === 'qn', quoteNo: r[COL.QN - 1],
        name: [r[COL.FIRST - 1], r[COL.LAST - 1]].filter(Boolean).join(' '),
        unit: r[COL.UNIT - 1], ymm: r[COL.YMM - 1] || '',
        status: r[COL.STATUS - 1] || '',
        balance: bal < -0.005 ? 'CREDIT ' + usd_(-bal) : usd_(Math.max(0, bal)),
        /* For the Service Desk (questws.github.io/desk/), which puts these hits
           beside the service tracker's and has to tell which belong to the
           same person. Both columns are already in the range read above. */
        phone: String(r[COL.PHONE - 1] || ''), email: String(r[COL.EMAIL - 1] || ''),
        tab: sh.getName() });
    });
  });
  /* The last digits of a quote number beat a phone fragment (searchMatcher_). */
  const byQn = hits.filter(function (h) { return h._byQn; });
  const keep = (byQn.length ? byQn : hits).map(function (h) { delete h._byQn; return h; });
  keep.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
  return { ok: 1, hits: keep.slice(0, 25), truncated: keep.length > 25 };
}

/* Printable copy of the quote/invoice, for the console's Print button.
 * Returns the SAME html savePdf_ renders, so what staff print is what the
 * customer's PDF says -- one generator, no second layout to keep in step.
 *
 * Deliberately not a link to the filed Drive PDF. That file inherits the
 * season folder's permissions, so a staff member holding a console PIN but not
 * signed into the Quest Google account lands on "Request access" -- which is
 * most of the crew, on their own phones. Rendering here needs nothing but the
 * session they already have. Read-only, so it takes the same 'view' level as
 * a lookup. */
/* ================= DIMENSIONS & STORAGE (console) =================
 * Re-measure a unit, or move it to a different storage location, and let the
 * shared engine re-price it. Nothing moves until staff confirm a before/after
 * diff -- these are dollars on a real customer's quote.
 *
 * The new values go into manual.measured, NOT into d.state. d.state is what
 * the customer selected; manual.measured is what Quest measured or assigned
 * afterwards. Writing into d.state would work until the customer's next save,
 * which posts the state still sitting in their browser and would silently undo
 * the re-measure -- the same trap the manual journal exists to avoid
 * (CLAUDE.md section 4). Keeping them apart also preserves what the customer
 * originally told us, which is worth having when a measurement is disputed.
 *
 * Beam is FLAGGED, never auto-relocated. A boat outgrowing its storage class
 * is a conversation with the customer, not a side effect of a save.
 */
function storageLabel_(v) {
  return v === 'outside' ? 'Outside storage'
    : v === 'inside' ? 'Inside storage'
    : v === 'insidePrem' ? 'Premium inside storage'
    : v === 'none' ? 'No storage with Quest'
    : String(v || '');
}

const MEASURABLE_NUM_ = ['loa', 'beam', 'lwt', 'skiLen', 'skiWid'];
const STORAGE_VALUES_ = ['none', 'outside', 'inside', 'insidePrem'];

/* Which storage locations a unit type can actually occupy.
   Jet skis are inside-or-nothing on the quote page, and outside storage prices
   per foot of LOA -- a figure a jet ski quote does not carry. Allowing it here
   would build a state the customer page cannot represent and the engine cannot
   price. Golf carts and e-bikes have one tab each and no choice at all. */
function allowedStorageFor_(unitKind) {
  if (unitKind === 'jetski') return ['none', 'inside'];
  if (unitKind === 'boat') return STORAGE_VALUES_.slice();
  return [];
}

/* Motor counts a customer got wrong.
 *
 * Type, count and service level travel together because the engine rules bind
 * them: a boat may have MULTIPLES of one type but never a mix (CLAUDE.md
 * section 4), so setting a count necessarily zeroes the other types. Sending
 * them as three loose fields would let a half-applied change leave a boat with
 * two inboards AND an outboard, which is not a boat.
 */
function wholeCount_(v, what) {
  const txt = (v === null || v === undefined) ? '' : String(v).trim();
  if (txt === '') throw new Error('Enter the number of ' + what + ' (type 0 if there are none).');
  const n = Number(txt);
  if (!isFinite(n) || n < 0 || n > 8 || n !== Math.floor(n)) {
    throw new Error('Enter a whole number of ' + what + '.');
  }
  return n;
}

function sanitizeEngines_(e, st) {
  const kind = String((st && st.unit) || '');
  const cur = (st && st.engines) || {};
  const lvl = function (v, fallback) {
    const x = String(v || fallback || 'basic');
    if (x !== 'basic' && x !== 'full') throw new Error('Service level must be Basic or Full.');
    return x;
  };
  const qty = function (v) {
    /* Two traps here, both of which produce a plausible-looking wrong number:
       - Stripping the sign first turns "-1" into a valid 1.
       - Number('') and Number(null) are BOTH 0, so a field someone cleared
         would read as "zero motors" and quietly delete the winterizing charge.
         Zero has to be typed on purpose. */
    const txt = (v === null || v === undefined) ? '' : String(v).trim();
    if (txt === '') throw new Error('Enter the number of motors (type 0 if there are none).');
    const n = Number(txt);
    if (!isFinite(n) || n < 0 || n !== Math.floor(n)) {
      throw new Error('Enter a whole number of motors (0 or more).');
    }
    if (n > 8) throw new Error(n + ' motors looks wrong. Check before saving.');
    return n;
  };

  /* Start from what is there, so untouched levels survive. */
  const out = {
    inboard:  { qty: 0, level: (cur.inboard  || {}).level || 'basic' },
    io:       { qty: 0, level: (cur.io       || {}).level || 'basic' },
    outboard: { qty: 0, level: (cur.outboard || {}).level || 'basic' },
    jet:      { qty: 0, level: (cur.jet      || {}).level || 'basic' },
    pwc:      { qty: Number((cur.pwc || {}).qty || 0), level: (cur.pwc || {}).level || 'basic' }
  };

  if (kind === 'jetski') {
    out.pwc = { qty: qty(e.qty), level: lvl(e.level, out.pwc.level) };
    out._clearTrans = true;
    return out;
  }
  if (kind !== 'boat') throw new Error('This unit type has no motors to change.');

  const t = String(e.type || '');
  if (['inboard', 'io', 'outboard', 'jet'].indexOf(t) < 0) throw new Error('Pick a motor type.');
  out.pwc.qty = 0;                       // a boat is not a jet ski
  out[t] = { qty: qty(e.qty), level: lvl(e.level, (cur[t] || {}).level) };
  /* Outboards and jet drives have no transmission or V-drive. Correcting a
     boat to either has to clear that count too, or the quote keeps charging
     for drive-train work on a boat that has none — and the console hides the
     field for both, so staff couldn't fix it in the same pass. */
  out._clearTrans = (t === 'outboard' || t === 'jet');
  return out;
}

/* Key location and slip number: the two things the haul-out crew needs and the
   two the customer most often leaves blank or gets wrong. They ride in the same
   journal as the measurements (`manual.measured`) rather than being written
   into d.state, for exactly the same reason — the customer's browser still
   holds their own copy and would post it back over ours on their next save.
   effectiveState_ overlays them, so the sheet, the storage sheets, the haul-out
   list and the emails all read the corrected value.

   A blank field REMOVES the override rather than storing an empty string, so
   clearing a mistake falls back to whatever the customer told us instead of
   permanently blanking it. */
/* The fields staff correct from the console: journalled into
   manual.measured, overlaid by effectiveState_, never written into d.state.
   Adding one here is all it takes — sanitizeKeys_, adminKeysApply's audit line
   and both top-level sync loops are all driven off this list, which is the
   point. `trailerLoc` is WHERE THE TRAILER IS, which is not the same question
   as whether the unit has one (state.hasTrailer): Heritage Harbor customers
   routinely store a trailer with us while the boat sits in a slip, and come
   spring the crew has to find the trailer before it can splash anything. */
const KEYFIELDS_ = ['keyLoc', 'slipNo', 'trailerLoc'];
const KEYLABELS_ = { keyLoc: 'key location', slipNo: 'slip number', trailerLoc: 'trailer location' };
function sanitizeKeys_(changes) {
  const out = {}, clear = [];
  changes = changes || {};
  KEYFIELDS_.forEach(function (k) {
    if (changes[k] === undefined || changes[k] === null) return;   // not offered — leave alone
    const v = String(changes[k]).replace(/\s+/g, ' ').trim();
    if (v === '') { clear.push(k); return; }
    if (v.length > 120) throw new Error('Keep the ' + (KEYLABELS_[k] || k) + ' under 120 characters.');
    out[k] = v;
  });
  return { set: out, clear: clear };
}

function sanitizeMeasured_(changes, st) {
  const unitKind = String((st && st.unit) || '');
  const out = {};
  changes = changes || {};
  if (changes.engines) {
    out.engines = sanitizeEngines_(changes.engines, st);
    const clearTrans = out.engines._clearTrans;
    delete out.engines._clearTrans;      // never let a marker reach the engine
    if (clearTrans) out.dtTrans = 0;
    /* Transmissions/V-drives are counted separately but track the motors in
       practice, so staff can correct them in the same pass. */
    if (changes.dtTrans !== undefined && String(changes.dtTrans) !== '') {
      out.dtTrans = wholeCount_(changes.dtTrans, 'transmissions / V-drives');
    }
  } else if (changes.dtTrans !== undefined && String(changes.dtTrans) !== '') {
    out.dtTrans = wholeCount_(changes.dtTrans, 'transmissions / V-drives');
  }
  MEASURABLE_NUM_.forEach(function (k) {
    const raw = changes[k];
    if (raw === undefined || raw === null || String(raw).trim() === '') return;
    /* Strip only currency-ish noise, NOT the sign: removing "-" first would
       turn -5 into a perfectly valid 5. */
    const txt = String(raw).replace(/[,'"\s]|ft\.?$/gi, '').trim();
    const v = Number(txt);
    if (!isFinite(v) || v <= 0) throw new Error('Enter a positive number for every dimension you change.');
    if (v > 200) throw new Error('That dimension looks wrong (' + v + " ft). Check it before saving.");
    out[k] = v;
  });
  if (changes.hasTrailer !== undefined && String(changes.hasTrailer) !== '') {
    /* Golf carts and e-bikes do not have trailers. No surface offers the
       checkbox for one, so this only fires on a crafted request or a future
       caller that forgets -- and a land unit carrying hasTrailer would change
       its deposit (RULES.depositTrailer) as well as putting the question back
       on the Harbor Haul Out screen. */
    if (unitKind === 'golf' || unitKind === 'ebike') {
      throw new Error('A ' + (unitKind === 'golf' ? 'golf cart' : 'e-bike') + ' is not stored on a trailer.');
    }
    out.hasTrailer = !!Number(changes.hasTrailer);
  }
  if (changes.storage !== undefined && String(changes.storage) !== '') {
    const v = String(changes.storage);
    if (STORAGE_VALUES_.indexOf(v) < 0) throw new Error('Unknown storage location.');
    const allowed = allowedStorageFor_(unitKind);
    if (!allowed.length) throw new Error('This unit type has only one storage location.');
    if (allowed.indexOf(v) < 0) {
      throw new Error('A ' + (unitKind === 'jetski' ? 'jet ski' : unitKind) +
        ' can only be stored inside or not with us \u2014 ' + storageLabel_(v) + ' is not an option.');
    }
    out.storage = v;
  }
  return out;
}

/* Price a hypothetical change without touching the sheet. Returns the before
 * and after pictures plus a line-by-line diff. */
function dimsProposal_(d, changes) {
  const clean = sanitizeMeasured_(changes, effectiveState_(d) || {});
  if (!Object.keys(clean).length) return { ok: 0, error: 'Nothing changed.' };

  const beforeLines = (d.lines || []).map(function (l) { return { label: l.label, amt: Number(l.amt || 0) }; });
  const beforeTotal = Number(d.total || 0);
  const beforeState = effectiveState_(d);
  if (!beforeState) {
    return { ok: 0, error: 'This quote has no stored selections, so it can\'t be re-priced automatically. Adjust the lines by hand instead.' };
  }

  const clone = JSON.parse(JSON.stringify(d));
  const m = ensureManual_(clone);
  m.measured = Object.assign({}, m.measured || {}, clean);
  const cross = rebuildLinesFromState_(clone);
  if (!cross.rebuilt) return { ok: 0, error: 'Could not re-price: ' + cross.reason };
  applyManualOps_(clone);

  const afterLines = (clone.lines || []).map(function (l) { return { label: l.label, amt: Number(l.amt || 0) }; });
  const afterTotal = Number(clone.total || 0);
  const paid = paymentsTotal_(d);

  return {
    ok: 1,
    diff: lineDiff_(beforeLines, afterLines),
    beforeTotal: usd_(beforeTotal), afterTotal: usd_(afterTotal),
    delta: (afterTotal - beforeTotal >= 0 ? '+' : '\u2212') + usd_(Math.abs(afterTotal - beforeTotal)),
    deltaNum: Math.round((afterTotal - beforeTotal) * 100) / 100,
    beforeDims: dimsString(beforeState) || '\u2014',
    afterDims: dimsString(cross.state || beforeState) || '\u2014',
    beforeTab: storageTabFor(beforeState),
    afterTab: clone.storageTab,
    paid: usd_(paid),
    newBalance: (function () {
      const b = afterTotal - paid;
      return b < -0.005 ? 'CREDIT ' + usd_(-b) : usd_(Math.max(0, b));
    })(),
    flags: (clone._flags || []).map(function (f) { return f.msg; })
  };
}

/* Match lines by label. Labels are unique within a quote in practice; a repeat
 * is treated as a second entry rather than silently collapsed. */
function lineDiff_(before, after) {
  const out = [];
  const seen = {};
  const idx = {};
  before.forEach(function (l) { (idx[l.label] = idx[l.label] || []).push(l.amt); });
  after.forEach(function (l) {
    const bucket = idx[l.label];
    seen[l.label] = true;
    if (bucket && bucket.length) {
      const wasAmt = bucket.shift();
      if (Math.abs(wasAmt - l.amt) > 0.005) {
        out.push({ kind: 'changed', label: l.label, was: usd_(wasAmt), now: usd_(l.amt) });
      }
    } else {
      out.push({ kind: 'added', label: l.label, was: '', now: usd_(l.amt) });
    }
  });
  Object.keys(idx).forEach(function (label) {
    idx[label].forEach(function (amt) {
      out.push({ kind: 'removed', label: label, was: usd_(amt), now: '' });
    });
  });
  return out;
}

function adminDimsPreview(token, qn, changes) {
  requireAuth_(token, 'measure');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  try { return dimsProposal_(ctx.d, changes); }
  catch (err) { return { ok: 0, error: String(err.message || err) }; }
}

/* Record where the keys are and which slip the unit is in. Separate from the
   dimension editor because it is not a re-price and does not want a
   before/after diff — but it still runs the rebuild, because the slip number
   appears in the Heritage Harbor discount line and that label has to follow. */
function adminKeysApply(token, qn, changes) {
  const who = requireAuth_(token, 'keys');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  let clean;
  try { clean = sanitizeKeys_(changes); }
  catch (err) { return { ok: 0, error: String(err.message || err) }; }
  if (!Object.keys(clean.set).length && !clean.clear.length) {
    return { ok: 0, error: 'Nothing changed.' };
  }

  const before = effectiveState_(d) || {};
  /* Snapshot every field, not two named ones. The audit line used to name
     keys and slip explicitly, so a field added to KEYFIELDS_ later would change
     silently and leave nothing in the log saying who moved it. */
  const beforeVals = {};
  KEYFIELDS_.forEach(function (k) { beforeVals[k] = String(before[k] || ''); });
  /* This re-runs the engine, which prices at whatever rates are live NOW. In a
     season where the rates have moved, recording a key location would otherwise
     change what a customer owes with nothing in the log saying why. Capture the
     total so any movement is reported and audited as a price change. */
  const beforeTotal = Number(d.total || 0);

  const m = ensureManual_(d);
  if (!m.customerState && d.state) m.customerState = JSON.parse(JSON.stringify(d.state));
  m.measured = Object.assign({}, m.measured || {}, clean.set);
  clean.clear.forEach(function (k) { delete m.measured[k]; });

  /* Re-run the engine so the slip number in the Heritage Harbor line, and the
     top-level copies the sheet and emails read, all follow. A quote with no
     stored selections cannot be rebuilt; write the top-level fields directly so
     older quotes still benefit. */
  const cross = rebuildLinesFromState_(d);
  if (cross.rebuilt) applyManualOps_(d);
  /* Write the top-level copies from what staff actually asked for. The rebuild
     only ever upgrades them — it will not blank one — but clearing a box here
     is a deliberate instruction, so it has to land. A cleared field falls back
     to whatever the customer told us, which may itself be empty. */
  const eff = effectiveState_(d) || {};
  KEYFIELDS_.forEach(function (k) {
    if (clean.set[k] !== undefined) d[k] = clean.set[k];
    else if (clean.clear.indexOf(k) > -1) d[k] = String(eff[k] || '');
  });
  saveQuoteRow_(ctx);

  const after = effectiveState_(d) || d;
  const bits = [];
  KEYFIELDS_.forEach(function (k) {
    const now = String(after[k] || '');
    if (now === beforeVals[k]) return;
    bits.push(KEYLABELS_[k] + ': ' + (beforeVals[k] || '(blank)') + ' \u2192 ' + (now || '(blank)'));
  });
  const afterTotal = Number(d.total || 0);
  const moved = Math.abs(afterTotal - beforeTotal) > 0.005;
  const priceNote = moved
    ? ' · RE-PRICED at current rates: ' + usd_(beforeTotal) + ' \u2192 ' + usd_(afterTotal)
    : '';
  auditLog_(who.name, 'Harbor details updated on ' + d.quoteNo +
    (bits.length ? ': ' + bits.join(' · ') : '') + priceNote);

  return {
    ok: 1,
    msg: (bits.length ? 'Saved — ' + bits.join('; ') + '.' : 'Saved.') +
      (moved ? ' Note: this quote re-priced at current rates, ' +
        usd_(beforeTotal) + ' \u2192 ' + usd_(afterTotal) + '.' : ''),
    total: usd_(afterTotal),
    repriced: moved ? 1 : 0,
    keyLoc: String(after.keyLoc || ''),
    slipNo: String(after.slipNo || ''),
    trailerLoc: String(after.trailerLoc || ''),
    missing: missingHaulInfo_(d)
  };
}

/* Staff notes — why a quote is the way it is.
   ---------------------------------------------------------------------------
   Not the customer's notes (those are d.notes, typed on the quote page and
   printed on the PDF). This is the other kind: why a discount was given, why
   the dimensions look odd, what was agreed on the phone. Chris's reason for
   asking: coming back in a year and not having to guess at his own logic.

   It is NEVER shown to a customer. It is not in the quote PDF, not in any
   email, and not returned by the customer-facing load endpoint. verify.sh
   enforces that, because the whole value of a candid note is that it is
   candid. */
/* THE HARBOR HAUL OUT LOG — append only.
   ---------------------------------------------------------------------------
   Deliberately NOT the staff note. That one is a single box the office rewrites
   as its understanding of a quote changes; this is a stream of observations
   made standing next to the boat, each one stamped with who saw it and when.

   Append-only is the whole point, twice over:
   - Two people at the harbor on two phones cannot clobber each other. A
     read-modify-write of one text box would lose whichever save landed second,
     and neither person would ever know.
   - "Gelcoat crack on the port side, 12 Oct" stops being true the moment
     somebody edits the box, and a season later nobody can tell what was
     observed from what was concluded.

   Same privacy bar as the staff note: it is never on the PDF, never in an
   email, and never returned by ?action=load. verify.sh checks all of those. */
const PLACEMENT_NOTE_MAX_ = 1500;
/* The recording lives beside the unit's photos, in its own subfolder, so
   somebody opening the quote's folder in Drive finds the voice notes filed
   rather than mixed in with the condition shots. */
function voiceFolder_(ctx) {
  const ff = ensurePhotoFolders_(ctx);
  const it = ff.folder.getFoldersByName('Voice Notes');
  const f = it.hasNext() ? it.next() : ff.folder.createFolder('Voice Notes');
  return f;
}

function adminAddPlacementNote(token, qn, text, audio) {
  /* Physical work, so the same permission — the crew who see the boat are the crew
     who write this. Same bar as keys and slip, not the money bar. */
  const who = requireAuth_(token, 'keys');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const t = String(text === null || text === undefined ? '' : text).replace(/\s+/g, ' ').trim();
  const hasAudio = !!(audio && audio.b64);
  /* A recording on its own is a note. Requiring words as well would make the
     record button useless to the person whose hands are full, which is the
     person it is for. */
  if (!t && !hasAudio) return { ok: 0, error: 'Nothing to save — say something or type something.' };
  if (t.length > PLACEMENT_NOTE_MAX_) {
    return { ok: 0, error: 'That note is ' + t.length + ' characters; keep it under ' +
             PLACEMENT_NOTE_MAX_ + '. Split it into two if you need to.' };
  }
  d.placementNotes = d.placementNotes || d.yardNotes || [];
  delete d.yardNotes;
  /* An id per note, so a transcript coming back hours later lands on the right
     one without reading the sheet to find it. */
  const entry = { id: Utilities.getUuid(), ts: new Date().toISOString(), by: who.name, text: t };
  if (hasAudio) {
    try {
      const ext = String(audio.ext || 'webm').replace(/[^a-z0-9]/gi, '').substr(0, 5) || 'webm';
      const blob = Utilities.newBlob(Utilities.base64Decode(audio.b64),
        String(audio.mime || 'audio/webm'), 'voice-' + Date.now() + '.' + ext);
      const file = voiceFolder_(ctx).createFile(blob);
      entry.audioUrl = file.getUrl();
      entry.audioId = file.getId();
      /* Pending BEFORE the submit is queued: if the trigger never runs, the
         sweep still finds it, and the note says "transcribing" rather than
         looking like a silent recording nobody asked to type up. */
      entry.tstatus = 'pending';
    } catch (err) {
      /* The words matter more than the recording. Losing the audio must not
         lose the note that came with it. */
      entry.tstatus = 'failed';
      entry.terror = 'The recording could not be saved: ' + String((err && err.message) || err).substr(0, 200);
    }
  }
  d.placementNotes.push(entry);
  /* Payload only. A note is an observation, not a change to the quote: no
     status, no re-price, no new PDF — the same rule the staff note follows. */
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  /* Queued only after the row is written, so a transcript can never come back
     for a note the sheet has not heard of yet. */
  if (entry.audioId && entry.tstatus === 'pending') {
    queueTranscript_(d.quoteNo, entry.id, entry.audioId);
  }
  auditLog_(who.name, 'Harbor Haul Out note added to ' + d.quoteNo +
    (entry.audioId ? ' (voice)' : '') + ': "' +
    (t ? (t.length > 80 ? t.slice(0, 80) + '\u2026' : t) : '[recording]') + '"');
  return { ok: 1, msg: entry.audioId
      ? (t ? 'Note and recording saved.' : 'Recording saved — typing it up now.')
      : 'Note saved.',
    note: entry, count: d.placementNotes.length };
}


/* =========================== VOICE NOTES ===============================
   A Harbor Haul Out note can be spoken instead of typed. Same method as the service
   tracker's mechanic app (QuestWS/servicetracker), deliberately, so the two
   apps behave the same way in the same hands:

     1. the phone records with MediaRecorder and uploads the audio WITH the note;
     2. the audio is filed in the quote's Drive folder and kept, always;
     3. a one-off trigger a few seconds out hands it to AssemblyAI;
     4. AssemblyAI calls a webhook back and the words are filled in underneath.

   WHY A TRIGGER AND NOT INLINE. Reading the file back out of Drive and pushing
   it to AssemblyAI is slow, and the person who just tapped Save is standing in
   the harbor holding a phone. A one-off time trigger is the only way an Apps
   Script request can start work it does not then wait for.

   WHAT HAPPENS WITHOUT A KEY. The audio is still recorded, still filed, still
   playable. Only the typed-up text is missing, and the note says so instead of
   sitting on "transcribing..." for ever. That is the same way the service
   tracker degrades, and it is why the recorder is worth having before the key
   is installed.

   NO SCANNING. The sheet is not walked to find pending work — that is the
   mistake that made the storage view time out. A note carries an id, the queue
   and the transcript-id mapping live in Script Properties, and the webhook
   goes straight to the row it names.
========================================================================= */
const TRQ_PROP_ = 'PLACEMENT_TRANSCRIPT_QUEUE';
const TR_MAP_ = 'YTR_';                  // YTR_<assemblyId> -> {qn, noteId}
const TR_HOOK_PROP_ = 'PLACEMENT_HOOK_KEY';

function assemblyKey_() {
  return String(props_().getProperty('ASSEMBLYAI_API_KEY') || '').trim();
}
/* The shared secret on the webhook URL. Minted once, on this deployment, and
   never printed anywhere a customer could see. It is the only thing standing
   between the public /exec and anybody who can guess a transcript id. */
function transcriptHookKey_() {
  const p = props_();
  /* Falls back to the pre-rename property name so a secret already minted
     under it (and already handed to AssemblyAI on an in-flight webhook URL)
     keeps working across the rename instead of being silently orphaned. */
  let k = p.getProperty(TR_HOOK_PROP_) || p.getProperty('YARD_HOOK_KEY');
  if (!k) k = Utilities.getUuid().replace(/-/g, '');
  p.setProperty(TR_HOOK_PROP_, k);
  return k;
}
function transcriptHookUrl_() {
  /* Built from the WEB_APP_URL constant, never from the script service's own
     idea of its URL: that returns the /dev address from some contexts, and a
     /dev webhook only ever answers the owner — AssemblyAI would get a Google
     error page and the note would sit pending for ever. (CLAUDE.md §7, and
     verify.sh greps for the call itself, which is why it is not written here.) */
  return WEB_APP_URL + '?hook=transcript&k=' + encodeURIComponent(transcriptHookKey_());
}

function props_() { return PropertiesService.getScriptProperties(); }

/* ---- the queue -------------------------------------------------------- */
function queueTranscript_(qn, noteId, fileId) {
  const p = props_();
  let q = [];
  try { q = JSON.parse(p.getProperty(TRQ_PROP_) || p.getProperty('YARD_TRANSCRIPT_QUEUE') || '[]'); } catch (e) { q = []; }
  q.push({ qn: qn, noteId: noteId, fileId: fileId });
  /* A runaway queue must not become a payload nothing can read back. */
  if (q.length > 100) q = q.slice(-100);
  p.setProperty(TRQ_PROP_, JSON.stringify(q));
  /* One trigger at a time: two people recording at once want one run that
     picks up both, not two runs against the trigger quota. */
  try {
    const already = ScriptApp.getProjectTriggers().some(function (t) {
      return t.getHandlerFunction() === 'processTranscriptQueue';
    });
    if (!already) ScriptApp.newTrigger('processTranscriptQueue').timeBased().after(5000).create();
  } catch (e) {
    /* Out of triggers, or this deployment cannot install one. The note is
       already marked pending and the queue is on disk, so sweepTranscripts
       still gets there — late words beat a save that hangs. */
  }
}

function processTranscriptQueue() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'processTranscriptQueue') {
      try { ScriptApp.deleteTrigger(t); } catch (e) {}
    }
  });
  submitQueuedTranscripts_();
}

function submitQueuedTranscripts_() {
  const p = props_();
  let q = [];
  try { q = JSON.parse(p.getProperty(TRQ_PROP_) || p.getProperty('YARD_TRANSCRIPT_QUEUE') || '[]'); } catch (e) { q = []; }
  if (!q.length) return;
  /* Taken off the queue before the work, so a run that dies on one recording
     does not replay it for ever. The note keeps its pending mark either way,
     and the sweep is what rescues a genuinely lost one. */
  p.setProperty(TRQ_PROP_, '[]');
  q.forEach(function (job) {
    try { submitTranscript_(job.qn, job.noteId, job.fileId); }
    catch (err) { markTranscript_(job.qn, job.noteId, 'failed', '', err); }
  });
}

function submitTranscript_(qn, noteId, fileId) {
  const key = assemblyKey_();
  if (!key) {
    markTranscript_(qn, noteId, 'failed', '',
      'No ASSEMBLYAI_API_KEY on this deployment — the recording is saved, but nothing typed it up.');
    return;
  }
  const bytes = DriveApp.getFileById(fileId).getBlob().getBytes();
  const up = UrlFetchApp.fetch('https://api.assemblyai.com/v2/upload', {
    method: 'post', contentType: 'application/octet-stream',
    headers: { authorization: key }, payload: bytes, muteHttpExceptions: true
  });
  if (up.getResponseCode() >= 300) throw new Error('upload failed (' + up.getResponseCode() + ')');
  const uploadUrl = JSON.parse(up.getContentText()).upload_url;

  const body = { audio_url: uploadUrl, punctuate: true, format_text: true, language_code: 'en_us',
                 webhook_url: transcriptHookUrl_() };
  const made = UrlFetchApp.fetch('https://api.assemblyai.com/v2/transcript', {
    method: 'post', contentType: 'application/json',
    headers: { authorization: key }, payload: JSON.stringify(body), muteHttpExceptions: true
  });
  if (made.getResponseCode() >= 300) throw new Error('request failed (' + made.getResponseCode() + ')');
  const id = String(JSON.parse(made.getContentText()).id || '');
  if (!id) throw new Error('AssemblyAI returned no transcript id');
  /* The mapping is how the webhook finds one row without reading the sheet. */
  props_().setProperty(TR_MAP_ + id, JSON.stringify({ qn: qn, noteId: noteId }));
  markTranscript_(qn, noteId, 'pending', id, '');
}

/* ---- writing the answer back onto one note ---------------------------- */
function markTranscript_(qn, noteId, status, tid, err) {
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return;
  const d = ctx.d;
  const note = (d.placementNotes || d.yardNotes || []).filter(function (n) { return n.id === noteId; })[0];
  if (!note) return;
  note.tstatus = status;
  if (tid) note.tid = tid;
  if (err) note.terror = String((err && err.message) || err).substr(0, 300);
  else delete note.terror;
  /* Payload only. A transcript is not a change to the quote: no status, no
     re-price, no new PDF — the same rule the note itself follows. */
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
}

function applyTranscript_(transcriptId) {
  const p = props_();
  const raw = p.getProperty(TR_MAP_ + transcriptId);
  if (!raw) return;                       // not ours, or already applied
  let map;
  try { map = JSON.parse(raw); } catch (e) { p.deleteProperty(TR_MAP_ + transcriptId); return; }
  const key = assemblyKey_();
  if (!key) return;
  const res = UrlFetchApp.fetch('https://api.assemblyai.com/v2/transcript/' + transcriptId, {
    method: 'get', headers: { authorization: key }, muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) return;   // leave it pending; the sweep retries
  const body = JSON.parse(res.getContentText());
  if (body.status === 'completed') {
    const ctx = findQuoteCtx_(map.qn);
    if (ctx) {
      const note = (ctx.d.placementNotes || ctx.d.yardNotes || []).filter(function (n) { return n.id === map.noteId; })[0];
      if (note) {
        note.transcript = String(body.text || '').substr(0, PLACEMENT_NOTE_MAX_);
        note.tstatus = 'done';
        delete note.terror;
        ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(ctx.d));
      }
    }
    p.deleteProperty(TR_MAP_ + transcriptId);
  } else if (body.status === 'error') {
    /* A transcript that errored still calls back. Recording the failure is
       what stops a note sitting on "transcribing..." for ever. */
    markTranscript_(map.qn, map.noteId, 'failed', transcriptId, body.error || 'Transcription failed');
    p.deleteProperty(TR_MAP_ + transcriptId);
  }
  /* Anything else is still queued or processing — leave it for the sweep. */
}

/* ---- the public door -------------------------------------------------- */
function transcriptWebhook_(params, body) {
  /* Wrong key, or no key: say nothing useful. This is on the same /exec the
     customer page uses, so it answers a guess exactly as it answers a probe. */
  if (String(params.k || '') !== transcriptHookKey_()) return { ok: 0 };
  const id = String((body && body.transcript_id) || params.transcript_id || '');
  if (id) { try { applyTranscript_(id); } catch (e) {} }
  return { ok: 1 };
}

/* Safety net for a webhook that never arrived — a deploy mid-transcription, a
   delivery Google dropped, or a queue run that never happened.
   PUBLIC NAME ON PURPOSE: a trailing underscore marks a function private in
   Apps Script, and a private function is not dependable as a trigger handler.
   Every other trigger entry point here (dailyReminderCheck, dailyBackup,
   processTranscriptQueue) is named the same way for the same reason. */
function sweepTranscripts() {
  try { submitQueuedTranscripts_(); } catch (e) {}
  if (!assemblyKey_()) return;
  const p = props_();
  const all = p.getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(TR_MAP_) !== 0) return;
    try { applyTranscript_(k.substr(TR_MAP_.length)); } catch (e) {}
  });
}



/* ======================= BULK IMPORT OF A SEASON FOLDER ==================
 * "Mass import all the ones in the drive folder, put it in an Import category
 * and I'll send them off manually" -- Chris, Sept 2026. Roughly 149 files in
 * "Storage 2025-2026", one per customer, from the era before this system.
 *
 * THREE THINGS SHAPE THIS, and none of them are the parsing:
 *
 * 1. IT CANNOT RUN IN ONE GO. Every file is an .ods, and reading one means
 *    uploading it to Drive as a temporary Google Sheet (legacyReadGrid_ ->
 *    uploadAsSheet_). That is seconds each, and Apps Script stops a script at
 *    six minutes. So this is a RESUMABLE WORKLIST: each run takes as many
 *    files as it can inside its own budget, writes progress to Script
 *    Properties, and re-arms a trigger to carry on. Interrupt it, run out of
 *    quota, lose the tab -- it picks up where it stopped.
 *
 * 2. THE DRY RUN IS THE APPROVAL. Pass one reads every file and writes a
 *    REPORT sheet to Drive: what parsed, what it priced, what it would skip
 *    and why. Nothing touches the quote spreadsheet. Chris reads it, deletes
 *    any row he does not want, and pass two imports exactly what the report
 *    still lists. The report is both the record and the control.
 *
 * 3. THE DANGER IS DUPLICATES, NOT OVERWRITES. importApplyCore_ always mints
 *    a new quote number and appends, so nothing can be overwritten -- but half
 *    these customers already have a 2026-27 quote. Matching is on last name
 *    plus unit type, and a match is SKIPPED and reported rather than imported.
 * ======================================================================= */

const BULKIMP_PROP_ = 'BULK_IMPORT_STATE';
const BULKIMP_REPORT_PROP_ = 'BULK_IMPORT_REPORT_ID';
/* Four files in that folder are not customer quotes. Left in, they import as
   a nameless $0 quote that somebody then has to find and delete. */
const BULKIMP_NOT_A_QUOTE_ = [
  /master pricing/i,          // the price list itself
  /^~\$/,                     // LibreOffice lock file
  /storage list/i,            // "aaaaa Storage List"
  /^deposits?\b/i,            // the deposits ledger
  /^winter services menu template/i,   // the blank template
  /^winter services\.(ods|xlsx)$/i     // an untitled copy of it
];
function bulkImportNotAQuote_(name) {
  const n = String(name || '');
  return BULKIMP_NOT_A_QUOTE_.some(function (re) { return re.test(n); });
}

/* Each run stops with time to spare: the write that follows must finish, and a
   script killed mid-write is the one outcome there is no log of. */
const BULKIMP_BUDGET_MS_ = 240000;   // 4 minutes of a 6-minute ceiling

function bulkImportState_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(BULKIMP_PROP_) || 'null'); }
  catch (e) { return null; }
}
function bulkImportSave_(st) {
  PropertiesService.getScriptProperties().setProperty(BULKIMP_PROP_, JSON.stringify(st));
}
function bulkImportClear_() {
  PropertiesService.getScriptProperties().deleteProperty(BULKIMP_PROP_);
}

/* Every quote already in the system, keyed for duplicate matching. Reads two
   columns, never the payload -- that column is kilobytes per quote and reading
   it to compare a surname is what made the storage view time out once already
   (CLAUDE.md section 7). */
function bulkImportExistingIndex_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const idx = {};
  ss.getSheets().forEach(function (sh) {
    if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
    if (isImportTab_(sh.getName())) return;     // a previous run is not "already quoted"
    const last = sh.getLastRow();
    if (last < 2) return;
    const vals = sh.getRange(2, 1, last - 1, COL.UNIT).getValues();
    vals.forEach(function (r) {
      const ln = String(r[COL.LAST - 1] || '').trim().toLowerCase();
      if (!ln) return;
      const unit = String(r[COL.UNIT - 1] || '').trim().toLowerCase();
      const qn = String(r[COL.QN - 1] || '').trim();
      (idx[ln] = idx[ln] || []).push({ qn: qn, unit: unit });
    });
  });
  return idx;
}
/* Last name plus unit type. Surname alone would skip a customer who stores a
   boat AND a jet ski under one name -- which several of them do, and those are
   two quotes, not one. */
function bulkImportDuplicateOf_(idx, lastName, unit) {
  const ln = String(lastName || '').trim().toLowerCase();
  if (!ln || !idx[ln]) return '';
  const u = String(unit || '').trim().toLowerCase();
  const hit = idx[ln].filter(function (e) { return e.unit === u; })[0];
  return hit ? hit.qn : '';
}

const BULKIMP_HEAD_ = ['Import?', 'File', 'Customer', 'Unit', 'Dimensions',
  'Priced now', 'Old sheet said', 'Verdict', 'Notes', 'File ID'];

/* Build the worklist. Reads the folder only -- no file is opened here, so this
   returns in a second however big the folder is. */
function bulkImportStart_(mode) {
  const m = (mode === 'apply') ? 'apply' : 'scan';
  const folder = legacyFolder_();
  if (!folder) throw new Error('No season folder found on Drive. Expected one named like "Storage 2025-2026".');

  let jobs = [];
  if (m === 'apply') {
    /* Pass two imports exactly what the report still says to import. Chris
       deleting a row is how he says no to one. */
    jobs = bulkImportReadReport_();
    if (!jobs.length) throw new Error('Nothing marked for import. Run bulkImport1_Scan() first, then check the report.');
  } else {
    const it = folder.getFiles();
    while (it.hasNext()) {
      const f = it.next();
      const n = f.getName();
      if (bulkImportNotAQuote_(n)) continue;
      if (LEGACY_SHEET_MIMES_.indexOf(f.getMimeType()) < 0) continue;
      jobs.push({ id: f.getId(), name: n });
    }
    jobs.sort(function (a, b) {
      return legacyLabel_(a.name).toLowerCase() < legacyLabel_(b.name).toLowerCase() ? -1 : 1;
    });
  }

  const st = { mode: m, folder: folder.getName(), at: new Date().toISOString(),
               jobs: jobs.map(function (j) { return j.id; }),
               names: {}, i: 0, done: 0, failed: 0, skipped: 0, imported: 0,
               reportId: '' };
  jobs.forEach(function (j) { st.names[j.id] = j.name; });
  bulkImportSave_(st);

  if (m === 'scan') {
    st.reportId = bulkImportNewReport_(folder.getName(), jobs.length);
    bulkImportSave_(st);
  }
  bulkImportArm_();
  return { ok: 1, mode: m, files: jobs.length, folder: folder.getName(),
           report: st.reportId ? 'https://docs.google.com/spreadsheets/d/' + st.reportId + '/edit' : '' };
}

function bulkImportNewReport_(folderName, n) {
  const ss = SpreadsheetApp.create('Bulk import report — ' + folderName + ' — ' +
    Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'));
  const sh = ss.getSheets()[0];
  sh.setName('Report');
  sh.appendRow(BULKIMP_HEAD_);
  sh.getRange(1, 1, 1, BULKIMP_HEAD_.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.appendRow(['', 'Scanning ' + n + ' files…', '', '', '', '', '', '', '', '']);
  PropertiesService.getScriptProperties().setProperty(BULKIMP_REPORT_PROP_, ss.getId());
  /* Chris opens this from his own account, so it has to be reachable the same
     way the signed contracts and photo folders are. */
  try { DriveApp.getFileById(ss.getId()).setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.EDIT); } catch (e) {}
  return ss.getId();
}

/* The rows of the report that still say IMPORT. Deleting a row, or changing
   its first cell, is how a file is excluded from pass two. */
function bulkImportReadReport_() {
  const id = PropertiesService.getScriptProperties().getProperty(BULKIMP_REPORT_PROP_);
  if (!id) throw new Error('No scan report yet — run bulkImport1_Scan() first.');
  const sh = SpreadsheetApp.openById(id).getSheetByName('Report');
  if (!sh) throw new Error('That report has no Report tab.');
  const last = sh.getLastRow();
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, BULKIMP_HEAD_.length).getValues();
  const out = [];
  vals.forEach(function (r) {
    const flag = String(r[0] || '').trim().toUpperCase();
    const fid = String(r[BULKIMP_HEAD_.length - 1] || '').trim();
    if (flag === 'IMPORT' && fid) out.push({ id: fid, name: String(r[1] || '') });
  });
  return out;
}

function bulkImportArm_() {
  try {
    const already = ScriptApp.getProjectTriggers().some(function (t) {
      return t.getHandlerFunction() === 'bulkImportStep';
    });
    if (!already) ScriptApp.newTrigger('bulkImportStep').timeBased().after(5000).create();
  } catch (e) { /* out of triggers: the next manual run still continues it */ }
}
function bulkImportDisarm_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'bulkImportStep') {
      try { ScriptApp.deleteTrigger(t); } catch (e) {}
    }
  });
}


/* A RUN THAT DIES MUST SAY SO.
   ---------------------------------------------------------------------------
   The first real run of this stalled in total silence: the report sat on
   "Scanning 139 files…", no email arrived, and the editor said "Execution
   Complete" because bulkImport1_Scan only builds the worklist and returns. The
   work happens on a trigger, and bulkImportStep deletes its own trigger before
   doing anything -- so one throw outside the per-file catch disarmed the run,
   killed it, and left nothing behind to say why.

   Silence is the one outcome a background job must not have. Anything that
   escapes now lands in the report and in Chris's inbox, and the run stops on
   purpose rather than by accident. Two retries first, because the failures
   this is most likely to hit -- a Drive hiccup, a timeout on one bad file --
   are the kind that pass on a second attempt. */
function bulkImportBlewUp_(err) {
  const msg = String((err && err.stack) || (err && err.message) || err).slice(0, 900);
  const st = bulkImportState_();
  if (!st) { console.error('bulk import failed with no state: ' + msg); return; }
  st.errors = (st.errors || 0) + 1;
  st.lastError = msg;
  bulkImportSave_(st);
  console.error('bulk import step failed (attempt ' + st.errors + '): ' + msg);
  try {
    bulkImportAppendReport_(st, [['', '(run error ' + st.errors + ')', '', '', '', '', '',
      st.errors < 3 ? 'RETRYING' : 'RUN STOPPED', msg.slice(0, 400), '']]);
  } catch (e) { /* the report itself may be what broke */ }
  if (st.errors < 3) { bulkImportArm_(); return; }
  try {
    MailApp.sendEmail({
      to: REPORT_EMAIL,
      subject: 'Bulk import STOPPED after ' + st.done + ' of ' + st.jobs.length + ' files',
      body: 'The ' + st.mode + ' run stopped on an error it hit three times.\n\n' + msg +
        '\n\nNothing is half-written: every file already processed is in the report, and\n' +
        'bulkImportContinue() picks up from file ' + (st.i + 1) + ' when you are ready.\n\n' +
        (st.reportId ? 'Report: https://docs.google.com/spreadsheets/d/' + st.reportId + '/edit' : '')
    });
  } catch (e) { console.error('could not send the failure note: ' + e); }
}

/* One slice of the worklist. Separate from bulkImportStep so the foreground
   runner can call it too and let the editor show a stack trace. */
function bulkImportSlice_() {
  /* One slice at a time (claimLease_). Two slices reading the same st.i is
     what imported eleven customers twice on 22 Sep 2026. The loser touches
     nothing — not even the trigger: the slice that holds the lease re-arms
     when it ends. */
  const lease = claimLease_('bulkImport', BULKIMP_LEASE_MS_);
  if (!lease) return { busy: true };
  try { return bulkImportSliceCore_(); }
  finally { releaseLease_('bulkImport', lease); }
}

/* Just over the six-minute execution ceiling, so a slice killed mid-run frees
   the job for the next trigger rather than locking it out. */
const BULKIMP_LEASE_MS_ = 6.5 * 60 * 1000;

/* Is the run this slice started on still the run on file? Stop clears the
   state and a new start replaces it; either way this slice must not write
   another quote, nor save its old state back over the new one. */
function bulkImportStillOurs_(st) {
  const cur = bulkImportState_();
  return !!(cur && cur.at === st.at && cur.mode === st.mode);
}

function bulkImportSliceCore_() {
  const st = bulkImportState_();
  if (!st || st.i >= st.jobs.length) { bulkImportClear_(); return { done: true }; }

  const started = Date.now();
  const master = legacyMasterGrid_();
  const idx = bulkImportExistingIndex_();
  const who = { name: 'Bulk import' };
  const rows = [];

  while (st.i < st.jobs.length && (Date.now() - started) < BULKIMP_BUDGET_MS_) {
    const fid = st.jobs[st.i];
    const name = st.names[fid] || fid;
    st.i++;
    let row;
    try { row = bulkImportOne_(fid, name, master, idx, st, who); }
    catch (err) {
      st.failed++;
      row = ['', name, '', '', '', '', '', 'COULD NOT READ',
             String(err && err.message || err).slice(0, 300), fid];
    }
    rows.push(row);
    st.done++;
    /* Progress is saved after every file, not once per slice: a slice killed
       by the ceiling would otherwise leave st.i where it started, and the next
       one would import every file this one already wrote. Checked first: a
       Stop pressed while that file was being read must not be undone by
       saving this slice's state back over it. */
    if (!bulkImportStillOurs_(st)) {
      bulkImportAppendReport_(st, rows);
      return { done: true, stopped: true };
    }
    bulkImportSave_(st);
  }

  if (rows.length) bulkImportAppendReport_(st, rows);
  if (!bulkImportStillOurs_(st)) return { done: true, stopped: true };
  /* A slice that got somewhere resets the error count: the next failure is a
     new problem, not the third strike of an old one. */
  if (rows.length) { st.errors = 0; }
  bulkImportSave_(st);

  if (st.i < st.jobs.length) { bulkImportArm_(); return { done: false, at: st.i, of: st.jobs.length }; }
  bulkImportFinish_(st);
  return { done: true, at: st.i, of: st.jobs.length };
}

/* One file. Returns the report row. In scan mode it writes nothing; in apply
   mode it creates the quote on IMPORT_TAB. */
function bulkImportOne_(fid, name, master, idx, st, who) {
  const rows = legacyReadGrid_(fid, name);
  if (!rows || !rows.length) {
    st.failed++;
    return ['', name, '', '', '', '', '', 'EMPTY FILE', 'Nothing readable in it.', fid];
  }
  const parsed = parseLegacyGrid_(rows, master);
  const mapped = legacyToState_(parsed, null);
  const owner = String(parsed.owner || '').trim();
  const parts = owner.split(/\s+/);
  const lastName = parts.length > 1 ? parts[parts.length - 1] : owner;

  if (!owner) {
    st.failed++;
    return ['', name, '', '', '', '', '', 'NO CUSTOMER NAME',
            'The sheet has no owner on it — import this one by hand.', fid];
  }

  let total = '', unitLabel = '';
  try {
    const r = computeQuote(mapped.state);
    total = usd_(r.lines.reduce(function (a, l) { return a + Number(l.amt || 0); }, 0));
  } catch (e) {
    st.failed++;
    return ['', name, owner, '', '', '', '', 'COULD NOT PRICE',
            String(e && e.message || e).slice(0, 300), fid];
  }
  const u = mapped.state.unit;
  unitLabel = u === 'jetski' ? 'Jet ski' : u === 'golf' ? 'Golf cart' : u === 'ebike' ? 'E-bike' : 'Boat';

  const dupe = bulkImportDuplicateOf_(idx, lastName, unitLabel);
  const notes = (parsed.warnings || []).concat(mapped.notes || []).join(' · ').slice(0, 500);
  /* What the old sheet itself came to, summed from the lines it had ticked --
     parseLegacyGrid_ reports the lines, not a total. Worth showing next to the
     new figure: a big gap is either a rate change or a misread file, and the
     report is where that gets noticed rather than in a customer's inbox. */
  const oldSum = (parsed.picked || []).reduce(function (a, x) {
    return a + (x && typeof x.amount === 'number' ? x.amount : 0);
  }, 0);
  const oldTotal = parsed.totalUnreliable ? '(several storage options priced side by side)'
                 : oldSum ? usd_(oldSum) : '';

  if (dupe) {
    st.skipped++;
    return ['SKIP', name, owner, unitLabel, dimsString(mapped.state) || '', total, oldTotal,
            'ALREADY QUOTED — ' + dupe,
            'A ' + unitLabel.toLowerCase() + ' for this surname is already in the system. ' +
            'Change this cell to IMPORT if it is a different unit.', fid];
  }

  if (st.mode !== 'apply') {
    return ['IMPORT', name, owner, unitLabel, dimsString(mapped.state) || '', total, oldTotal,
            'READY', notes, fid];
  }

  const res = importApplyCore_(who, mapped.state, {
    owner: owner, file: name, oldTotal: oldTotal,
    oldTotalUnreliable: !!parsed.totalUnreliable,
    note: 'Bulk import from ' + st.folder + '. Nothing has been sent to this customer.'
  }, IMPORT_TAB);

  if (!res || !res.ok) {
    st.failed++;
    return ['', name, owner, unitLabel, '', total, oldTotal, 'IMPORT FAILED',
            String((res && res.error) || 'unknown').slice(0, 300), fid];
  }
  st.imported++;
  /* Added to the index so a folder holding the same customer twice does not
     import them twice in one run. */
  (idx[String(lastName).trim().toLowerCase()] = idx[String(lastName).trim().toLowerCase()] || [])
    .push({ qn: res.quoteNo, unit: unitLabel.toLowerCase() });
  return ['IMPORTED ' + res.quoteNo, name, owner, unitLabel,
          dimsString(mapped.state) || '', res.total, oldTotal, 'IMPORTED', notes, fid];
}

function bulkImportAppendReport_(st, rows) {
  const id = st.reportId || PropertiesService.getScriptProperties().getProperty(BULKIMP_REPORT_PROP_);
  if (!id) return;
  try {
    const sh = SpreadsheetApp.openById(id).getSheetByName('Report');
    if (!sh) return;
    /* The placeholder line the report opens with, replaced by the first slice
       rather than left above real data. */
    if (sh.getLastRow() === 2 && String(sh.getRange(2, 2).getValue()).indexOf('Scanning') === 0) {
      sh.deleteRow(2);
    }
    if (st.mode === 'apply') {
      /* Pass two rewrites the verdict in place, so one report tells the whole
         story instead of two half-stories in two files. */
      const last = sh.getLastRow();
      const ids = last > 1 ? sh.getRange(2, BULKIMP_HEAD_.length, last - 1, 1).getValues() : [];
      rows.forEach(function (r) {
        const fid = r[BULKIMP_HEAD_.length - 1];
        for (let i = 0; i < ids.length; i++) {
          if (String(ids[i][0]) === String(fid)) {
            sh.getRange(i + 2, 1, 1, BULKIMP_HEAD_.length).setValues([r]);
            return;
          }
        }
        sh.appendRow(r);
      });
    } else {
      sh.getRange(sh.getLastRow() + 1, 1, rows.length, BULKIMP_HEAD_.length).setValues(rows);
    }
  } catch (e) { console.error('bulk report write failed: ' + e); }
}

function bulkImportFinish_(st) {
  const url = st.reportId ? 'https://docs.google.com/spreadsheets/d/' + st.reportId + '/edit' : '(no report)';
  const what = st.mode === 'apply'
    ? st.imported + ' imported, ' + st.skipped + ' skipped as already quoted, ' + st.failed + ' failed'
    : st.done + ' read, ' + st.skipped + ' would be skipped as already quoted, ' + st.failed + ' unreadable';
  auditLog_('Bulk import', 'Bulk ' + st.mode + ' of "' + st.folder + '": ' + what);
  try {
    MailApp.sendEmail({
      to: REPORT_EMAIL,
      subject: 'Bulk import ' + (st.mode === 'apply' ? 'finished' : 'scan finished') + ' — ' + what,
      body: 'Folder: ' + st.folder + '\n' + what + '\n\nReport: ' + url + '\n\n' +
        (st.mode === 'apply'
          ? 'Every quote is on the "' + IMPORT_TAB + '" tab. Nothing has been emailed to anybody.\n' +
            'They are invisible to Harbor Haul Out, the haul-out sheets and the 9am reminder until you send one off.'
          : 'NOTHING HAS BEEN WRITTEN to the quote sheet yet.\n' +
            'Open the report, delete any row you do not want (or change its first cell from IMPORT),\n' +
            'then run bulkImport2_Apply() to import what is left.')
    });
  } catch (e) { console.error('bulk finish email failed: ' + e); }
  bulkImportClear_();
}

/* ===================== WHAT YOU RUN, IN THE ORDER YOU RUN IT ============
 * The Apps Script editor's Run dropdown lists top-level functions in FILE
 * ORDER and hides anything ending in an underscore. That makes the order of
 * the five below the only documentation a person gets at the moment they are
 * about to click something, so it is deliberate: the two numbered passes
 * first, then the three you reach for when a run needs a push or a look.
 *
 * Everything else in this section is machinery and ends in _ so it stays out
 * of that list. bulkImportStep is the one exception — it is a TRIGGER handler,
 * and a trailing underscore makes those fire unreliably (the trap
 * sweepTranscripts hit), so it has to be public. It sits last, after the
 * things a human actually picks.
 * ===================================================================== */

/* PASS ONE. Reads every file in the season folder and writes a report to
   Drive. Touches the quote spreadsheet only to read it. */
function bulkImport1_Scan() {
  const r = bulkImportStart_('scan');
  console.log('Scanning ' + r.files + ' files from "' + r.folder + '".');
  console.log('Report: ' + r.report);
  console.log('It runs in the background; you get an email when it finishes.');
  return r;
}

/* PASS TWO. Imports every row the report still marks IMPORT, onto the Import
   tab. Run it only after reading the report that pass one produced. */
function bulkImport2_Apply() {
  const r = bulkImportStart_('apply');
  console.log('Importing ' + r.files + ' quotes onto the "' + IMPORT_TAB + '" tab.');
  console.log('It runs in the background; you get an email when it finishes.');
  return r;
}

/* PUSH THE CURRENT PASS ALONG BY HAND, in the foreground, letting anything
   that goes wrong reach the screen you are looking at. Use it after either
   numbered pass: when the background run has stalled, or simply instead of it
   — click, watch the log, click again. A one-off migration does not need to be
   invisible to be resumable, and the trigger only exists so you need not
   click. */
function bulkImportContinue() {
  const before = bulkImportState_();
  if (!before) {
    console.log('Nothing queued. Run bulkImport1_Scan() (or bulkImport2_Apply()) first.');
    return { ok: 0, error: 'nothing queued' };
  }
  console.log(before.mode + ': starting at file ' + (before.i + 1) + ' of ' + before.jobs.length +
    (before.lastError ? '\nLast error was: ' + before.lastError : ''));
  /* Deliberately NOT caught: the whole point is that the editor shows the
     stack. bulkImportStep keeps its catch, because nobody is watching that. */
  const r = bulkImportSlice_();
  const after = bulkImportState_();
  if (r && r.busy) {
    console.log('Another slice of this run is working right now (the background trigger, or a second ' +
      'click). Nothing was done here — leave it, or run bulkImportStatus() to watch it move.');
  } else if (r && r.stopped) {
    console.log('The run was stopped (or replaced by a new one) while this slice was working. Nothing more was written.');
  } else if (r && r.done) {
    console.log('Finished. Check your email and the report.');
  } else if (after) {
    console.log('Stopped at ' + after.i + ' of ' + after.jobs.length + ' (time budget). ' +
      after.imported + ' imported · ' + after.skipped + ' skipped · ' + after.failed + ' failed.');
    console.log('Run bulkImportContinue() again to continue — or leave it, a trigger is armed.');
  }
  return r;
}

/* Where has it got to, and stopping it. */
function bulkImportStatus() {
  const st = bulkImportState_();
  if (!st) { console.log('Nothing running.'); return { ok: 1, running: false }; }
  const msg = st.mode + ': ' + st.i + ' of ' + st.jobs.length + ' done · ' +
    st.imported + ' imported · ' + st.skipped + ' skipped · ' + st.failed + ' failed';
  console.log(msg);
  return { ok: 1, running: true, mode: st.mode, at: st.i, of: st.jobs.length,
           imported: st.imported, skipped: st.skipped, failed: st.failed };
}
function bulkImportStop() {
  bulkImportDisarm_(); bulkImportClear_();
  console.log('Stopped. Nothing already written is undone — delete rows from the Import tab if you need to.');
  return { ok: 1 };
}
/* PUT THE IMPORT TAB BACK, and re-arm the report so the lost quotes can be
   re-imported.
   ---------------------------------------------------------------------------
   The first bulk run wrote every quote into ROW 1 of a brand-new Import tab,
   each one over the last, because appendRow(blanks) + getLastRow() answered 1
   (see importApplyCore_). Two consequences, and this undoes both:

     1. "Quote #" was gone from C1, so EVERY sheet sweep skipped the tab —
        findQuoteCtx_, adminSearch, the backup, all of it. The one surviving
        quote was invisible to the console. A header row is inserted above it,
        which rescues it into row 2 where it belongs.

     2. The report marks ~40 files "IMPORTED QW-…", and bulkImportReadReport_
        only re-imports rows that say IMPORT. Those quote numbers point at rows
        that no longer exist, so they are reset to IMPORT — except the survivor,
        which is a real quote and must not be imported twice.

   Nothing is actually lost: the .ods files are untouched, the report names
   every one, and re-running bulkImport2_Apply() recreates them. The orphaned
   quote numbers stay spent, which costs nothing — uniqueQuoteNo_ hands out the
   next free one either way. */
function bulkImportRepair() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(IMPORT_TAB);
  if (!sh) { console.log('No "' + IMPORT_TAB + '" tab — nothing to repair.'); return { ok: 1, nothing: true }; }

  const survivors = [];
  const headerOk = String(sh.getRange(1, COL.QN).getValue() || '') === 'Quote #';
  if (headerOk) {
    console.log('Header row is intact — the tab was not damaged.');
  } else {
    /* Row 1 holds a quote rather than the headers. Push everything down and
       write the headers back above it; the quote lands on row 2. */
    const stranded = String(sh.getRange(1, COL.QN).getValue() || '');
    sh.insertRowBefore(1);
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    console.log('Restored the header row. Rescued ' + (stranded || '(a row with no quote number)') +
      ' into row 2.');
    if (stranded) survivors.push(stranded);
  }

  /* Whatever is on the tab now is real and must not be re-imported. */
  const last = sh.getLastRow();
  if (last > 1) {
    sh.getRange(2, COL.QN, last - 1, 1).getValues().forEach(function (r) {
      const q = String(r[0] || '').trim();
      if (q && survivors.indexOf(q) < 0) survivors.push(q);
    });
  }
  console.log('Quotes actually on the tab: ' + (survivors.join(', ') || 'none'));

  /* Re-arm the report. */
  const id = PropertiesService.getScriptProperties().getProperty(BULKIMP_REPORT_PROP_);
  let rearmed = 0, kept = 0;
  if (!id) {
    console.log('No scan report on file — run bulkImport1_Scan() again before importing.');
  } else {
    const rs = SpreadsheetApp.openById(id).getSheetByName('Report');
    const n = rs ? rs.getLastRow() : 0;
    if (n > 1) {
      const flags = rs.getRange(2, 1, n - 1, 1).getValues();
      for (let i = 0; i < flags.length; i++) {
        const v = String(flags[i][0] || '').trim();
        if (v.indexOf('IMPORTED ') !== 0) continue;
        const qn = v.slice('IMPORTED '.length).trim();
        if (survivors.indexOf(qn) > -1) { kept++; continue; }   // that one really is there
        rs.getRange(i + 2, 1).setValue('IMPORT');
        rearmed++;
      }
    }
    console.log('Report: ' + rearmed + ' row(s) set back to IMPORT, ' + kept + ' left as imported.');
  }

  auditLog_('Bulk import', 'Repaired the ' + IMPORT_TAB + ' tab' +
    (headerOk ? ' (header was fine)' : ' (header restored)') +
    '; ' + rearmed + ' report row(s) re-armed.');
  console.log('\nNow run bulkImport2_Apply() to bring the rest back in.');
  return { ok: 1, headerWasOk: headerOk, onTab: survivors.length, rearmed: rearmed };
}

/* ===================== THE SAME THING, FROM THE CONSOLE ================
 * Chris lives in the staff console, not the Apps Script editor, and the
 * editor's Run dropdown lists every top-level function in the file in file
 * order -- hundreds of them. Telling somebody to scroll to line 3756 to start
 * a migration is not an interface.
 *
 * So the console drives it too. Every call here is FAST on purpose: starting a
 * run queues the worklist and arms the trigger, and the reading of 139 files
 * happens on that trigger. Nothing here waits for it. That matters because a
 * slow console call is a dropped console call (CLAUDE.md section 7), and
 * dropping the one that starts an import is how you end up running it twice.
 *
 * Admin only. This writes ~139 quotes; it is not a `keys` or `adjust` job.
 * ===================================================================== */
function adminBulkImportStart(token, mode) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  const running = bulkImportState_();
  if (running && running.i < running.jobs.length) {
    return { ok: 0, error: 'A ' + running.mode + ' run is already going (' + running.i +
      ' of ' + running.jobs.length + '). Let it finish, or stop it first.' };
  }
  try {
    const r = bulkImportStart_(mode === 'apply' ? 'apply' : 'scan');
    auditLog_(who.name, 'Bulk import ' + r.mode + ' started from the console — ' +
      r.files + ' file(s) from "' + r.folder + '"');
    return Object.assign({ ok: 1 }, r);
  } catch (err) { return { ok: 0, error: String(err.message || err) }; }
}

/* A read, so it can answer on GET when a POST goes missing. */
function adminBulkImportState(token) {
  requireAuth_(token, 'view');
  const st = bulkImportState_();
  const reportId = PropertiesService.getScriptProperties().getProperty(BULKIMP_REPORT_PROP_) || '';
  const report = reportId ? 'https://docs.google.com/spreadsheets/d/' + reportId + '/edit' : '';
  if (!st) return { ok: 1, running: false, report: report };
  return { ok: 1, running: st.i < st.jobs.length, mode: st.mode, folder: st.folder,
           at: st.i, of: st.jobs.length, imported: st.imported, skipped: st.skipped,
           failed: st.failed, lastError: st.lastError || '', report: report };
}

function adminBulkImportStop(token) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  bulkImportDisarm_(); bulkImportClear_();
  auditLog_(who.name, 'Bulk import stopped from the console');
  return { ok: 1, msg: 'Stopped. Nothing already written is undone.' };
}

/* Re-arms the trigger without doing the work, for the case where the run is
   queued but nothing is carrying it along. Fast, so the console can call it. */
function adminBulkImportNudge(token) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  const st = bulkImportState_();
  if (!st) return { ok: 0, error: 'Nothing queued.' };
  if (st.i >= st.jobs.length) return { ok: 0, error: 'That run has already finished.' };
  st.errors = 0; bulkImportSave_(st);
  bulkImportArm_();
  return { ok: 1, msg: 'Nudged — it should pick up within a few seconds.' };
}

function adminBulkImportRepair(token) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  try {
    const r = bulkImportRepair();
    return Object.assign({ ok: 1 }, r, {
      msg: (r.headerWasOk ? 'The Import tab was already fine. ' : 'Header row restored. ') +
           r.onTab + ' quote(s) really on the tab; ' + r.rearmed + ' report row(s) set back to IMPORT.' });
  } catch (err) { return { ok: 0, error: String(err.message || err) }; }
}

/* NOT FOR CLICKING — this is what the background trigger calls. Running it by
   hand works, but bulkImportContinue() is the one that shows you an error.
   Public only because a trigger handler with a trailing underscore fires
   unreliably (the trap sweepTranscripts hit); kept last so it is the furthest
   thing from the two passes at the top of the list. */
function bulkImportStep() {
  bulkImportDisarm_();
  try { bulkImportSlice_(); }
  catch (err) { bulkImportBlewUp_(err); }
}


/* ======================= WHERE A UNIT IS IN THE SEASON ==================
   One field, four states, and Harbor Haul Out's three lists are just this
   field read three ways:

     ''        nothing has happened yet. A boat in a slip is on TO PULL.
     'pulled'  we took it out of the water. Off the pull list, onto TO STORE.
     'dropped' the customer brought it to us. Onto TO STORE without ever
               having been on the pull list — most trailered units arrive
               this way and were never in the water at all.
     'stored'  it is in its spot. Onto STORED, and off the crew's back.
     'pickedup' a NO STORAGE unit went home with its owner. Chris, Oct 2026:
               a unit with no storage bought is never "stored" — the end of
               its season here is the customer collecting it. Same STORED
               list (the crew is done with it), and the two are exclusive:
               the server refuses 'pickedup' for a unit with storage and
               'stored' for one without — see noStorageOf_.

   WHY A PLAIN TOP-LEVEL FIELD and not the manual-ops journal that keys, slip
   and trailer location use: those are corrections to what the customer told
   us, they feed effectiveState_ and they re-run the pricing engine. This is
   not a correction and it is not an input to a price — it is a fact about a
   day's work. Journalling it would put a re-price in the path of a crew member
   tapping "stored" with cold hands, for no reason at all.

   It is carried across a customer save like the payments and the Harbor Haul
   Out log, because the customer's browser has never heard of it and would
   otherwise wipe the season's progress on their next save.

   Named `placement`, not `hho`: `hho` already means Heritage Harbor Ottawa
   elsewhere in this file (hhoAddr / s.hho / hhoTiers in
   pricing-engine.js), and reusing it here for Harbor Haul Out would recreate
   the exact kind of naming collision this rename exists to remove. Reads fall
   back to the pre-rename `d.yard` field so a quote saved before the rename
   keeps its season progress; every write lands on `d.placement` and drops the
   legacy field.
========================================================================= */
const PLACEMENT_STATES_ = {
  '':        { label: 'Not started',     list: 'pull'  },
  'pulled':  { label: 'Pulled',          list: 'store' },
  'dropped': { label: 'Dropped off',     list: 'store' },
  'stored':  { label: 'In storage',      list: 'stored' },
  'pickedup':{ label: 'Picked up',       list: 'stored' }
};

/* No storage bought, read off the EFFECTIVE state so a staff storage change
   counts. Decides whether a unit's season ends 'stored' or 'pickedup'. */
function noStorageOf_(d) {
  const st = effectiveState_(d) || (d && d.state) || null;
  return !!(st && st.storage === 'none');
}

function placementOf_(d) {
  return (d && (d.placement || d.yard)) || null;
}

function placementStateOf_(d) {
  const st = String((placementOf_(d) && placementOf_(d).state) || '');
  return PLACEMENT_STATES_[st] ? st : '';
}

/* What a hold is missing, in the words the pull-anyway warning, the log entry
   and the audit line all use — one wording, so the three cannot disagree about
   what was not collected. Keyed on haulAuth_'s `why`. */
function pullMissingText_(why) {
  return why === 'signature' ? 'no signed contract'
       : why === 'payment'   ? 'no deposit'
       : 'no signed contract and no deposit';
}

function adminSetPlacementState(token, qn, state, override) {
  /* Physical work, so the same permission — the crew who move the boat are the
     crew who record that they moved it. */
  const who = requireAuth_(token, 'keys');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const want = String(state || '');
  if (!PLACEMENT_STATES_.hasOwnProperty(want)) return { ok: 0, error: 'Unknown state.' };
  const had = placementStateOf_(d);
  if (had === want) return { ok: 0, error: 'Already ' + (PLACEMENT_STATES_[want].label.toLowerCase()) + '.' };
  let anyway = null;
  /* Where its season ends is a fact about the unit, not the tap: a unit we
     are not storing is picked up, one we are is stored. */
  if (want === 'pickedup' && !noStorageOf_(d))
    return { ok: 0, error: 'This unit has storage with us — mark it in storage, not picked up.' };
  if (want === 'stored' && noStorageOf_(d))
    return { ok: 0, error: 'This unit has no storage with us — mark it picked up, not in storage.' };

  /* THE LIABILITY GATE, and the only state it applies to. "Pulled" is a claim
     that we put hands on the unit and took it out of the water, so it is not
     recorded for a unit that was never cleared to be touched on a plain tap.

     PULL ANYWAY. Chris, Oct 2026: there are circumstances where a boat has to
     come out before the contract or the deposit is in, and the crew must be
     able to record it. So the gate is a CONFIRMATION, not a wall: a request
     without `override.confirm === true` is refused with `needsConfirm`, and the
     clients answer that with a warning naming what was not collected. A
     confirmed pull is recorded with what was missing, who confirmed it and
     their note — on the placement, in the Harbor Haul Out log and in the audit
     log — so the exception is never silent. It does not clear the unit: the
     hold stamp stays until the contract / deposit actually arrive.

     'dropped' is deliberately NOT gated: the customer drove it here
     themselves, we touched nothing, and refusing to record a boat that is
     visibly sitting in the lot would just mean it goes unrecorded. */
  if (want === 'pulled') {
    const auth = haulAuth_(paymentsTotal_(d) > 0.005, !!d.contractUrl);
    if (auth.state !== 'cleared') {
      const ov = override || {};
      if (ov.confirm !== true) {
        return { ok: 0, needsConfirm: 1, auth: auth,
          error: 'This unit is not cleared to pull — ' + auth.stamp +
            '. Confirm you are pulling it anyway, or sort that out first.' };
      }
      const why = String(ov.note === null || ov.note === undefined ? '' : ov.note).replace(/\s+/g, ' ').trim();
      if (why.length > PLACEMENT_NOTE_MAX_) {
        return { ok: 0, error: 'That note is ' + why.length + ' characters; keep it under ' +
                 PLACEMENT_NOTE_MAX_ + '.' };
      }
      anyway = { why: auth.why, missing: pullMissingText_(auth.why), note: why };
    }
  }

  const prev = placementOf_(d);
  const now = new Date().toISOString();
  d.placement = { state: want, at: now, by: who.name,
                  prev: had, prevAt: String((prev && prev.at) || '') };
  if (anyway) d.placement.anyway = anyway;
  /* Putting a pulled-anyway boat into its spot keeps the record of how it got
     there; Undo and "dropped off" start the story over. */
  else if ((want === 'stored' || want === 'pickedup') && prev && prev.anyway) d.placement.anyway = prev.anyway;
  delete d.yard;   // fully migrated onto d.placement the moment anything writes it
  /* The log entry is what makes the exception findable later by whoever is
     wondering why a boat with no contract is in the building. */
  let logged = null;
  if (anyway) {
    d.placementNotes = d.placementNotes || d.yardNotes || [];
    delete d.yardNotes;
    logged = { id: Utilities.getUuid(), ts: now, by: who.name,
      text: 'PULLED ANYWAY \u2014 ' + anyway.missing + ' on file. Confirmed by ' + who.name + '.' +
            (anyway.note ? ' Note: ' + anyway.note : '') };
    d.placementNotes.push(logged);
  }
  /* Payload only. Moving a boat is not a change to what it costs: no status,
     no re-price, no new PDF. */
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  auditLog_(who.name, 'Harbor Haul Out state on ' + d.quoteNo + ': ' +
    (PLACEMENT_STATES_[had].label) + ' → ' + PLACEMENT_STATES_[want].label +
    (anyway ? ' (PULLED ANYWAY \u2014 ' + anyway.missing +
      (anyway.note ? '; note: "' + (anyway.note.length > 80 ? anyway.note.slice(0, 80) + '\u2026' : anyway.note) + '"' : '') + ')' : ''));
  if (PLACEMENT_NOTIFY_STATES_[want]) placementNotify_(d, ctx.sh.getName(), want, who.name, anyway);
  return { ok: 1, msg: anyway ? 'Pulled anyway \u2014 recorded with ' + anyway.missing + '.'
                              : PLACEMENT_STATES_[want].label + ' — recorded.',
           placement: { state: want, at: d.placement.at, by: who.name, anyway: d.placement.anyway || null },
           note: logged };
}


/* THE PULLED / DROPPED-OFF NOTICE. Chris, Oct 2026: "a notification (email
   to service@questwatersports.com) every time a boat is marked as pulled or
   dropped off." So the office hears the moment a unit arrives, whoever tapped
   it and from whichever surface — Harbor Haul Out and the console both land in
   adminSetPlacementState, so this is the one place it is sent from.

   Internal only: NOTIFY_EMAIL, never a customer address, so the automatic-
   email pause (which is about customers) does not apply. It goes out AFTER the
   write and cannot fail it — a mail quota or a Gmail hiccup must never make
   the crew think the pull was not recorded. 'stored', 'pickedup' and Undo send nothing:
   the ask was the arrival, and a notice per shuffle would be ignored. */
const PLACEMENT_NOTIFY_STATES_ = { 'pulled': 1, 'dropped': 1 };

/* Formatted, with a way in. Chris, Nov 2026: the plain-text notice was hard to
   read and gave no way to the quote — and what he does next is open it, look
   at the photos the crew took and send "We have your unit". So the HTML body
   leads with an Open-quote button onto the console's ?q= deep link (signs in
   first if needed, then lands on the quote), plus the photo folder when one
   exists. The plain-text body is kept as the fallback for clients that will
   not render HTML, and carries the same link. */
function placementNotify_(d, tabName, state, by, anyway) {
  try {
    const label = PLACEMENT_STATES_[state].label;
    const name = (d.lastName || d.firstName)
      ? [d.lastName, d.firstName].filter(Boolean).join(', ') : (d.owner || '');
    const subject = label + ': ' + (d.quoteNo || '') + ' — ' + (name || 'unknown owner') +
      ' — ' + (d.unit || 'unit') + (anyway ? ' (PULLED ANYWAY)' : '');
    const when = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'EEE MMM d, h:mm a');
    const openUrl = QUOTE_PAGE_URL + 'admin/?q=' + encodeURIComponent(d.quoteNo || '');
    const photosUrl = /^https:\/\//.test(String(d.photosUrl || '')) ? String(d.photosUrl) : '';
    const alert = placementAlertOf_(d);
    const anywayText = anyway ? 'PULLED ANYWAY — ' + anyway.missing + ' on file.' +
      (anyway.note ? ' Note: ' + anyway.note : '') : '';

    const lines = [
      label + ' — recorded by ' + by + ', ' + when + '.',
      '',
      'Quote #:     ' + (d.quoteNo || ''),
      'Owner:       ' + (name || '—'),
      'Unit:        ' + (d.unit || '—') + (d.ymm ? '  (' + d.ymm + ')' : ''),
      'Storage tab: ' + (tabName || '—')
    ];
    if (anyway) lines.push('', anywayText);
    if (alert && alert.text) lines.push('', 'Alert on this unit: ' + alert.text);
    lines.push('', 'Open the quote (photos, "We have your unit"): ' + openUrl);
    if (photosUrl) lines.push('Photo folder: ' + photosUrl);
    const body = lines.join('\n');

    /* OUTLOOK-SAFE, ON PURPOSE. Outlook for Windows renders mail with Word,
       which ignores CSS backgrounds on <div>/<a> and inline-block: the first
       version of this card lost its dark header (white text on nothing) and
       its button entirely. So every colour is a bgcolor on a table cell,
       every box is a table, and the buttons are bulletproof — a coloured
       <td> with the link inside, not a styled <a>. */
    const F = 'font-family:Arial,Helvetica,sans-serif;';
    const row = function (k, v) {
      return '<tr><td style="' + F + 'padding:6px 14px 6px 0;color:#5C7185;font-size:13px;white-space:nowrap;vertical-align:top">' +
        k + '</td><td style="' + F + 'padding:6px 0;color:#1D2B38;font-size:15px;font-weight:bold">' + v + '</td></tr>';
    };
    const banner = function (bg, bd, fg, txt) {
      return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px">' +
        '<tr><td width="5" bgcolor="' + bd + '" style="background:' + bd + '">&nbsp;</td>' +
        '<td bgcolor="' + bg + '" style="background:' + bg + ';' + F + 'padding:10px 14px;font-size:14px;line-height:1.45;color:' + fg + '">' +
        txt + '</td></tr></table>';
    };
    const btn = function (url, text, bg) {
      return '<td bgcolor="' + bg + '" style="background:' + bg + ';padding:12px 22px">' +
        '<a href="' + url + '" style="' + F + 'color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px">' +
        '<span style="color:#ffffff">' + text + '</span></a></td>';
    };
    const html =
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F2F5F8" style="background:#F2F5F8">' +
      '<tr><td align="center" style="padding:18px 10px">' +
      '<table role="presentation" width="520" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" ' +
        'style="width:520px;max-width:100%;background:#ffffff;border:1px solid #D5DEE7">' +
        '<tr><td bgcolor="#1D2B38" style="background:#1D2B38;padding:14px 18px;' + F + '">' +
          '<div style="' + F + 'font-size:12px;letter-spacing:1px;color:#B9C6D3">QUEST HARBOR HAUL OUT</div>' +
          '<div style="' + F + 'font-size:22px;font-weight:bold;color:#ffffff;margin-top:2px">' + esc_(label) + ' — ' + esc_(d.quoteNo || '') + '</div>' +
          '<div style="' + F + 'font-size:13px;color:#D5DEE7;margin-top:4px">Recorded by ' + esc_(by) + ' · ' + esc_(when) + '</div>' +
        '</td></tr>' +
        '<tr><td style="padding:16px 18px 18px;' + F + '">' +
          (anyway ? banner('#FDECEA', '#B3261E', '#6B1A14', '<b>PULLED ANYWAY</b> — ' + esc_(anyway.missing) +
            ' on file.' + (anyway.note ? '<br>Note: ' + esc_(anyway.note) : '')) : '') +
          (alert && alert.text ? banner('#FDF3E0', '#C08A22', '#5A431A', '<b>Alert:</b> ' + esc_(alert.text)) : '') +
          '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px">' +
            row('Owner', esc_(name || '—')) +
            row('Unit', esc_(d.unit || '—') + (d.ymm ? ' <span style="font-weight:normal;color:#5C7185">(' + esc_(d.ymm) + ')</span>' : '')) +
            row('Storage', esc_(tabName || '—')) +
            row('Quote #', esc_(d.quoteNo || '')) +
          '</table>' +
          '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>' +
            btn(openUrl, 'Open quote', '#1F6FB2') +
            (photosUrl ? '<td width="10">&nbsp;</td>' + btn(esc_(photosUrl), 'Photo folder', '#2E7D5B') : '') +
          '</tr></table>' +
          '<p style="' + F + 'font-size:12px;color:#5C7185;line-height:1.5;margin:14px 0 0">Open quote signs you in with your PIN, then lands on this ' +
            'quote — condition photos are on that screen, and <b>We have your unit</b> is under Customer emails.</p>' +
        '</td></tr>' +
      '</table></td></tr></table>';

    const opts = { htmlBody: html, name: 'Quest Harbor Haul Out' };
    if (FROM_ALIAS) {
      opts.from = FROM_ALIAS;
      GmailApp.sendEmail(NOTIFY_EMAIL, subject, body, opts);
    } else {
      MailApp.sendEmail(NOTIFY_EMAIL, subject, body, opts);
    }
  } catch (e) { console.error('Placement notice failed for ' + (d && d.quoteNo) + ': ' + e); }
}


/* ============================ THE ALERT ================================
   One short, current, loud line per unit — "no keys, do not tow", "owner says
   don't touch the canvas", "bad bunk on the trailer".

   IT IS NOT THE HARBOR HAUL OUT LOG AND IT IS NOT THE STAFF NOTE, and keeping
   the three apart is the whole reason it exists:

     staffNote        the office's private reasoning about a quote. One box,
                      rewritten as understanding changes. Nobody at the harbor
                      reads it.
     placementNotes   append-only history. What was observed, when, by whom.
                      Never edited, so it accumulates — which is exactly what
                      you do NOT want somebody scanning a list for.
     placementAlert   the one thing somebody must know BEFORE they touch this
                      boat. Set, replaced, and cleared when it stops being
                      true.

   An alert that is a paragraph is not an alert, so it is capped short enough
   to read at a glance on a list row. An alert nobody clears becomes wallpaper,
   so clearing it is one tap from the same place it is set.
========================================================================= */
const PLACEMENT_ALERT_MAX_ = 160;

function placementAlertOf_(d) {
  return (d && (d.placementAlert || d.yardAlert)) || null;
}

function adminSetPlacementAlert(token, qn, text) {
  const who = requireAuth_(token, 'keys');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const t = String(text === null || text === undefined ? '' : text).replace(/\s+/g, ' ').trim();
  if (t.length > PLACEMENT_ALERT_MAX_) {
    return { ok: 0, error: 'An alert has to be readable at a glance — keep it under ' +
             PLACEMENT_ALERT_MAX_ + ' characters. Anything longer belongs in the Harbor Haul Out log.' };
  }
  const had = String((placementAlertOf_(d) && placementAlertOf_(d).text) || '');
  if (t === had) return { ok: 0, error: 'Nothing changed.' };
  if (t) d.placementAlert = { text: t, at: new Date().toISOString(), by: who.name };
  else delete d.placementAlert;
  delete d.yardAlert;   // migrate off the pre-rename field regardless of outcome
  /* Payload only — an alert says nothing about what the unit costs. */
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  /* The wording goes in the log on purpose: the alert itself is overwritten
     and cleared, so without this there would be no record that anybody was
     ever warned about the canvas. */
  auditLog_(who.name, t ? 'Harbor Haul Out alert set on ' + d.quoteNo + ': "' + t + '"'
                        : 'Harbor Haul Out alert cleared on ' + d.quoteNo + ' (was: "' + had + '")');
  return { ok: 1, msg: t ? 'Alert set.' : 'Alert cleared.',
           alert: t ? { text: t, at: d.placementAlert.at, by: who.name } : null };
}

/* NOT STORING THIS SEASON — "they're skipping a year; leave them be."
   ---------------------------------------------------------------------------
   Chris, Oct 2026: some customers are not storing with us this year but
   probably will next year. They must stop getting follow-ups, but the quote
   has to stay so they can be re-quoted. (A customer who sold the boat is
   deleted instead — adminDeleteQuote — which already takes them off every
   list: the archive tab fails the 'Quote #' probe.)

   d.notStoring = { season, note, by, at }. It holds ONLY for the season it was
   set in: next season the same quote is exactly who we want to re-quote, so
   the mark goes quiet on its own at the rollover rather than relying on
   somebody to remember to clear it. notStoringActive_ is the one question,
   and every place that would otherwise contact or count them asks it:

     dailyReminderCheck   the 9am automatic reminder
     leadFollowUpCheck    the automatic "finish your quote" nudge
     bulkTargets_         every send-to-all, firm quote included — reported
                          as held back with the reason, never dropped silently
     balanceReportCheck   the 1st/15th unpaid-balance (late fee) report
     storageViewBuild_    the storage view, Harbor Haul Out and the printed
                          sheets — listed apart, not as a unit to pull

   A staff-clicked single email still goes: that is a person deciding to
   contact them, and the console shows the mark right above the button.
   Payload only, like the staff note: no status, no price, no PDF. */
function notStoringActive_(d) {
  return !!(d && d.notStoring && String(d.notStoring.season || '') === String(SEASON.seasonLabel));
}
const NOT_STORING_NOTE_MAX_ = 200;

function adminSetNotStoring(token, qn, on, note) {
  const who = requireAuth_(token, 'keys');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const want = !!Number(on);
  const was = notStoringActive_(d);
  const txt = String(note === null || note === undefined ? '' : note).replace(/\s+/g, ' ').trim()
    .slice(0, NOT_STORING_NOTE_MAX_);
  if (!want && !was) return { ok: 0, error: 'Nothing changed — this quote is not marked.' };
  if (want && was && txt === String(d.notStoring.note || '')) return { ok: 0, error: 'Nothing changed.' };
  if (want) {
    d.notStoring = { season: SEASON.seasonLabel, note: txt, by: who.name, at: new Date().toISOString() };
  } else {
    delete d.notStoring;
  }
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  auditLog_(who.name, want
    ? 'Marked ' + d.quoteNo + ' NOT STORING for ' + SEASON.seasonLabel + (txt ? ' — "' + txt + '"' : '') +
      ' (no automatic reminders, send-to-all or balance report)'
    : 'Cleared the not-storing mark on ' + d.quoteNo + ' — back on the reminder and send-to-all lists');
  return { ok: 1, msg: want ? 'Marked not storing for ' + SEASON.seasonLabel + '.' : 'Mark cleared.',
           notStoring: notStoringOut_(d) };
}
/* MANY AT ONCE — the Receivables "Unpaid" list. Chris, Dec 2026: "have
   multi-select check boxes next to each line so I can mass mark boats as
   'not storing'". The same mark, the same audit line per quote, the same
   `keys` bar as the single card; one call so a phone in the harbor makes one
   trip, not thirty. A write (not on CONSOLE_GET_FNS_), so it carries a rid and
   a dropped reply is asked about, never re-sent blind.

   It never overwrites: a quote already marked this season keeps its own
   reason and is reported as `already`. It does not refuse a unit that is in
   storage or has a contract — the console warns about those by name before
   sending, and the decision is staff's — but each result says so, so the
   reply can repeat it. Capped so one call stays well inside Apps Script's
   time limit; the console sends in chunks under the cap. */
const NOT_STORING_BULK_MAX_ = 40;
function adminSetNotStoringBulk(token, qns, note) {
  const who = requireAuth_(token, 'keys');
  const list = [];
  (Array.isArray(qns) ? qns : []).forEach(function (q) {
    const k = String(q || '').trim().toUpperCase();
    if (k && list.indexOf(k) < 0) list.push(k);
  });
  if (!list.length) return { ok: 0, error: 'Tick at least one quote first.' };
  if (list.length > NOT_STORING_BULK_MAX_) {
    return { ok: 0, error: 'At most ' + NOT_STORING_BULK_MAX_ + ' quotes at a time.' };
  }
  const txt = String(note === null || note === undefined ? '' : note).replace(/\s+/g, ' ').trim()
    .slice(0, NOT_STORING_NOTE_MAX_);
  const at = new Date().toISOString();
  const results = [];
  let marked = 0;
  list.forEach(function (qn) {
    try {
      const ctx = findQuoteCtx_(qn);
      if (!ctx) { results.push({ qn: qn, ok: 0, error: 'Quote not found.' }); return; }
      const d = ctx.d;
      if (notStoringActive_(d)) { results.push({ qn: d.quoteNo, ok: 1, already: 1 }); return; }
      d.notStoring = { season: SEASON.seasonLabel, note: txt, by: who.name, at: at };
      ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
      const place = placementStateOf_(d);
      auditLog_(who.name, 'Marked ' + d.quoteNo + ' NOT STORING for ' + SEASON.seasonLabel +
        (txt ? ' — "' + txt + '"' : '') + ' (from Receivables, ' + list.length + ' at once;' +
        ' no automatic reminders, send-to-all or balance report)' +
        (place === 'stored' || place === 'pulled' || place === 'dropped'
          ? ' — unit was ' + PLACEMENT_STATES_[place].label.toLowerCase() : '') +
        (d.contractUrl ? ' — contract on file' : ''));
      marked++;
      results.push({ qn: d.quoteNo, ok: 1 });
    } catch (e) {
      results.push({ qn: qn, ok: 0, error: String(e.message || e) });
    }
  });
  const failed = results.filter(function (x) { return !x.ok; }).length;
  const already = results.filter(function (x) { return x.already; }).length;
  return { ok: 1, marked: marked, already: already, failed: failed, results: results,
    msg: 'Marked ' + marked + ' not storing for ' + SEASON.seasonLabel + '.' +
      (already ? ' ' + already + ' already were.' : '') + (failed ? ' ' + failed + ' could not be saved.' : '') };
}
/* What the console is shown. `active` false with a season set is last year's
   mark — shown so nobody wonders, but inert. */
function notStoringOut_(d) {
  const n = d && d.notStoring;
  if (!n) return null;
  return { active: notStoringActive_(d), season: String(n.season || ''), note: String(n.note || ''),
           by: String(n.by || ''), at: String(n.at || '') };
}

function adminSetStaffNote(token, qn, note) {
  const who = requireAuth_(token, 'keys');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const txt = String(note === null || note === undefined ? '' : note).slice(0, 4000);
  const had = String(d.staffNote || '');
  if (txt === had) return { ok: 0, error: 'Nothing changed.' };
  if (txt) {
    d.staffNote = txt;
    d.staffNoteBy = who.name;
    d.staffNoteAt = new Date().toLocaleString();
  } else {
    delete d.staffNote; delete d.staffNoteBy; delete d.staffNoteAt;
  }
  /* Write the payload without touching status, totals or the PDF — a note is
     not a change to the quote. */
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  auditLog_(who.name, 'Staff note ' + (txt ? (had ? 'updated' : 'added') : 'cleared') + ' on ' + d.quoteNo);
  return { ok: 1, msg: txt ? 'Note saved.' : 'Note cleared.',
           staffNote: txt, by: d.staffNoteBy || '', at: d.staffNoteAt || '' };
}

/* THE HERITAGE HARBOR CUSTOMER LIST — "is this one a slipholder?"
   ---------------------------------------------------------------------------
   Chris, Oct 2026: the marina's contacts export lists every Heritage Harbor
   customer, "not all are slip-holders — some may just have fuel or food
   accounts." Every quote whose customer is on that list is FLAGGED on the
   console until somebody answers yes or no; a slip number already on the
   quote answers it without anybody opening the quote.

   What decides each piece:

   - THE LIST LIVES IN THE SPREADSHEET, never the repo. It is real customers'
     names, emails and phones, and the repo is public (CLAUDE.md §4b). An
     admin uploads the export on the console (adminHhListUpload); only the
     four columns matching needs are kept, on the HH_LIST_TAB tab — the
     addresses and the marina's own notes are dropped on the way in. A new
     upload replaces the old list entirely.
   - MATCHED, NOT STORED. Which quotes are on the list is worked out on every
     read (hhFlagOf_) against a cached index of that tab, so a quote saved
     tomorrow is flagged tomorrow, and a re-upload re-flags everything at once.
     Only staff's ANSWER is stored, on the payload as d.hhList.
   - EMAIL, PHONE OR NAME. Any one is a match: a customer who used a different
     email with the marina still has the same phone. A name-only match is
     the weakest, and the card says which ones matched so staff can tell.
     A false match costs one tap of "No"; a missed one means nobody is ever
     asked, which is why this leans towards flagging.
   - A SLIP NUMBER SETTLES IT. Read through the effective state, so a slip
     recorded under Keys & slip counts the moment it is saved.
   - NOT MONEY. Answering yes does not add the slipholder discount — that
     stays its own decision on the services card (hhoAddForgotten_). The
     answer is the same trusted-staff bar as the staff note: 'keys'. */
const HH_LIST_TAB = 'Heritage Harbor List';
const HH_LIST_HEAD_ = ['Customer ID', 'Email', 'Name', 'Phone'];
const HH_INDEX_TTL_ = 3600;              // seconds; every upload drops it
const HH_NAME_SKIP_ = { jr: 1, sr: 1, ii: 1, iii: 1, iv: 1, mr: 1, mrs: 1, ms: 1, dr: 1 };

function hhHas_(o, k) { return !!k && Object.prototype.hasOwnProperty.call(o, k); }
function hhNormEmail_(v) {
  const s = String(v || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
}
/* The last ten digits, so "+1 (815) 555-0123" and "8155550123" agree. Shorter
   than ten is not a number we can be sure of, so it never matches. */
function hhNormPhone_(v) {
  const d = String(v === null || v === undefined ? '' : v).replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
}
function hhWords_(s) {
  return String(s || '').toLowerCase().replace(/['’.]/g, '').replace(/[^a-z]+/g, ' ').trim()
    .split(' ').filter(function (w) { return w && !HH_NAME_SKIP_[w]; });
}
/* "first last" keys for one name as the marina writes it. A couple is one
   contact — "John & Jane Smith" — and either of them may be the one who
   quoted, so each gets a key, sharing the surname when only one is written.
   One word alone (a business, a first name) gives no key: too loose. */
function hhListNameKeys_(name) {
  const parts = String(name || '').split(/\s*&\s*|\s+and\s+|\s*\/\s*/i).map(hhWords_)
    .filter(function (p) { return p.length; });
  if (!parts.length) return [];
  const lastPart = parts[parts.length - 1];
  if (lastPart.length < 2) return [];
  const surname = lastPart[lastPart.length - 1];
  const keys = [];
  parts.forEach(function (p) {
    const k = p[0] + ' ' + (p.length >= 2 ? p[p.length - 1] : surname);
    if (keys.indexOf(k) < 0) keys.push(k);
  });
  return keys;
}
/* The same keys for a quote's first and last name boxes. */
function hhQuoteNameKeys_(first, last) {
  const sur = hhWords_(last);
  if (!sur.length) return [];
  const s = sur[sur.length - 1];
  const keys = [];
  String(first || '').split(/\s*&\s*|\s+and\s+|\s*\/\s*/i).forEach(function (f) {
    const w = hhWords_(f);
    if (!w.length) return;
    const k = w[0] + ' ' + s;
    if (keys.indexOf(k) < 0) keys.push(k);
  });
  return keys;
}
/* rows: [[customer id, email, name, phone], ...] — the tab's own shape.
   `extra(r)`, when given, is kept per entry (idx.x) and handed back with the
   match — the slip list uses it for the slip number and boat. */
function hhBuildIndex_(rows, extra) {
  const idx = { e: {}, p: {}, n: {}, names: [], count: 0 };
  /* With `extra` (the slip list) every entry under a key is kept, not just
     the first: one owner can hold a boat slip and a PWC pod. */
  if (extra) { idx.x = []; idx.em = {}; idx.pm = {}; idx.nm = {}; }
  const multi = function (m, k, i) { if (!hhHas_(m, k)) m[k] = []; if (m[k].indexOf(i) < 0) m[k].push(i); };
  (rows || []).forEach(function (r) {
    const e = hhNormEmail_(r[1]), p = hhNormPhone_(r[3]), ks = hhListNameKeys_(r[2]);
    if (!e && !p && !ks.length) return;
    const i = idx.names.length;
    idx.names.push(String(r[2] || '').trim() || String(r[0] || '').trim());
    if (extra) idx.x.push(extra(r));
    if (e && !hhHas_(idx.e, e)) idx.e[e] = i;
    if (p && !hhHas_(idx.p, p)) idx.p[p] = i;
    ks.forEach(function (k) { if (!hhHas_(idx.n, k)) idx.n[k] = i; });
    if (extra) {
      if (e) multi(idx.em, e, i);
      if (p) multi(idx.pm, p, i);
      ks.forEach(function (k) { multi(idx.nm, k, i); });
    }
  });
  idx.count = idx.names.length;
  return idx;
}
/* {on: ['email','phone','name'], name: <the list's name>, x: <extra>} or null. */
function hhMatch_(idx, email, phone, first, last) {
  if (!idx || !idx.count) return null;
  const on = [];
  let at = -1;
  const e = hhNormEmail_(email);
  if (e && hhHas_(idx.e, e)) { on.push('email'); at = idx.e[e]; }
  const p = hhNormPhone_(phone);
  if (p && hhHas_(idx.p, p)) { on.push('phone'); if (at < 0) at = idx.p[p]; }
  hhQuoteNameKeys_(first, last).some(function (k) {
    if (!hhHas_(idx.n, k)) return false;
    on.push('name'); if (at < 0) at = idx.n[k];
    return true;
  });
  return on.length ? { on: on, name: String(idx.names[at] || ''), x: idx.x ? idx.x[at] : null } : null;
}
function hhIndex_() {
  const c = cacheGetBig_('hhIndex');
  if (c) { try { return JSON.parse(c); } catch (e) {} }
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HH_LIST_TAB);
  const last = sh ? sh.getLastRow() : 0;
  const idx = hhBuildIndex_(last > 1 ? sh.getRange(2, 1, last - 1, HH_LIST_HEAD_.length).getValues() : []);
  cachePutBig_('hhIndex', JSON.stringify(idx), HH_INDEX_TTL_);
  return idx;
}

/* THE SLIP LIST — who actually has a slip.
   ---------------------------------------------------------------------------
   Chris, Oct 2026, with the Dockwa assignments: "Here is the list of actual
   slipholders. Parking passes and ramp pass holders do not count." So the
   contacts export says who is a Heritage Harbor customer; this says which
   of them hold a slip, and which one.

   - A QUOTE ON THE SLIP LIST is settled as a slipholder ('dockwa') and the
     card shows the slip and boat, with one tap to put that slip into Keys &
     slip. It is NOT written onto the quote by itself: the slip feeds the
     haul-out sheets and the HHO discount line, and a name match is not proof
     enough to change those unattended.
   - ON THE CONTACTS LIST BUT NOT THE SLIP LIST, once a slip list is loaded,
     is settled as not a slipholder ('notslip') — they have a fuel, food,
     parking or ramp account. Staff can still answer Yes, which wins.
   - PARKING, RAMP PASSES AND IN & OUT never count. They are dropped on the
     way in by the space label (hhIsSlipSpace_), whatever file they arrive in,
     so a full Dockwa export can be loaded as it is.
   - Matched exactly like the contacts: email, phone or first + last name.
     Dockwa's assignment view carries names only; an export with emails and
     phones matches better and is read the same way. */
const HH_SLIP_TAB = 'Heritage Harbor Slips';
const HH_SLIP_HEAD_ = ['Slip', 'Boat', 'Name', 'Email', 'Phone'];
function hhIsSlipSpace_(space) {
  const s = String(space || '').trim();
  if (!s) return false;
  return !/parking|ramp|^(LL|UL)\s*-|^I\s*&\s*O\b|in\s*&\s*out/i.test(s);
}
/* Dockwa writes "B-22 Lift *" and "PWC: C-1"; the slip is the space code. */
function hhSlipLabel_(space) {
  return String(space || '').replace(/\s*\*+\s*/g, ' ').replace(/\s+/g, ' ').trim();
}
function hhSlipIndex_() {
  const c = cacheGetBig_('hhSlipIndex');
  if (c) { try { return JSON.parse(c); } catch (e) {} }
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(HH_SLIP_TAB);
  const last = sh ? sh.getLastRow() : 0;
  const rows = last > 1 ? sh.getRange(2, 1, last - 1, HH_SLIP_HEAD_.length).getValues() : [];
  /* Into the contacts shape [id, email, name, phone], slip and boat as extra. */
  const idx = hhBuildIndex_(rows.map(function (r) { return [r[0], r[3], r[2], r[4], r[1]]; }),
    function (r) { return { slip: String(r[0] || ''), boat: String(r[4] || '') }; });
  cachePutBig_('hhSlipIndex', JSON.stringify(idx), HH_INDEX_TTL_);
  return idx;
}
/* WHICH SLIP. Every slip-list entry this customer matches, narrowed to the
   one that fits this quote's unit:
   - an email or phone match beats a name-only one, when there are both;
   - a jet ski takes a PWC pod and a boat never does — one owner often has
     both, and the jet ski quote must not be handed the boat's slip;
   - more than one slip left (two boats, two slips) is AMBIGUOUS: the options
     are offered, and nothing is filled automatically.
   Returns null when the customer is not on the slip list at all; otherwise
   {slip ('' when none fits or ambiguous), boat, name, on, options, ambiguous}. */
function hhSlipChoice_(sIdx, who, unitKind) {
  if (!sIdx || !sIdx.count || !sIdx.em) return null;
  const hits = {};
  const add = function (arr, how) {
    (arr || []).forEach(function (i) { hits[i] = hits[i] || []; if (hits[i].indexOf(how) < 0) hits[i].push(how); });
  };
  const e = hhNormEmail_(who[0]), p = hhNormPhone_(who[1]);
  if (e && hhHas_(sIdx.em, e)) add(sIdx.em[e], 'email');
  if (p && hhHas_(sIdx.pm, p)) add(sIdx.pm[p], 'phone');
  hhQuoteNameKeys_(who[2], who[3]).forEach(function (k) { if (hhHas_(sIdx.nm, k)) add(sIdx.nm[k], 'name'); });
  const all = Object.keys(hits).map(function (i) { return { i: Number(i), on: hits[i] }; });
  if (!all.length) return null;
  let pool = all.filter(function (h) { return h.on.some(function (o) { return o !== 'name'; }); });
  if (!pool.length) pool = all;
  const pwc = function (h) { return /^PWC/i.test(String((sIdx.x[h.i] || {}).slip || '')); };
  const jet = String(unitKind || '') === 'jetski';
  const fit = pool.filter(function (h) { return jet ? pwc(h) : !pwc(h); });
  const slips = [];
  fit.forEach(function (h) { const sl = String((sIdx.x[h.i] || {}).slip || ''); if (sl && slips.indexOf(sl) < 0) slips.push(sl); });
  const first = fit[0] || pool[0];
  const one = slips.length === 1;
  return { slip: one ? slips[0] : '', boat: one ? String((sIdx.x[fit[0].i] || {}).boat || '') : '',
           name: String(sIdx.names[first.i] || ''), on: first.on, options: slips, ambiguous: slips.length > 1,
           all: pool.map(function (h) { return String((sIdx.x[h.i] || {}).slip || ''); }) };
}
function hhUnitKind_(d, st) {
  const u = String((st && st.unit) || d.unit || '').toLowerCase();
  return u.indexOf('jet') > -1 || u === 'pwc' ? 'jetski' : u.indexOf('golf') > -1 || u.indexOf('bike') > -1 ? 'land' : 'boat';
}

/* Both lists, for hhFlagOf_. Either may be empty. */
function hhIndexes_() {
  let s = null;
  try { s = hhSlipIndex_(); } catch (e) { s = null; }
  return { c: hhIndex_(), s: s };
}

/* The flag for one quote, or null when the customer is on neither list.
     state 'open'    — on the contacts list, no slip list loaded, nobody has
                       answered: the console flags it
           'slip'    — a slip number is on the quote, which settles it
           'yes'/'no'— staff answered (d.hhList); wins over either list
           'dockwa'  — on the slip list: a slipholder (dockwa: slip, boat)
           'notslip' — on the contacts list, a slip list is loaded, and they
                       are not on it: not a slipholder
   `ix` is hhIndexes_() (a bare contacts index is accepted too); `r` the
   quote's sheet row (contact fallback); `slip` the effective slip when the
   caller already has it. */
function hhFlagOf_(d, ix, r, slip) {
  if (!d || !ix) return null;
  if (ix.e) ix = { c: ix, s: null };
  const cIdx = ix.c && ix.c.count ? ix.c : null;
  const sIdx = ix.s && ix.s.count ? ix.s : null;
  if (!cIdx && !sIdx) return null;
  const cell = function (col) { return r ? r[col - 1] : ''; };
  /* Through the house formatter like every other phone read here; matching
     only looks at the digits, which fmtPhone never changes. */
  const who = [d.email || cell(COL.EMAIL), fmtPhone(String(d.phone || cell(COL.PHONE) || '')),
               d.firstName || cell(COL.FIRST), d.lastName || cell(COL.LAST)];
  const m = cIdx ? hhMatch_(cIdx, who[0], who[1], who[2], who[3]) : null;
  const sm = sIdx ? hhMatch_(sIdx, who[0], who[1], who[2], who[3]) : null;
  if (!m && !sm) return null;
  if (slip === undefined) {
    const st = effectiveState_(d) || d.state || {};
    slip = String((st.slipNo !== undefined ? st.slipNo : d.slipNo) || '');
  }
  slip = String(slip || '').trim();
  const dec = d.hhList || null;
  const ans = dec && (dec.answer === 'yes' || dec.answer === 'no') ? dec.answer : '';
  const state = slip ? 'slip' : ans ? ans : sm ? 'dockwa' : sIdx ? 'notslip' : 'open';
  let ch = null;
  if (sm) { try { ch = hhSlipChoice_(sIdx, who, hhUnitKind_(d, effectiveState_(d) || d.state)); } catch (e) { ch = null; } }
  return { state: state, on: m ? m.on : [], listName: m ? m.name : '', slip: slip,
           dockwa: sm ? { slip: ch ? ch.slip : String((sm.x && sm.x.slip) || ''),
                          boat: ch ? ch.boat : String((sm.x && sm.x.boat) || ''),
                          name: sm.name, on: sm.on, options: ch ? ch.options : [],
                          ambiguous: !!(ch && ch.ambiguous) } : null,
           slipList: !!sIdx,
           filled: d.slipFill ? { slip: String(d.slipFill.slip || ''), by: String(d.slipFill.by || ''),
                                  at: String(d.slipFill.at || '') } : null,
           answer: ans, by: String((dec && dec.by) || ''), at: String((dec && dec.at) || ''),
           land: isLandUnit_(d) };
}

/* Yes, no, or 'clear' to take the answer back and flag it again. */
function adminHhConfirm(token, qn, answer) {
  const who = requireAuth_(token, 'keys');
  const a = String(answer || '');
  if (['yes', 'no', 'clear'].indexOf(a) < 0) return { ok: 0, error: 'Unknown answer.' };
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const had = (d.hhList && d.hhList.answer) || '';
  if ((a === 'clear' && !had) || a === had) return { ok: 0, error: 'Nothing changed.' };
  if (a === 'clear') delete d.hhList;
  else d.hhList = { answer: a, by: who.name, at: new Date().toISOString() };
  /* Payload only — like the staff note, an answer is not a change to the quote. */
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  auditLog_(who.name, 'Heritage Harbor list on ' + d.quoteNo + ': ' +
    (a === 'yes' ? 'confirmed slipholder' : a === 'no' ? 'confirmed NOT a slipholder' : 'answer cleared, flagged again'));
  let flag = null;
  try { flag = hhFlagOf_(d, hhIndexes_(), ctx.row || null); } catch (e) { flag = null; }
  return { ok: 1, msg: a === 'yes' ? 'Marked as a slipholder.' : a === 'no' ? 'Marked as not a slipholder.' : 'Answer cleared.',
           hhList: flag };
}

function hhListMeta_(key) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(key || 'HH_LIST_META') || 'null'); }
  catch (e) { return null; }
}
function adminHhListInfo(token) {
  requireAuth_(token, 'view');
  return { ok: 1, meta: hhListMeta_('HH_LIST_META'), slipMeta: hhListMeta_('HH_SLIP_META') };
}

/* Find the heading row and the four columns in whatever the export gives us.
   Built for the marina's "Contacts Export" (title rows, then Customer ID,
   Email, Customer Name, Phone, address..., Customer Notes), tolerant of a
   CSV of the same, or one with First/Last name columns instead. */
function hhParseExport_(grid) {
  const norm = function (v) { return String(v === null || v === undefined ? '' : v).trim().toLowerCase(); };
  let hr = -1, col = null;
  for (let i = 0; i < Math.min((grid || []).length, 20) && hr < 0; i++) {
    const h = (grid[i] || []).map(norm);
    const find = function (re) { for (let c = 0; c < h.length; c++) if (re.test(h[c])) return c; return -1; };
    const c = { id: find(/^(customer\s*)?id$|customer\s*(id|#|no)/), email: find(/^e-?mail/),
                name: find(/^(customer\s*|full\s*|contact\s*)?name$/), first: find(/^first\s*name$/),
                last: find(/^last\s*name$/), phone: find(/phone|mobile|cell/) };
    if (c.email >= 0 && (c.name >= 0 || (c.first >= 0 && c.last >= 0))) { hr = i; col = c; }
  }
  if (hr < 0) return { error: 'Could not find the column headings in that file — it needs at least an Email column and a Name (or First name and Last name) column.' };
  const get = function (r, c) { return c >= 0 ? String(r[c] === null || r[c] === undefined ? '' : r[c]).trim() : ''; };
  const rows = [];
  grid.slice(hr + 1).forEach(function (r) {
    const name = col.name >= 0 ? get(r, col.name) : [get(r, col.first), get(r, col.last)].filter(Boolean).join(' ');
    const row = [get(r, col.id), get(r, col.email), name, get(r, col.phone)];
    if (row[1] || row[2] || row[3]) rows.push(row);
  });
  if (!rows.length) return { error: 'Found the headings, but no customers under them.' };
  return { rows: rows };
}

/* The slip list: a Slip (or Space) column, and a name, email or phone.
   Rows on parking, ramp-pass or In & Out spaces — or with no space — are
   dropped and counted, never kept. Returns rows in HH_SLIP_HEAD_ order. */
function hhParseSlips_(grid) {
  const norm = function (v) { return String(v === null || v === undefined ? '' : v).trim().toLowerCase(); };
  let hr = -1, col = null;
  for (let i = 0; i < Math.min((grid || []).length, 20) && hr < 0; i++) {
    const h = (grid[i] || []).map(norm);
    const find = function (re) { for (let c = 0; c < h.length; c++) if (re.test(h[c])) return c; return -1; };
    const c = { slip: find(/^(slip|space|spaces|slip\s*(#|no\.?|number)|space\s*name|assignment)$/),
                boat: find(/^(boat|vessel|boat\s*name|vessel\s*name)$/), email: find(/^e-?mail/),
                name: find(/^(customer\s*|full\s*|contact\s*|owner\s*|captain\s*)?name$|^owner$|^captain$/),
                first: find(/^first\s*name$/), last: find(/^last\s*name$/), phone: find(/phone|mobile|cell/) };
    if (c.slip >= 0 && (c.name >= 0 || c.email >= 0 || c.phone >= 0 || (c.first >= 0 && c.last >= 0))) { hr = i; col = c; }
  }
  if (hr < 0) return { error: 'Could not find the column headings — a slip list needs a Slip (or Space) column and a Name, Email or Phone column.' };
  const get = function (r, c) { return c >= 0 ? String(r[c] === null || r[c] === undefined ? '' : r[c]).trim() : ''; };
  const rows = [];
  let skipped = 0;
  grid.slice(hr + 1).forEach(function (r) {
    const name = col.name >= 0 ? get(r, col.name) : [get(r, col.first), get(r, col.last)].filter(Boolean).join(' ');
    const row = [hhSlipLabel_(get(r, col.slip)), get(r, col.boat), name, get(r, col.email), get(r, col.phone)];
    if (!row[2] && !row[3] && !row[4]) return;
    if (!hhIsSlipSpace_(row[0])) { skipped++; return; }
    rows.push(row);
  });
  if (!rows.length) return { error: 'Found the headings, but no slipholders under them' +
    (skipped ? ' (' + skipped + ' parking, ramp-pass or In & Out rows were left out).' : '.') };
  return { rows: rows, skipped: skipped };
}

/* Admins only: replaces one list. kind 'contacts' (the default — the marina
   contacts export) or 'slips' (the slip list). The upload goes through
   Drive's converter (uploadAsSheet_, the same road the backup restore
   takes), is read, and the temporary copy is trashed whatever happens. */
function adminHhListUpload(token, fileName, base64Data, kind) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  if (!base64Data) return { ok: 0, error: 'No file received.' };
  const slips = kind === 'slips';
  const name = String(fileName || (slips ? 'slips.csv' : 'contacts.xlsx'));
  if (/\.pdf$/i.test(name)) return { ok: 0, error: 'That is a PDF. Upload the list as .xlsx or .csv.' };
  const csv = /\.csv$/i.test(name);
  let fileId;
  try {
    const blob = Utilities.newBlob(Utilities.base64Decode(base64Data),
      csv ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name);
    fileId = uploadAsSheet_(blob, 'Heritage Harbor list upload ' + new Date().toISOString());
  } catch (err) {
    return { ok: 0, error: 'Drive could not read that file. Upload it as .xlsx or .csv. (' +
             String(err.message || err).slice(0, 120) + ')' };
  }
  let grid;
  try { grid = SpreadsheetApp.openById(fileId).getSheets()[0].getDataRange().getValues(); }
  catch (err) { grid = null; }
  try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) {}
  if (!grid) return { ok: 0, error: 'Could not read that file.' };
  const parsed = slips ? hhParseSlips_(grid) : hhParseExport_(grid);
  if (parsed.error) return { ok: 0, error: parsed.error };
  const rows = parsed.rows;
  const tab = slips ? HH_SLIP_TAB : HH_LIST_TAB;
  const head = slips ? HH_SLIP_HEAD_ : HH_LIST_HEAD_;

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(tab);
  if (!sh) sh = ss.insertSheet(tab);
  sh.clearContents();
  /* Text, so a phone number or a numeric customer id is not turned into a
     number Sheets then prints as 1.81555E+10. */
  sh.getRange(1, 1, rows.length + 1, head.length).setNumberFormat('@');
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  sh.getRange(2, 1, rows.length, head.length).setValues(rows);
  sh.setFrozenRows(1);
  const meta = { count: rows.length, at: new Date().toISOString(), by: who.name, file: name,
                 skipped: parsed.skipped || 0 };
  PropertiesService.getScriptProperties().setProperty(slips ? 'HH_SLIP_META' : 'HH_LIST_META', JSON.stringify(meta));
  cacheDropBig_(slips ? 'hhSlipIndex' : 'hhIndex');

  /* What it did to the quotes, from the same view the console will show. */
  const n = { open: 0, matched: 0, dockwa: 0, notslip: 0 };
  try {
    const v = storageViewBuild_({ fresh: true });
    (v.groups || []).forEach(function (g) {
      (g.rows || []).forEach(function (x) {
        if (x.hh) n.matched++;
        if (n[x.hh] !== undefined && x.hh !== 'matched') n[x.hh]++;
      });
    });
  } catch (e) {}
  const what = slips
    ? rows.length + ' slipholders loaded' + (meta.skipped ? ' (' + meta.skipped + ' parking, ramp-pass or In & Out rows left out)' : '') +
      '. On the storage list: ' + n.dockwa + ' matched to a slip, ' + n.notslip +
      ' Heritage Harbor customers not on it (settled as not a slipholder), ' + n.open + ' still to answer.'
    : rows.length + ' contacts loaded. ' + n.matched + ' quote' + (n.matched === 1 ? '' : 's') +
      ' on the storage list match; ' + n.open + ' still need a yes or no.';
  auditLog_(who.name, 'Heritage Harbor ' + (slips ? 'slip list' : 'customer list') + ' loaded from ' + name + ': ' + what);
  return { ok: 1, kind: slips ? 'slips' : 'contacts', meta: meta, counts: n, msg: what };
}

/* FILLING BLANK SLIP NUMBERS FROM THE SLIP LIST
   ---------------------------------------------------------------------------
   Chris, Oct 2026: "instead of the manual flag ... fill in matching names
   with blank slip numbers with the corresponding slip number from this list."

   Preview, then apply, like the season re-price:
   - ONLY BLANK SLIPS. A quote that has a slip — the customer's or staff's —
     is never touched, even when the list disagrees (the card shows that).
   - ONLY WATER UNITS. Golf carts and e-bikes have no slip.
   - ONE SLIP THAT FITS (hhSlipChoice_). Two candidate slips is ambiguous and
     listed for a person; a jet ski with no PWC pod, or a boat whose only
     entry is a pod, is left alone.
   - STAFF SAID "NOT A SLIPHOLDER" wins over the list: listed, not filled.
   - WRITTEN LIKE A STAFF CORRECTION, NOT A RE-SAVE. The slip goes in the
     journal (manual.measured.slipNo, exactly where Keys & slip puts it, so it
     survives the customer's next save) and the top-level copy, payload only.
     Deliberately NOT saveQuoteRow_: that re-prices, rebuilds the PDF and
     marks every quote "Adjusted — not yet sent", which a slip number is not.
     The slipholder discount line, where one exists, picks the slip up at the
     quote's next re-total.
   - A SNAPSHOT of the spreadsheet goes to Drive before the first write, and
     each fill is one Activity Log line. Clearing the box under Keys & slip
     undoes one.
   - The payload is re-read immediately before each write, so a customer save
     landing mid-run is not overwritten with an older copy. */
function hhSlipFillScan_() {
  const sIdx = hhSlipIndex_();
  if (!sIdx || !sIdx.count) return { error: 'Load the slip list first.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  const grids = quoteTabGrids_(ss, sheets, [[1, COL.DIMS], [COL.PAYLOAD, COL.PAYLOAD]]);
  const fill = [], ambiguous = [], skipped = [];
  sheets.forEach(function (sh, si) {
    let head = [], pays = [];
    if (grids) {
      if (!grids[si]) return;
      head = grids[si][0].slice(1); pays = grids[si][1].slice(1);
    } else {
      if (sh.getRange(1, COL.QN).getValue() !== 'Quote #') return;
      const last = sh.getLastRow();
      if (last < 2) return;
      head = sh.getRange(2, 1, last - 1, COL.DIMS).getValues();
      pays = sh.getRange(2, COL.PAYLOAD, last - 1, 1).getValues();
    }
    head.forEach(function (r, i) {
      const qn = String(r[COL.QN - 1] || '').trim();
      if (!qn) return;
      let d;
      try { d = JSON.parse(pays[i][0] || 'null'); } catch (e) { d = null; }
      if (!d) return;
      if (isLandUnit_(d)) return;
      const st = effectiveState_(d) || d.state || {};
      if (String((st.slipNo !== undefined ? st.slipNo : d.slipNo) || '').trim()) return;
      const who = [d.email || r[COL.EMAIL - 1], fmtPhone(String(d.phone || r[COL.PHONE - 1] || '')),
                   d.firstName || r[COL.FIRST - 1], d.lastName || r[COL.LAST - 1]];
      const kind = hhUnitKind_(d, st);
      const ch = hhSlipChoice_(sIdx, who, kind);
      if (!ch) return;
      const x = { qn: qn, tab: sh.getName(), row: i + 2,
                  name: [r[COL.FIRST - 1], r[COL.LAST - 1]].filter(Boolean).join(' '),
                  unit: String(r[COL.UNIT - 1] || ''), slip: ch.slip, boat: ch.boat,
                  listName: ch.name, on: ch.on, options: ch.options };
      if (d.hhList && d.hhList.answer === 'no') { x.why = 'staff answered not a slipholder'; skipped.push(x); return; }
      if (ch.ambiguous) { ambiguous.push(x); return; }
      if (!ch.slip) {
        x.why = kind === 'jetski' ? 'on the slip list, but no PWC pod for a jet ski' : 'on the slip list with a PWC pod only, no boat slip';
        skipped.push(x); return;
      }
      fill.push(x);
    });
  });
  const byName = function (a, b) { return String(a.name).localeCompare(String(b.name)); };
  fill.sort(byName); ambiguous.sort(byName); skipped.sort(byName);
  return { fill: fill, ambiguous: ambiguous, skipped: skipped };
}

function adminHhSlipFillPreview(token) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  const r = hhSlipFillScan_();
  if (r.error) return { ok: 0, error: r.error };
  return { ok: 1, fill: r.fill, ambiguous: r.ambiguous, skipped: r.skipped };
}

/* `only`: the quote numbers the preview showed. Anything that changed since
   (a slip got filled by hand, the list was replaced) is re-checked here and
   left alone. */
function adminHhSlipFillApply(token, only) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  if (!Array.isArray(only) || !only.length) return { ok: 0, error: 'Nothing to fill.' };
  const want = {};
  only.forEach(function (q) { want[String(q).trim().toUpperCase()] = 1; });
  const scan = hhSlipFillScan_();
  if (scan.error) return { ok: 0, error: scan.error };
  const todo = scan.fill.filter(function (x) { return want[String(x.qn).toUpperCase()]; });
  if (!todo.length) return { ok: 0, error: 'None of those still have a blank slip and one matching slip — refresh the preview.' };
  let snapshotUrl = '';
  try { snapshotUrl = snapshotBeforeRestore_().getUrl(); }
  catch (e) { return { ok: 0, error: 'Could not save a backup first, so nothing was changed: ' + (e.message || e) }; }
  auditLog_(who.name, 'SLIP FILL from the slip list started (' + todo.length + ' quote(s)) — snapshot saved: ' + snapshotUrl);
  const meta = hhListMeta_('HH_SLIP_META') || {};
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const done = [], failed = [];
  todo.forEach(function (x) {
    try {
      const sh = ss.getSheetByName(x.tab);
      if (!sh) throw new Error('tab gone');
      const cells = sh.getRange(x.row, 1, 1, COL.PAYLOAD).getValues()[0];
      if (String(cells[COL.QN - 1] || '').trim().toUpperCase() !== String(x.qn).toUpperCase()) throw new Error('row moved');
      const d = JSON.parse(cells[COL.PAYLOAD - 1] || 'null');
      if (!d) throw new Error('no payload');
      const st = effectiveState_(d) || d.state || {};
      if (String((st.slipNo !== undefined ? st.slipNo : d.slipNo) || '').trim()) throw new Error('slip filled since the preview');
      const m = ensureManual_(d);
      if (!m.customerState && d.state) m.customerState = JSON.parse(JSON.stringify(d.state));
      m.measured = Object.assign({}, m.measured || {}, { slipNo: x.slip });
      d.slipNo = x.slip;
      d.slipFill = { slip: x.slip, at: new Date().toISOString(), by: who.name,
                     from: String(meta.file || 'slip list'), on: x.on };
      sh.getRange(x.row, COL.PAYLOAD).setValue(JSON.stringify(d));
      auditLog_(who.name, 'Slip filled on ' + x.qn + ' from the slip list: ' + x.slip +
        ' (matched ' + (x.listName || '?') + ' on ' + (x.on || []).join('+') + ')');
      done.push(x.qn);
    } catch (e) {
      failed.push(x.qn + ' (' + (e.message || e) + ')');
    }
  });
  return { ok: 1, done: done, failed: failed, snapshotUrl: snapshotUrl,
           msg: done.length + ' slip number' + (done.length === 1 ? '' : 's') + ' filled in.' +
                (failed.length ? ' Not filled: ' + failed.join('; ') + '.' : '') +
                ' Nobody was emailed and no price changed.' };
}

/* THE CUSTOMER'S NOTE, edited by staff.
   ---------------------------------------------------------------------------
   "Notes / special requests" is the customer's box, but an imported quote's
   note is whatever was written on last year's sheet — "deposit received",
   "pull out Oct 20" — and it prints on the PDF the firm quote attaches. So it
   has to be editable and clearable before that goes out. `mode` 'move' copies
   it onto the staff note first, so last year's facts are kept where staff can
   read them and the customer-facing document loses them.

   Three copies have to agree: d.notes (the PDF and the storage list), the
   sheet's Customer notes column, and state.notes — which is what the quote
   page hydrates the textarea from on reload, so leaving it alone would
   resurrect the old text the moment the customer opened their quote. The PDF
   is rebuilt here because getPdfBlob_ attaches whatever is on Drive, and an
   email saying "here is your firm quote" must not carry last year's note.

   Same permission as the staff note: not money, not a price change. */
function adminSetCustomerNote(token, qn, note, mode) {
  const who = requireAuth_(token, 'keys');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const had = customerNoteOf_(d);
  let txt = String(note === null || note === undefined ? '' : note).slice(0, 4000).trim();
  if (mode === 'move') {
    if (!had) return { ok: 0, error: 'There is no customer note to move.' };
    const stamp = 'Customer note' + (d.ts ? ' from ' + String(d.ts).slice(0, 10) : '') + ', moved by ' + who.name + ': ';
    d.staffNote = (String(d.staffNote || '').trim() + '\n\n' + stamp + had).trim();
    d.staffNoteBy = who.name;
    d.staffNoteAt = new Date().toLocaleString();
    txt = '';
  } else if (txt === had) {
    return { ok: 0, error: 'Nothing changed.' };
  }
  d.notes = txt;
  if (d.state && typeof d.state === 'object') d.state.notes = txt;
  /* When the customer-facing content last changed, so the draft sweep can
     tell a draft built before this edit is stale even though the total is
     the same. */
  d.notesAt = new Date().toISOString();
  const pdfUrl = savePdf_(d);
  if (pdfUrl) ctx.sh.getRange(ctx.rowNum, COL.PDF).setValue(pdfUrl);
  ctx.sh.getRange(ctx.rowNum, COL.NOTES).setValue(txt);
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  auditLog_(who.name, 'Customer note ' + (mode === 'move' ? 'moved to staff notes and cleared' : txt ? (had ? 'edited' : 'added') : 'cleared') +
    ' on ' + d.quoteNo + ' — PDF rebuilt');
  return { ok: 1, msg: mode === 'move' ? 'Moved to staff notes and cleared. PDF rebuilt.' : txt ? 'Customer note saved. PDF rebuilt.' : 'Customer note cleared. PDF rebuilt.',
           customerNote: txt,
           staffNote: { text: String(d.staffNote || ''), by: String(d.staffNoteBy || ''), at: String(d.staffNoteAt || '') } };
}

/* CUSTOMER DETAILS — a typo'd name, a new phone number, a new email.
   ---------------------------------------------------------------------------
   Chris, Oct 2026: staff need to correct these without asking the customer to
   reopen their quote. Four copies have to agree, the same way the customer
   note's three do:

   - the payload's top level (d.firstName/lastName/owner/phone/email) — what
     every email, the PDF and the console read;
   - d.state — what the quote page hydrates from on reload, so leaving it
     alone would put the typo straight back the next time they save;
   - the sheet's Last/First/Phone/Email columns — what search, the storage
     view and the customer's own last-name check read;
   - the PDF, rebuilt here because it prints the name, phone and email, and
     its FILE NAME carries d.owner.

   THE LAST NAME IS A KEY, not just a label: ?action=load, the season-done
   survey and the spring launch buttons all match on it, and emails already
   sent carry the old spelling in their links (CLAUDE.md §7 — emails are
   frozen at send time). So the old spelling is kept in d.formerLastNames and
   lastNameMatches_ accepts it. It already opened this quote; it is not a
   wider door.

   Same permission as the customer note: not money, not a price change. A
   locked (paid) quote takes the edit too — the lock stops the CUSTOMER's
   page from rewriting it, not staff. */
const CONTACT_FIELDS_ = { firstName: 'First name', lastName: 'Last name', phone: 'Phone', email: 'Email' };
const CONTACT_NAME_MAX_ = 60;
const CONTACT_EMAIL_MAX_ = 120;
const FORMER_LAST_NAMES_MAX_ = 10;

function adminSetContact(token, qn, fields) {
  const who = requireAuth_(token, 'keys');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const f = (fields && typeof fields === 'object') ? fields : {};
  const clean = function (v, max) {
    return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
  };
  /* A field the console did not send is left as it is, so an older tab cannot
     blank something it never showed. */
  const want = {};
  if (f.firstName !== undefined) want.firstName = clean(f.firstName, CONTACT_NAME_MAX_);
  if (f.lastName !== undefined) want.lastName = clean(f.lastName, CONTACT_NAME_MAX_);
  if (f.phone !== undefined) want.phone = fmtPhone(clean(f.phone, 40));
  if (f.email !== undefined) want.email = clean(f.email, CONTACT_EMAIL_MAX_).toLowerCase();

  if (want.lastName !== undefined && !want.lastName) {
    return { ok: 0, error: 'Last name can\'t be blank — it is what the customer types to open their quote.' };
  }
  if (want.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(want.email)) {
    return { ok: 0, error: '"' + want.email + '" doesn\'t look like an email address.' };
  }

  const was = { firstName: String(d.firstName || ''), lastName: String(d.lastName || ''),
                phone: fmtPhone(d.phone || ''), email: String(d.email || '') };
  /* Compared as the console showed them (contactOf_): a phone stored
     unformatted, or a name with a stray space, is not an edit until somebody
     changes it. Email without case — retyping it in lower case is not one. */
  const shown = contactOf_(d);
  const changed = Object.keys(want).filter(function (k) {
    const before = k === 'email' ? clean(shown.email, CONTACT_EMAIL_MAX_).toLowerCase()
      : k === 'phone' ? shown.phone : clean(shown[k], CONTACT_NAME_MAX_);
    return want[k] !== before;
  });
  if (!changed.length) return { ok: 0, error: 'Nothing changed.' };

  if (changed.indexOf('lastName') > -1 && was.lastName) {
    const old = was.lastName.trim().toLowerCase();
    const list = (d.formerLastNames || []).filter(function (x) {
      return x && x !== old && x !== want.lastName.toLowerCase();
    });
    list.push(old);
    d.formerLastNames = list.slice(-FORMER_LAST_NAMES_MAX_);
  }
  changed.forEach(function (k) {
    d[k] = want[k];
    if (d.state && typeof d.state === 'object') d.state[k] = want[k];
  });
  if (d.formerLastNames && d.lastName) {
    d.formerLastNames = d.formerLastNames.filter(function (x) { return x !== d.lastName.toLowerCase(); });
    if (!d.formerLastNames.length) delete d.formerLastNames;
  }
  d.owner = [d.firstName, d.lastName].filter(Boolean).join(' ') || d.owner || '';
  /* Customer-facing content changed — a Gmail draft built before this edit is
     addressed or greeted wrongly, and the draft sweep reads this to call it
     stale (see adminSetCustomerNote). */
  d.notesAt = new Date().toISOString();

  /* A lead row has no selections and no PDF to rebuild. */
  if (!isStartedQuote_(d)) {
    const pdfUrl = savePdf_(d);
    if (pdfUrl) ctx.sh.getRange(ctx.rowNum, COL.PDF).setValue(pdfUrl);
  }
  ctx.sh.getRange(ctx.rowNum, COL.LAST).setValue(d.lastName || '');
  ctx.sh.getRange(ctx.rowNum, COL.FIRST).setValue(d.firstName || '');
  ctx.sh.getRange(ctx.rowNum, COL.PHONE).setValue(fmtPhone(d.phone || ''));
  ctx.sh.getRange(ctx.rowNum, COL.EMAIL).setValue(d.email || '');
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));

  auditLog_(who.name, 'Customer details edited on ' + d.quoteNo + ': ' + changed.map(function (k) {
    return CONTACT_FIELDS_[k] + ' "' + was[k] + '" → "' + d[k] + '"';
  }).join(' · ') + (isStartedQuote_(d) ? '' : ' — PDF rebuilt'));

  const notes = [];
  if (changed.indexOf('lastName') > -1) {
    notes.push('Their quote link now uses the new last name; links in emails already sent still work.');
  }
  if (changed.indexOf('email') > -1) {
    notes.push(d.email ? 'Emails go to the new address from now on — nothing was re-sent.'
                       : 'No email on file now, so no emails can be sent to them.');
  }
  if (changed.indexOf('phone') > -1 && want.phone && want.phone.replace(/\D/g, '').length < 10) {
    notes.push('That phone number has fewer than 10 digits — saved as typed.');
  }
  return { ok: 1, msg: 'Saved: ' + changed.map(function (k) { return CONTACT_FIELDS_[k].toLowerCase(); }).join(', ') +
           '.' + (notes.length ? ' ' + notes.join(' ') : ''),
           contact: contactOf_(d) };
}
/* What the console's Customer details card is filled from. */
function contactOf_(d) {
  return { firstName: String((d && d.firstName) || ''), lastName: String((d && d.lastName) || ''),
           phone: fmtPhone((d && d.phone) || ''), email: String((d && d.email) || '') };
}
/* Does the last name a customer typed (or a link carried) open this quote?
   The sheet's current spelling, or one staff corrected away from
   (adminSetContact) — an email sent before the correction still carries it.
   Both sides lower-cased and trimmed, as every caller already compares. */
function lastNameMatches_(rowLn, ln, d) {
  const want = String(ln || '').trim().toLowerCase();
  if (!want) return false;
  if (String(rowLn || '').trim().toLowerCase() === want) return true;
  return !!(d && Array.isArray(d.formerLastNames) && d.formerLastNames.indexOf(want) > -1);
}

function adminDimsApply(token, qn, changes, note) {
  const who = requireAuth_(token, 'measure');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  let clean;
  try { clean = sanitizeMeasured_(changes, effectiveState_(d) || {}); }
  catch (err) { return { ok: 0, error: String(err.message || err) }; }
  if (!Object.keys(clean).length) return { ok: 0, error: 'Nothing changed.' };

  const fromTab = ctx.sh.getName();
  const beforeTotal = Number(d.total || 0);
  const beforeDims = dimsString(effectiveState_(d) || {});

  const m = ensureManual_(d);
  /* Keep what the customer originally told us. The page is now handed the
     effective state on reload, so their next save would otherwise overwrite
     d.state with our measurements and the original would be gone -- and "what
     did they tell us" is exactly the question asked when a measurement is
     disputed. Snapshot once, on the first re-measure only. */
  if (!m.customerState && d.state) m.customerState = JSON.parse(JSON.stringify(d.state));
  m.measured = Object.assign({}, m.measured || {}, clean);
  if (note) m.measuredNote = String(note).slice(0, 400);

  const cross = rebuildLinesFromState_(d);
  if (!cross.rebuilt) {
    return { ok: 0, error: 'Could not re-price: ' + cross.reason + '. Nothing was changed.' };
  }
  applyManualOps_(d);

  const toTab = d.storageTab || fromTab;
  let moved = '';
  /* Never drag a row off a tab that is holding it back. A lead has not chosen
     anything yet, and an import is a draft nobody has been sent -- re-measuring
     either one is not the event that makes it real. Sending is, and that is
     what moves it (recordEmail_ -> leaveImportTab_). This read isStartedTab_
     alone, so fixing an imported quote's dimensions from the console published
     it straight onto the crew's haul-out list. IMPORT_TAB. */
  /* A lead IS released here (Nov 2026): the office pricing it is what makes
     it a quote, and leaving it on the lead tab hid a paid boat from Harbor
     Haul Out -- see leaveLeadTab_. Never onto an offstage tab. */
  if (toTab !== fromTab && !isImportTab_(fromTab) && !isOffstageTab_(toTab)) {
    moveQuoteRow_(ctx, toTab);
    moved = ' Moved from ' + fromTab + ' to ' + toTab + '.';
  }
  saveQuoteRow_(ctx);

  const afterTotal = Number(d.total || 0);
  const delta = afterTotal - beforeTotal;
  auditLog_(who.name, 'Dimensions/storage updated on ' + d.quoteNo + ': ' +
    beforeDims + ' \u2192 ' + dimsString(cross.state || {}) +
    ' · ' + usd_(beforeTotal) + ' \u2192 ' + usd_(afterTotal) +
    (moved ? ' ·' + moved : '') + (note ? ' · note: ' + note : ''));

  const paid = paymentsTotal_(d);
  const bal = afterTotal - paid;
  return {
    ok: 1,
    msg: 'Re-priced: ' + usd_(beforeTotal) + ' \u2192 ' + usd_(afterTotal) +
      ' (' + (delta >= 0 ? '+' : '\u2212') + usd_(Math.abs(delta)) + ').' + moved +
      ' No email sent yet.',
    total: usd_(afterTotal),
    balance: bal < -0.005 ? 'CREDIT ' + usd_(-bal) : usd_(Math.max(0, bal)),
    movedTo: moved ? toTab : '',
    flags: (d._flags || []).map(function (f) { return f.msg; })
  };
}

/* Physically relocate a quote's row to another storage tab, carrying every
 * column with it (reminder marker, photos link, PDF link, payments) so nothing
 * is lost in the move. */
function moveQuoteRow_(ctx, newTab) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let dest = ss.getSheetByName(newTab);
  if (!dest) {
    dest = ss.insertSheet(newTab);
    dest.appendRow(HEADERS);
    dest.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    dest.setFrozenRows(1);
  }
  const vals = ctx.sh.getRange(ctx.rowNum, 1, 1, HEADERS.length).getValues()[0];
  const destRow = dest.getLastRow() + 1;
  dest.getRange(destRow, 1, 1, HEADERS.length).setValues([vals]);
  dest.getRange(destRow, COL.TOTAL, 1, 2).setNumberFormat('$#,##0.00');
  dest.getRange(destRow, COL.ITEMS).setWrap(true);
  ctx.sh.deleteRow(ctx.rowNum);
  ctx.sh = dest;
  ctx.rowNum = destRow;
  return dest;
}

function adminQuoteHtml(token, qn) {
  requireAuth_(token, 'view');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  return { ok: 1, quoteNo: ctx.d.quoteNo || qn, term: docTerm_(ctx.d), html: quoteHtml_(ctx.d) };
}

function adminLookup(token, qn) {
  const T0 = Date.now();
  const who = requireAuth_(token, 'view');
  const tAuth = Date.now() - T0;
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found (or saved before the current system — re-save it from the quote page once).' };
  const d = ctx.d;
  const paid = paymentsTotal_(d);
  const bal = Number(d.total || 0) - paid;
  /* What this call spent and which way it found the row — the numbers that
     decide whether the next speed fix belongs on the phone or in here. */
  return { ok: 1, reads: ctx.how, _t: { auth: tAuth, find: Date.now() - T0 - tAuth },
    quoteNo: d.quoteNo, name: [d.firstName, d.lastName].filter(Boolean).join(' '),
    /* Quote vs Invoice, so the console can follow the same terminology flip as
       the page, the PDF and the emails once a payment exists. */
    term: docTerm_(d),
    unit: d.unit, ymm: d.ymm || '', status: String(ctxCell_(ctx, COL.STATUS) || ''),
    total: usd_(d.total), paid: usd_(paid), balance: bal < -0.005 ? 'CREDIT ' + usd_(-bal) : usd_(Math.max(0, bal)),
    balNum: Math.round(bal * 100) / 100,
    feeSuggest10: bal > 0 ? Math.round(bal * ADJ_LATE_PCT) / 100 : 0,
    feeSuggest2: bal > 0 ? Math.max(5, Math.round(bal * 2) / 100) : 0,
    payByShort: (d.season && d.season.payByShort) || 'Nov 15',
    hasEmail: !!d.email, email: d.email || '', phone: fmtPhone(d.phone || ''),
    /* The Customer details card's fields, split (name above is joined). */
    contact: contactOf_(d),
    lateSignup: lateSignupOf_(d),
    penalties: (function () {
      const pen = (d.manual && d.manual.penalties) || {};
      const st = effectiveState_(d) || {};
      return Object.keys(PENALTY_KEYS_).map(function (k) {
        return { key: k, label: PENALTY_KEYS_[k], on: !!st[k], byStaff: !!pen[k],
                 amt: usd_(PRICES[k === 'lateRetrieval' ? 'lateRetrieval' : 'pumpout']) };
      });
    })(),
    hho: hhoInfo_(d),
    /* On the Heritage Harbor customer list? null when not (or no list loaded).
       Never the reason a quote fails to open. */
    hhList: (function () {
      try { return hhFlagOf_(d, hhIndexes_(), ctx.row || null); } catch (e) { return null; }
    })(),
    /* The services card: SERVICE_MENU for this unit, pre-filled with what is
       in force and marked where it is Quest's doing rather than the customer's. */
    services: servicesInfo_(d),
    photos: String(ctxCell_(ctx, COL.PHOTOS) || ''),
    contractUrl: d.contractUrl || '',
    /* Whether there is a signing link to send at all, not the link itself —
       the console only needs to decide whether to offer the "ask them to sign"
       email. '' from signUrlFor_ means the web form is unset, and every caller
       hides its button on ''; this is that rule for the console's button. */
    canSign: !!signUrlFor_(d) && !isStartedQuote_(d),
    /* For the delete card: whether this viewer may delete at all, and what is
       on the quote that warrants a second confirmation. The console knows its
       own admin flag, but ME is cached in localStorage — the server is the one
       that decides, the same way canSign does. */
    canDelete: !!who.admin,
    payCount: (d.payments || []).length,
    /* The ledger itself, newest first, for the console's Payments card — the
       quick "how did they last pay, and how many times" without the whole
       Quote history. Already in the payload, so it costs no extra read. */
    payments: paymentsOut_(d),
    /* The customer's own way back into this quote — quote number and last name
       already attached, so nothing to read out over the phone. Built server-
       side by the same quoteLink_ every customer email uses, so what staff copy
       at the harbor is byte-for-byte what the customer was emailed. Empty when
       the row has no last name; the console hides the block rather than
       offering a link that opens a blank quote page. */
    quoteUrl: quoteLinkFor_(d),
    rq: String(d.quotesRequested || ''),
    rqList: String(d.quotesRequested || '').split('; ').filter(function (x) { return x; }),
    /* Priced requests waiting on (or answered by) the customer — offersOut_. */
    offers: offersOut_(d),
    offersUrl: offersLinkFor_(d),
    /* The Synchrony term the customer picked on finance.html, and the admin
       fee that term comes to on what they owe NOW (it moves if the balance
       does). financeUrl is the page itself, for staff to send by hand. */
    finance: financeOut_(d),
    financeUrl: financeLinkFor_(d),
    seasonDone: d.seasonDone || null,
    /* Terms acceptance, read-only on the console: which version this customer
       agreed to, and when. Falls back to the copy inside `state` for quotes
       saved before the field was promoted to the payload's top level. */
    terms: {
      accepted: !!(d.acceptedTerms || (d.state && d.state.acceptedTerms)),
      version: String(d.termsVersion || (d.state && d.state.termsVersion) || ''),
      at: String(d.termsAcceptedAt || (d.state && d.state.termsAcceptedAt) || '')
    },
    keyLoc: d.keyLoc || '', hhoAddr: d.hhoAddr || '',
    /* Where this unit is in the season — see PLACEMENT_STATES_. Named
       `placement`, not `hho`: that abbreviation already belongs to Heritage
       Harbor Ottawa (hhoAddr, just above) and reusing it for Harbor Haul Out
       would collide. */
    placement: { state: placementStateOf_(d), at: String((placementOf_(d) && placementOf_(d).at) || ''),
            by: String((placementOf_(d) && placementOf_(d).by) || ''),
            /* Set only when the unit was pulled past the hold — see
               adminSetPlacementState. Undo replaces the placement and drops it. */
            anyway: (placementOf_(d) && placementOf_(d).anyway) || null },
    /* Whether this unit is cleared to pull — the SAME answer Harbor Haul Out
       and the printed sheets get, from the same function, so the console can
       offer "Mark pulled" with the gate on it rather than working the gate
       out for itself or going without. */
    pullAuth: haulAuth_(paid > 0.005, !!d.contractUrl),
    /* No storage bought — the clients offer "picked up" instead of "stored". */
    noStorage: noStorageOf_(d),
    placementAlert: placementAlertOf_(d)
      ? { text: String(placementAlertOf_(d).text || ''), at: String(placementAlertOf_(d).at || ''),
          by: String(placementAlertOf_(d).by || '') }
      : null,
    /* Winterization still pending, derived from the service tracker's ticks.
       Separate from placementAlert on purpose — see WINTERIZE_SECS_. */
    winter: winterizeStatusOf_(d),
    /* The customer's own words from the quote page — the opposite of the
       staff note below, and shown beside it so nobody has to open the PDF to
       find out what they asked for. */
    customerNote: customerNoteOf_(d),
    /* '' when the firm-quote email can go out for this quote, otherwise the
       reason it cannot — the console shows that under the button rather than
       letting staff find out from a refusal. See firmQuoteBlocker_. */
    firmBlock: (function () {
      /* Never the reason a quote fails to open. */
      try { return firmQuoteBlocker_(d); } catch (e) { return 'Could not check (' + (e.message || e) + ').'; }
    })(),
    /* Not storing this season — see notStoringActive_. null when never set. */
    notStoring: notStoringOut_(d),
    /* Staff-only. Console reads it; no customer-facing path ever does. */
    staffNote: { text: String(d.staffNote || ''), by: String(d.staffNoteBy || ''),
                 at: String(d.staffNoteAt || '') },
    /* The Harbor Haul Out log — append-only, one entry per observation, newest
       last. Same privacy bar as the staff note: it is written standing next
       to the boat and its value is that nobody is composing it for a customer
       to read. */
    placementNotes: (d.placementNotes || d.yardNotes || []).map(function (n) {
      return { id: String(n.id || ''), ts: String(n.ts || ''), by: String(n.by || ''),
               text: String(n.text || ''), audioUrl: String(n.audioUrl || ''),
               transcript: String(n.transcript || ''), tstatus: String(n.tstatus || ''),
               terror: String(n.terror || '') };
    }),
    /* Keys and slip, editable on the console. Read through the effective state
       so a staff correction shows rather than the customer's original, and
       report what is still missing so the console can say so out loud — it is
       the same list the haul-out "up next" email asks for. */
    keys: (function () {
      const st = effectiveState_(d) || d.state || {};
      /* Where the trailer is parked. Read the same way as the other two, so a
         staff correction wins over whatever the customer's browser last
         posted. */
      const trailerLoc = String((st.trailerLoc !== undefined ? st.trailerLoc : d.trailerLoc) || '');
      return {
        keyLoc: String((st.keyLoc !== undefined ? st.keyLoc : d.keyLoc) || ''),
        slipNo: String((st.slipNo !== undefined ? st.slipNo : d.slipNo) || ''),
        trailerLoc: trailerLoc,
        hasTrailer: !!st.hasTrailer,
        /* Can this unit be on a trailer at all? Land units cannot, so the
           clients drop the whole subject rather than printing "On a trailer:
           No" on every golf cart. */
        trailerApplies: !isLandUnit_(d),
        /* Is there a trailer location to record or show? One answer, read by
           the console's input and Harbor Haul Out's row alike. */
        needsTrailerLoc: needsTrailerLoc_(d, st, trailerLoc),
        needsKeys: !isBike_(d),
        /* Owning a trailer does not mean the boat is on it — see
           missingHaulInfo_. Every water unit gets a slip field. */
        needsSlip: !isLandUnit_(d),
        missing: missingHaulInfo_(d)
      };
    })(),
    /* Everything the dimension editor needs to render itself pre-filled. The
       field list comes from the engine (DIM_FIELDS), so a newly priced
       dimension appears on the console without touching the console. */
    dims: (function () {
      const st = effectiveState_(d);
      if (!st) return { editable: false, why: 'This quote was saved before selections were stored, so it can\'t be re-priced automatically.' };
      const kind = String(st.unit || '');
      const fields = (DIM_FIELDS[kind] || []).map(function (f) {
        return { key: f[0], label: f[1], value: (st[f[0]] === undefined || st[f[0]] === null) ? '' : st[f[0]] };
      });
      return {
        editable: true, unitKind: kind, fields: fields,
        hasTrailer: !!st.hasTrailer,
        storage: String(st.storage || ''),
        /* Golf carts and e-bikes have exactly one tab each — there is nowhere
           to move them, so the console hides the control rather than offering
           a choice that does nothing. */
        canMoveStorage: allowedStorageFor_(kind).length > 1,
        /* The console renders exactly these, so the choices staff see can
           never include one the server would reject. */
        storageOptions: allowedStorageFor_(kind).map(function (v) {
          return { value: v, label: storageLabel_(v) };
        }),
        text: dimsString(st) || '',
        customerText: dimsString((d.manual && d.manual.customerState) || d.state || {}) || '',
        measured: (d.manual && d.manual.measured) || null,
        measuredNote: (d.manual && d.manual.measuredNote) || '',
        /* Motors, so staff can fix a count the customer got wrong. Only one
           boat type can be active at a time, so the current one is reported as
           a single choice rather than four independent counts. */
        motors: (function () {
          const eng = st.engines || {};
          if (kind === 'jetski') {
            const g = eng.pwc || {};
            return { editable: true, kind: 'jetski',
                     types: [{ id: 'pwc', name: 'Jet ski / PWC' }],
                     type: 'pwc', qty: Number(g.qty || 0), level: String(g.level || 'basic'),
                     showTrans: false, dtTrans: 0 };
          }
          if (kind !== 'boat') return { editable: false };
          const active = BOAT_ENGINES.filter(function (e) { return Number((eng[e.id] || {}).qty || 0) > 0; })[0];
          const id = active ? active.id : '';
          const g = id ? eng[id] : {};
          return {
            editable: true, kind: 'boat',
            types: BOAT_ENGINES.map(function (e) { return { id: e.id, name: e.name }; }),
            type: id, qty: Number(g.qty || 0), level: String(g.level || 'basic'),
            /* Transmissions/V-drives only apply to shaft-drive and sterndrive. */
            showTrans: id === 'inboard' || id === 'io',
            dtTrans: Number(st.dtTrans || 0)
          };
        })()
      };
    })(),
    lines: (d.lines || []).map(function (l, i) { return (i + 1) + '. ' + l.label + ' — ' + (l.amt ? usd_(l.amt) : 'incl.'); }),
    linesRaw: (d.lines || []).map(function (l, i) { return { i: i, label: l.label, amt: Number(l.amt || 0), sec: l.sec }; }),
    emailLog: (d.emailLog || []).slice().reverse() };
}

function adminRecordPayment(token, qn, amt, method, sendReceipt) {
  const who = requireAuth_(token, 'pay');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const a = Number(String(amt).replace(/[$,\s]/g, ''));
  if (!isFinite(a) || a === 0) return { ok: 0, error: 'Enter a non-zero amount (negative = refund/settle-up).' };
  d.payments = d.payments || [];
  /* `at` and `by` (Oct 2026) are what the Receivables list orders and labels
     by. `date` stays exactly as it was — the PDF ledger and the emails print
     it — so a payment recorded before this simply has no time or name. */
  d.payments.push({ amt: a, method: String(method || 'Payment').trim(), date: new Date().toLocaleDateString(),
                    at: new Date().toISOString(), by: who.name });
  const paid = paymentsTotal_(d);
  const bal = Number(d.total || 0) - paid;
  d.status = bal < -0.005 ? 'CREDIT DUE ' + usd_(-bal) : bal <= 0.005 ? 'Paid in full' : 'Payment received — balance ' + usd_(bal);
  d.ts = new Date().toISOString();
  const pdfUrl = savePdf_(d);
  ctx.sh.getRange(ctx.rowNum, COL.STATUS).setValue(d.status);
  ctx.sh.getRange(ctx.rowNum, COL.PDF).setValue(pdfUrl);
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  writeMoneyCols_(ctx.sh, ctx.rowNum, d);
  auditLog_(who.name, 'Payment ' + usd_(a) + ' (' + method + ') on ' + d.quoteNo + ' → ' + d.status);
  /* Money taken on a lead row the office priced: it is a real quote. */
  const off = leaveLeadTab_(ctx.sh, ctx.rowNum, d);
  if (off) { ctx.sh = off.sh; ctx.rowNum = off.rowNum; }
  let receiptMsg = '';
  if (sendReceipt && d.email) { sendCustomerEmail_(d, '', false, { amt: a, method: method }); followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, 'receipt', who.name)); receiptMsg = 'Receipt emailed to ' + d.email + '.'; }
  sendNotification_(d, ctx.sh.getName(), true, pdfUrl);
  return { ok: 1, msg: 'Recorded ' + usd_(a) + ' — ' + d.status + '. ' + receiptMsg };
}

function adminAdjust(token, qn, amt, desc, emailNow) {
  const who = requireAuth_(token, 'adjust');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const a = Number(String(amt).replace(/[$,\s]/g, ''));
  const label = String(desc || '').trim();
  if (!isFinite(a) || a === 0 || !label) return { ok: 0, error: 'Need a non-zero amount and a description.' };
  d.lines = d.lines || [];
  d.lines.push({ sec: 'Adjustments', label: label, calc: '', amt: a, desc: '' });
  ensureManual_(d).adjustments.push({ label: label, amt: a });
  recomputeTotals_(d);
  saveQuoteRow_(ctx);
  auditLog_(who.name, 'Adjustment ' + (a < 0 ? '-' : '+') + usd_(Math.abs(a)) + ' "' + label + '" on ' + d.quoteNo);
  let mailMsg = 'Not emailed yet.';
  if (emailNow && d.email) {
    sendCustomerEmail_(d, label + ' (' + (a < 0 ? '-' : '+') + usd_(Math.abs(a)) + ')', true);
    const st = 'Adjusted & emailed';
    ctx.sh.getRange(ctx.rowNum, COL.STATUS).setValue(st); d.status = st;
    followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, 'updated', who.name));
    mailMsg = 'Updated copy emailed to ' + d.email + '.';
  }
  return { ok: 1, msg: 'New total ' + usd_(d.total) + '. ' + mailMsg };
}

/* Why buildEmailFor_ came back with nothing. Shared by the preview and the
   send so the two cannot explain the same refusal differently -- staff read
   the preview's message and then wonder why the send said something else. */
function unbuildableMsg_(kind, d) {
  if (kind === 'latewarn') return 'No unpaid balance — nothing to warn about.';
  if (kind === 'firmquote') return firmQuoteBlocker_(d) || 'Could not build the firm-quote email.';
  if (kind === 'lastcall') return lastCallBlocker_(d) || 'Could not build the last-call email.';
  if (kind === 'finfollow') return finFollowBlocker_(d) || 'Could not build the Synchrony follow-up.';
  if (kind === 'offers') {
    if (isStartedQuote_(d)) return 'This is an unfinished quote — there is nothing to send yet.';
    if (!offersLinkFor_(d)) return 'This quote has no last name, so there is no link the customer could open.';
    return 'No quotes are waiting on the customer — price a request first.';
  }
  if (kind === 'signreminder') {
    if (isStartedQuote_(d)) return 'This is an unfinished quote — there is nothing to sign yet.';
    return 'No signing link for this quote — the Acrobat Sign web form is not configured.';
  }
  return 'Unknown email type.';
}

/* ===========================================================================
   QUOTE HISTORY — "does this payment line up with something we sent him?"
   ---------------------------------------------------------------------------
   A customer pays a figure nobody recognises. Usually it IS a figure we gave
   them — last month's balance, the total before the re-price, a deposit from
   an older PDF — and the question is which one. The sheet only holds the
   quote as it is now, so the answer has to be assembled:

   1. d.priceLog — every time the total moved, from Oct 2026 on
      (notePriceChange_). The only source that sees a staff change nobody
      emailed about.
   2. d.payments — the ledger, the one authority on money received.
   3. The Activity Log rows naming the quote — re-prices with before → after,
      adjustments, line edits, who did each.
   4. Sent mail naming the quote — exactly what the customer (and service@)
      was shown, with the money lines read out of each body. This is what
      reaches back before the price log existed, and it is the record of what
      the customer actually saw, which is usually what they paid from.

   Read-only, on demand from the console (it searches Gmail, so it is not
   folded into adminLookup — opening a quote stays fast). Each source fails
   on its own: a Gmail hiccup still returns the rest, with a note saying so.
   ======================================================================== */
const PRICE_LOG_MAX_ = 80;
const HISTORY_MAIL_MAX_ = 40;
const HISTORY_MONEY_WORDS_ = /total|balance|deposit|paid|payment|due|credit|refund|owing|amount/i;

/* Append {at, total, was, paid, why} when the total moved — or on the first
   priced save, when there is nothing to compare with. Never rewrites an entry. */
function notePriceChange_(d, wasTotal, why) {
  if (!d) return;
  const now = Math.round(Number(d.total || 0) * 100) / 100;
  const hasWas = wasTotal !== null && wasTotal !== undefined && String(wasTotal) !== '' && isFinite(Number(wasTotal));
  const was = hasWas ? Math.round(Number(wasTotal) * 100) / 100 : null;
  const log = Array.isArray(d.priceLog) ? d.priceLog : [];
  if (was !== null && Math.abs(was - now) < 0.005) return;      // nothing moved
  if (was === null && log.length && Math.abs(Number(log[log.length - 1].total) - now) < 0.005) return;
  log.push({ at: new Date().toISOString(), total: now, was: was,
             paid: Math.round(paymentsTotal_(d) * 100) / 100, why: String(why || '').slice(0, 120) });
  d.priceLog = log.slice(-PRICE_LOG_MAX_);
}

/* The quote number as a whole token: QW-26-217 must not match QW-26-2172. */
function quoteNoRe_(qn) {
  return new RegExp(String(qn).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?!\\d)');
}

/* Money lines out of an email body: a dollar figure whose label (the text
   before it on the line, or the line above when the amount sits alone, as a
   table cell does) talks about totals, balances, deposits or payments. Line
   items are left out on purpose — "Powerwash hull $132.96" is not a figure a
   customer pays, and every one of them would be a false match. */
function historyFigures_(text) {
  const out = [], seen = {};
  let prev = '';
  String(text || '').split(/\r?\n/).slice(0, 160).forEach(function (raw) {
    const line = String(raw).replace(/[*_]/g, '').trim();
    if (!line) return;
    const re = /([−-]?)\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g;
    let m, from = 0;
    while ((m = re.exec(line))) {
      let label = line.slice(from, m.index).replace(/[:·|]+/g, ' ').replace(/\s+/g, ' ').trim();
      from = re.lastIndex;
      if (!label) label = prev;
      if (!HISTORY_MONEY_WORDS_.test(label)) continue;
      const v = Number(m[2].replace(/,/g, '')) * (m[1] ? -1 : 1);
      if (!isFinite(v)) continue;
      label = label.length > 60 ? '…' + label.slice(-59) : label;
      const key = label + '|' + v;
      if (seen[key]) continue;
      seen[key] = 1;
      out.push({ k: label, v: Math.round(v * 100) / 100 });
    }
    prev = line.replace(/[:·|]+/g, ' ').trim();
  });
  return out.slice(0, 14);
}

function historyAmounts_(text) {
  const out = [];
  const re = /([−-]?)\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const v = Number(m[2].replace(/,/g, '')) * (m[1] ? -1 : 1);
    if (isFinite(v)) out.push({ k: '', v: Math.round(v * 100) / 100 });
  }
  return out;
}

/* The ledger as the console shows it: newest first, with the time printed
   where the entry has one (Oct 2026 on) and the day otherwise — see
   paymentWhen_, and never a made-up time for an old entry. */
function paymentsOut_(d) {
  const tz = Session.getScriptTimeZone();
  return (d.payments || []).map(function (p, i) {
    const at = p && p.at ? new Date(p.at) : null;
    return { i: i, t: paymentWhen_(p), amt: Math.round(Number(p.amt || 0) * 100) / 100,
      method: String(p.method || ''), by: String(p.by || ''),
      when: at && !isNaN(at) ? Utilities.formatDate(at, tz, 'MMM d, yyyy h:mm a') : String(p.date || '') };
  }).sort(function (a, b) { return (b.t - a.t) || (b.i - a.i); });
}

function adminQuoteHistory(token, qn) {
  requireAuth_(token, 'view');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const want = String(d.quoteNo || qn);
  const isMine = quoteNoRe_(want);
  const events = [], notes = [];
  const custEmail = String(d.email || '').toLowerCase();

  (Array.isArray(d.priceLog) ? d.priceLog : []).forEach(function (p) {
    const t = Date.parse(p.at) || 0;
    const figs = [{ k: 'Total', v: Number(p.total) }];
    if (p.was !== null && p.was !== undefined) figs.push({ k: 'Total before', v: Number(p.was) });
    if (Number(p.paid)) figs.push({ k: 'Balance', v: Math.round((Number(p.total) - Number(p.paid)) * 100) / 100 });
    events.push({ t: t, src: 'price', title: (p.was === null || p.was === undefined)
        ? 'Priced at ' + usd_(p.total)
        : 'Total ' + usd_(p.was) + ' → ' + usd_(p.total),
      sub: String(p.why || ''), by: '', figs: figs });
  });

  (d.payments || []).forEach(function (p) {
    const a = Number(p.amt || 0);
    events.push({ t: paymentWhen_(p), src: 'payment',
      title: (a < 0 ? 'Refund ' : 'Payment ') + usd_(Math.abs(a)) + (p.method ? ' (' + p.method + ')' : ''),
      sub: p.at ? '' : String(p.date || ''), by: String(p.by || ''), figs: [{ k: a < 0 ? 'Refund' : 'Payment', v: a }] });
  });

  /* Activity Log. Payments come from the ledger above and emails from Sent
     mail below, so their log rows would only repeat them. */
  let mailOk = false;
  const logRows = [];
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Activity Log');
    const last = sh ? sh.getLastRow() : 0;
    if (last >= 2) {
      sh.getRange(2, 1, last - 1, 3).getValues().forEach(function (r) {
        const act = String(r[2] || '');
        if (act.indexOf(want) === -1 || !isMine.test(act)) return;
        logRows.push(r);
      });
    }
  } catch (e) { notes.push('The Activity Log could not be read (' + (e.message || e) + ').'); }

  try {
    const threads = GmailApp.search('in:sent "' + want + '" -subject:"Daily backup"', 0, HISTORY_MAIL_MAX_);
    threads.forEach(function (th) {
      th.getMessages().forEach(function (m) {
        const subj = String(m.getSubject() || '');
        let body = '';
        try { body = String(m.getPlainBody() || ''); } catch (e) {}
        if (!isMine.test(subj) && !isMine.test(body)) return;
        const to = String(m.getTo() || '');
        const toCustomer = !!custEmail && to.toLowerCase().indexOf(custEmail) > -1;
        events.push({ t: m.getDate() ? m.getDate().getTime() : 0, src: 'email',
          title: subj, sub: toCustomer ? 'Emailed to the customer' : 'Emailed to ' + (to.split(',')[0] || 'Quest'),
          by: '', toCustomer: toCustomer, figs: historyFigures_(body) });
      });
    });
    mailOk = true;
  } catch (e) { notes.push('Sent mail could not be searched (' + (e.message || e) + '), so emails are missing below.'); }

  logRows.forEach(function (r) {
    const act = String(r[2] || '');
    if (/^Payment /.test(act)) return;
    if (mailOk && /^Email "|emailed for /.test(act)) return;
    const t = r[0] instanceof Date ? r[0].getTime() : (Date.parse(r[0]) || 0);
    events.push({ t: t, src: 'log', title: act, sub: '', by: String(r[1] || ''), figs: historyAmounts_(act) });
  });

  if (!(d.priceLog && d.priceLog.length)) {
    notes.push('Price changes are recorded on the quote from Oct 2026 on — before that, the emails and the Activity Log are the record.');
  }

  events.sort(function (a, b) { return a.t - b.t; });
  events.forEach(function (e) { e.when = e.t ? Utilities.formatDate(new Date(e.t), Session.getScriptTimeZone(), 'MMM d, yyyy h:mm a') : ''; });
  const paid = paymentsTotal_(d);
  return { ok: 1, quoteNo: want, events: events, notes: notes,
    now: { total: Number(d.total || 0), paid: paid, balance: Math.round((Number(d.total || 0) - paid) * 100) / 100 } };
}

/* recordEmail_ can move the row (off the Import tab, or off the lead tab --
   leaveImportTab_ / leaveLeadTab_). A caller that writes to the row, or names
   its tab, after a send must follow it there: the old row number now belongs
   to whichever quote slid up into it. */
function followRow_(ctx, at) {
  if (ctx && at && at.sh) { ctx.sh = at.sh; ctx.rowNum = at.rowNum; }
  return ctx;
}

function recordEmail_(sh, rowNum, d, kind, by) {
  d.emailLog = d.emailLog || [];
  d.emailLog.push({ ts: new Date().toLocaleString(), kind: kind, to: d.email || '', by: by || '' });
  if (sh) sh.getRange(rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  /* Every send site calls this, which is exactly why the import hold is
     released here rather than in the console path alone — the sheet menu can
     send the same emails, and menu/console parity is a standing rule. */
  releaseImportHold_(sh, rowNum);
  /* Where the row is NOW. Callers that keep working with it after a send have
     to follow it off the Import tab; the ones that don't simply ignore this. */
  return leaveImportTab_(sh, rowNum, d) || leaveLeadTab_(sh, rowNum, d) || { sh: sh, rowNum: rowNum };
}

/* Emailing the customer is the moment a bulk-imported draft becomes a real
   quote, so it is the moment its row stops being parked.
   ---------------------------------------------------------------------------
   The two holds do different jobs and both are wanted: the reminder marker
   keeps the 9am nudge off it and restarts the ten days from this send, while
   IMPORT_TAB keeps it out of the storage view, Harbor Haul Out, the printed
   haul-out sheets, the balance report and the scan-to-sign lookup. (Not the
   quote page's loader: that one reads a draft on purpose, and a save from it
   leaves the row parked — step 3 of doPost.) Releasing only the marker would
   leave a boat Chris has quoted, and may be paid for, invisible to the crew
   who have to pull it — which is the failure the tab was supposed to prevent,
   arriving from the other direction.

   d.storageTab was left as the engine computed it at import, so the row
   already knows where it belongs. Same guard as the dimension editor's move:
   never drag a lead off its own tab. */
function leaveImportTab_(sh, rowNum, d) {
  if (!sh || !rowNum || !d) return null;
  try {
    if (!isImportTab_(sh.getName())) return null;
    const dest = String(d.storageTab || '') || 'No Storage';
    if (isOffstageTab_(dest)) return null;       // nowhere sensible to send it
    const ctx = { sh: sh, rowNum: rowNum, d: d };
    moveQuoteRow_(ctx, dest);                    // rewrites ctx.sh / ctx.rowNum
    auditLog_('System', 'Sent ' + d.quoteNo + ' — moved off ' + IMPORT_TAB + ' to ' + dest);
    return { sh: ctx.sh, rowNum: ctx.rowNum };
  } catch (e) {
    /* Bookkeeping must never fail a send that has already gone out. The row
       stays on the Import tab and the next send moves it. */
    console.error('leaveImportTab_ failed for ' + (d && d.quoteNo) + ': ' + e);
    return null;
  }
}

/* A LEAD THE OFFICE FINISHED IS NOT A LEAD.
   ---------------------------------------------------------------------------
   A lead row only ever left STARTED_TAB through the customer's own save. When
   staff finished the quote instead -- the dimension editor gave it a storage
   area, then emails, a contract and a payment followed -- every one of those
   wrote the row where it sat, and the dimension editor's guard (written for the
   Import tab) refused to move it. QW-26-1651, Nov 2026: paid in full, signed,
   slip on file, and on no Harbor Haul Out list, because the whole lead tab is
   skipped there, as it is by the storage view, the haul-out sheets and the
   balance report.

   The test is the quote's own storageTab. The quote page logs a lead with
   storageTab 'Quote Started'; only the engine (rebuildLinesFromState_) ever
   writes a real area onto it, and on a lead row only a staff edit runs the
   engine. So a lead row whose payload names a real tab has been priced by the
   office, and that is where it belongs. A row whose payload still says
   'Quote Started' is a lead and stays exactly where it is. The Import tab is
   NOT released here: sending is its one release (leaveImportTab_).

   Same contract as leaveImportTab_: returns the new { sh, rowNum } or null,
   and never throws -- bookkeeping must not fail an email or a payment that
   has already happened. */
function leadReleaseTab_(tabName, d) {
  if (!isStartedTab_(tabName)) return '';
  const dest = String((d && d.storageTab) || '').trim();
  if (!dest || isOffstageTab_(dest)) return '';
  return dest;
}
function leaveLeadTab_(sh, rowNum, d) {
  if (!sh || !rowNum || !d) return null;
  try {
    const dest = leadReleaseTab_(sh.getName(), d);
    if (!dest) return null;
    const ctx = { sh: sh, rowNum: rowNum, d: d };
    moveQuoteRow_(ctx, dest);                    // rewrites ctx.sh / ctx.rowNum
    invalidateStorageView_();
    auditLog_('System', 'Moved ' + d.quoteNo + ' off ' + STARTED_TAB + ' to ' + dest +
      ' — the quote has been priced, so it is no longer a lead');
    return { sh: ctx.sh, rowNum: ctx.rowNum };
  } catch (e) {
    console.error('leaveLeadTab_ failed for ' + (d && d.quoteNo) + ': ' + e);
    return null;
  }
}

/* Repair: move every lead row the office has already finished. Run once from
   the editor to release the rows stranded before leaveLeadTab_ existed
   (QW-26-1651, QW-26-6412 as of Nov 12, 2026), and also run at the top of
   leadFollowUpCheck every day so one that slips past the write paths is
   released within a day. Moves rows only: no email, no re-price, no PDF.
   Idempotent -- a second run finds nothing. Bottom-up, so deleting a row
   never shifts one not yet visited. */
function releaseStrandedLeads() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(STARTED_TAB);
  const moved = [];
  if (sh && sh.getLastRow() >= 2) {
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, HEADERS.length).getValues();
    for (let i = rows.length - 1; i >= 0; i--) {
      const qn = String(rows[i][COL.QN - 1] || '').trim();
      if (!qn) continue;
      let d = null;
      try { d = JSON.parse(rows[i][COL.PAYLOAD - 1] || 'null'); } catch (e) { d = null; }
      if (!d || !leadReleaseTab_(STARTED_TAB, d)) continue;
      d.quoteNo = d.quoteNo || qn;
      const to = leaveLeadTab_(sh, i + 2, d);
      if (to) moved.push(qn + ' → ' + to.sh.getName());
    }
  }
  console.log(moved.length ? 'Moved off ' + STARTED_TAB + ': ' + moved.join(', ')
                           : 'No finished quotes on ' + STARTED_TAB + ' — nothing to move.');
  return { ok: 1, moved: moved };
}

function adminSendEmail(token, qn, kind, extra, staff) {
  const who = requireAuth_(token, 'email');
  const sx = staffExtras_(staff);
  if (sx.badCc.length) return { ok: 0, error: badCcMsg_(sx) };
  const ccTxt = sx.cc ? ' (cc ' + sx.cc + ')' : '';
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  if (!d.email) return { ok: 0, error: 'No customer email on this quote.' };
  const photos = String(ctx.sh.getRange(ctx.rowNum, COL.PHOTOS).getValue() || '');
  // notice kinds route through the shared builder (same HTML the preview showed)
  if (kind !== 'updated' && kind !== 'invoice') {
    const built = buildEmailFor_(d, kind, extra, photos);
    if (!built) return { ok: 0, error: unbuildableMsg_(kind, d) };
    const opts = { htmlBody: withStaffNote_(built.html, sx.note), name: 'Quest Watersports', replyTo: REPLY_TO };
    if (sx.cc) opts.cc = sx.cc;
    const logo = getLogoBlob_();
    if (logo) opts.inlineImages = { questlogo: logo };
    /* Some notices carry the rebuilt quote/invoice — a re-measure is not much
       use to the customer without the paperwork that matches it. */
    if (built.attachPdf) {
      const pdf = getPdfBlob_(d.quoteNo, d);
      if (pdf) opts.attachments = [pdf];
    }
    if (FROM_ALIAS) opts.from = FROM_ALIAS;
    GmailApp.sendEmail(d.email, built.subject, built.subject, opts);
    /* Only when the kind actually has a status to set. An empty one would blank
       the column, and a kind that says nothing about where the quote stands
       (the sign chase) must leave the money/placement status alone rather than
       overwrite it. The send is still recorded in Email History below. */
    if (built.status) ctx.sh.getRange(ctx.rowNum, COL.STATUS).setValue(built.status);
    followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, kind, who.name));
    auditLog_(who.name, 'Email "' + kind + '" sent for ' + d.quoteNo + ' to ' + d.email + ccTxt + (sx.note ? ' with a staff note' : ''));
    return { ok: 1, msg: 'Sent to ' + d.email + ccTxt + '.' };
  }
  let statusVal = '';
  if (kind === 'updated') {
    sendCustomerEmail_(d, String(extra || ''), true, null, sx);
    statusVal = 'Adjusted & emailed';
  } else if (kind === 'invoice') {
    /* Nothing changed, so the status column is left alone; the send is
       still in Email History. */
    sendCustomerEmail_(d, '', false, null, sx, true);
  } else return { ok: 0, error: 'Unknown email type.' };
  if (statusVal) ctx.sh.getRange(ctx.rowNum, COL.STATUS).setValue(statusVal);
  followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, kind, who.name));
  auditLog_(who.name, 'Email "' + kind + '" sent for ' + d.quoteNo + ' to ' + d.email + ccTxt + (sx.note ? ' with a staff note' : ''));
  return { ok: 1, msg: 'Sent to ' + d.email + ccTxt + '.' };
}

function ensurePhotoFolders_(ctx) {
  const d = ctx.d;
  let url = String(ctx.sh.getRange(ctx.rowNum, COL.PHOTOS).getValue() || '');
  /* A photo folder that already exists is reused BY ITS STORED ID rather than
     by re-deriving where it ought to be. Now that a quote can change season
     folder, re-deriving would build a second, empty folder in the new place
     and leave this unit's photos in the old one — with the link on the row
     still pointing at the old. The stored URL is the truth about where the
     photos actually are. */
  let f = null;
  const idm = url.match(/\/folders\/([A-Za-z0-9_-]+)/);
  if (idm) { try { f = DriveApp.getFolderById(idm[1]); } catch (e) { f = null; } }
  const season = seasonFolderFor_(d);
  let parentAll;
  const it = season.getFoldersByName('Unit Photos');
  parentAll = it.hasNext() ? it.next() : season.createFolder('Unit Photos');
  const name = (d.quoteNo || 'quote') + ' — ' + [d.firstName, d.lastName].filter(Boolean).join(' ');
  if (!f) {
    const it2 = parentAll.getFoldersByName(name);
    f = it2.hasNext() ? it2.next() : parentAll.createFolder(name);
  }
  f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  const sub = function (nm) {
    const i3 = f.getFoldersByName(nm);
    return i3.hasNext() ? i3.next() : f.createFolder(nm);
  };
  const winter = sub('Winter'), spring = sub('Spring');
  if (!url) {
    url = f.getUrl();
    ctx.sh.getRange(ctx.rowNum, COL.PHOTOS).setValue(url);
    d.photosUrl = url;
    ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  }
  return { folder: f, winter: winter, spring: spring, url: url };
}

function adminPhotoInfo(token, qn) {
  requireAuth_(token, 'photos');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const ff = ensurePhotoFolders_(ctx);
  return { ok: 1, url: ff.url,
    counts: { winter: (function(c,i){while(i.hasNext()){i.next();c++;}return c;})(0, ff.winter.getFiles()),
              spring: (function(c,i){while(i.hasNext()){i.next();c++;}return c;})(0, ff.spring.getFiles()) } };
}

function adminUploadContract(token, qn, fileName, base64Data, mimeType) {
  const who = requireAuth_(token, 'pay');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const season = seasonFolderFor_(d);
  let cf;
  const it = season.getFoldersByName('Signed Contracts');
  cf = it.hasNext() ? it.next() : season.createFolder('Signed Contracts');
  /* Clear any prior copy from EVERY season's Signed Contracts, not just this
     one: two signed agreements for the same quote in two folders is the worst
     version of this bug, because both look authoritative. */
  allSeasonFolderNames_().forEach(function (nm) {
    try {
      const si = DriveApp.getFoldersByName(nm);
      if (!si.hasNext()) return;
      const sc = si.next().getFoldersByName('Signed Contracts');
      if (!sc.hasNext()) return;
      const prior = sc.next().searchFiles('title contains "' + d.quoteNo + '"');
      while (prior.hasNext()) prior.next().setTrashed(true);
    } catch (e) { /* one unreachable folder must not stop the others */ }
  });
  const bytes = Utilities.base64Decode(base64Data);
  const nm = d.quoteNo + ' — ' + [d.firstName, d.lastName].filter(Boolean).join(' ') + ' — signed contract' +
    (String(fileName || '').match(/\.[A-Za-z0-9]+$/) ? String(fileName).match(/\.[A-Za-z0-9]+$/)[0] : '.pdf');
  const file = cf.createFile(Utilities.newBlob(bytes, mimeType || 'application/pdf', nm));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  d.contractUrl = file.getUrl();
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  auditLog_(who.name, 'Signed contract uploaded for ' + d.quoteNo + ' (' + fileName + ')');
  return { ok: 1, url: d.contractUrl };
}

/* CONDITION MEDIA — stills and video, same folders, same endpoint.
   ---------------------------------------------------------------------------
   Drive does not care what the blob is, so video needed no new plumbing. What
   it needed was a SIZE LIMIT, because that is the part that actually breaks.

   A clip arrives as base64 inside a POST, which inflates it by a third, and
   Apps Script will drop an oversized request rather than explain itself. On a
   phone at the harbor that reads as "the upload just spins and then says it
   failed" — the exact failure mode this project keeps designing away from. So
   the cap is checked on the client BEFORE the read (so nothing is spent), and
   again here, because a client is not a permission.

   25 MB is roughly half a minute of 1080p from a phone. A 4K clip of the same
   length is four times that and will be refused; the message says so, rather
   than leaving somebody to guess. If that proves too tight in practice the fix
   is a chunked upload, which is a real piece of work and not worth building
   before we know it is needed. */
const MAX_UPLOAD_BYTES_ = 25 * 1024 * 1024;

/* DIRECT-TO-DRIVE UPLOAD — the phone sends the bytes, not us.
   ---------------------------------------------------------------------------
   The base64 path below works and is staying, but it puts Apps Script in the
   middle of the file: the phone base64s it (a third bigger), POSTs it here, we
   decode it and hand it to Drive. That is the 25 MB ceiling, the wait, and the
   memory.

   Instead: we ask Drive to open a RESUMABLE SESSION and hand the browser only
   the session URI it returns. The phone then PUTs the raw file straight to
   Google. We never see the bytes.

     - no 25 MB ceiling (the limit becomes the phone and the patience)
     - no base64 inflation, so a third less over the air
     - resumable, so a dropped signal at the harbor continues instead of restarting
     - nothing to wait for here, so the app is not blocked

   WHAT THE BROWSER GETS IS A CAPABILITY, NOT A CREDENTIAL. The session URI is
   good for exactly one file, into exactly one folder we chose, and expires. The
   OAuth token never leaves this script — check-harbor-haul-out.js asserts that, because
   handing the token out would be handing over the whole Drive.

   The CORS leg was probed before building (the upload endpoint echoes our
   origin and exposes X-GUploader-UploadID, which is only useful to a browser),
   but a preflight against a live session could not be tested without a staff
   PIN. So the client tries this first and falls back to the base64 path — the
   first real video upload is the last word on it either way.

   IT WAS THE LAST WORD: Drive took every byte and the phone still said "Signal
   lost — waiting to carry on…" forever. A session opened server-side, with no
   Origin, answers the browser's PUTs WITHOUT CORS headers — the file lands, and
   the browser is not allowed to read the 200 that says so, which looks exactly
   like a dropped connection. Google's rule for this split (server opens, browser
   uploads) is that the opening request carries the browser's Origin; Drive then
   allows that origin on every answer the session gives. So the session is opened
   with the page's origin, from an allow-list — never whatever the caller says.
   adminUploadCheck below is the belt to these braces. */
const MAX_DIRECT_BYTES_ = 1024 * 1024 * 1024;   // a sanity bound, not a real limit
const UPLOAD_ORIGINS_ = ['https://questws.github.io'];
function uploadOrigin_(origin) {
  const o = String(origin || '').replace(/\/+$/, '');
  return UPLOAD_ORIGINS_.indexOf(o) > -1 ? o : UPLOAD_ORIGINS_[0];
}
function uploadName_(fileName) {
  /* Drive takes the name as data, not as a path, but a newline in a filename
     would still be a header-shaped surprise in the JSON below. */
  return String(fileName || '').replace(/[\r\n]/g, ' ').trim().slice(0, 200);
}

function adminUploadSession(token, qn, seasonName, fileName, mimeType, sizeBytes, origin) {
  const who = requireAuth_(token, 'photos');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const size = Math.max(0, Math.floor(Number(sizeBytes) || 0));
  if (size > MAX_DIRECT_BYTES_) {
    return { ok: 0, error: 'That file is over ' + Math.round(MAX_DIRECT_BYTES_ / 1048576) + ' MB.' };
  }
  const name = uploadName_(fileName) || ('upload-' + Date.now());
  const mime = String(mimeType || '').replace(/[^\w\/.+-]/g, '') || 'application/octet-stream';
  const ff = ensurePhotoFolders_(ctx);
  const target = seasonName === 'spring' ? ff.spring : ff.winter;

  const res = UrlFetchApp.fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
      method: 'post',
      contentType: 'application/json; charset=UTF-8',
      headers: {
        Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
        Origin: uploadOrigin_(origin),
        'X-Upload-Content-Type': mime,
        'X-Upload-Content-Length': String(size)
      },
      payload: JSON.stringify({ name: name, parents: [target.getId()], mimeType: mime }),
      muteHttpExceptions: true
    });
  if (res.getResponseCode() >= 300) {
    return { ok: 0, error: 'Drive would not open an upload session (' + res.getResponseCode() + ').' };
  }
  /* Apps Script does not promise the header's casing. */
  const h = res.getAllHeaders() || {};
  const url = String(h.Location || h.location || '');
  if (url.indexOf('https://') !== 0) {
    return { ok: 0, error: 'Drive opened a session but did not say where to send it.' };
  }
  auditLog_(who.name, 'Upload session opened for ' + qn + ' (' + seasonName + '): ' + name +
    ' — ' + Math.round(size / 1048576) + ' MB');
  return { ok: 1, url: url, name: name };
}

/* Did a direct upload land? The phone asks this when Drive's own answer was
   unreadable (a status-0 error after every byte had gone), because that is
   either a dropped signal or a finished file the browser was not shown — and
   guessing wrong is either a crew told "signal lost" about a photo that is
   already in Drive, or the same photo uploaded twice through the relay. We can
   see the folder; the browser cannot. A file only counts if it has this name,
   this exact size, and was made after the session opened (`sinceMs`), so an
   older photo that happens to share a camera filename does not answer for it.
   Reads only — the folders exist, because the session that preceded this made
   them. */
function adminUploadCheck(token, qn, seasonName, fileName, sizeBytes, sinceMs) {
  requireAuth_(token, 'photos');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const name = uploadName_(fileName);
  const size = Math.floor(Number(sizeBytes) || 0);
  if (!name) return { ok: 1, found: false };
  const since = Math.max(0, Number(sinceMs) || 0) - 5 * 60 * 1000;   // clock slack
  const ff = ensurePhotoFolders_(ctx);
  const target = seasonName === 'spring' ? ff.spring : ff.winter;
  const it = target.getFilesByName(name);
  while (it.hasNext()) {
    const f = it.next();
    if (size && f.getSize() !== size) continue;
    if (since > 0 && f.getDateCreated().getTime() < since) continue;
    return { ok: 1, found: true };
  }
  return { ok: 1, found: false };
}

function adminUploadPhoto(token, qn, seasonName, fileName, base64Data, mimeType) {
  const who = requireAuth_(token, 'photos');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  /* Measured from the base64 rather than after decoding: refusing a 60MB clip
     should not cost the memory of decoding it first. */
  const approxBytes = Math.floor(String(base64Data || '').length * 3 / 4);
  if (approxBytes > MAX_UPLOAD_BYTES_) {
    return { ok: 0, error: 'That file is about ' + Math.round(approxBytes / 1048576) +
      ' MB, and the limit is ' + Math.round(MAX_UPLOAD_BYTES_ / 1048576) +
      ' MB. Shoot a shorter clip, or drop the camera to 1080p — a 4K video is four times the size.' };
  }
  const ff = ensurePhotoFolders_(ctx);
  const target = seasonName === 'spring' ? ff.spring : ff.winter;
  const bytes = Utilities.base64Decode(base64Data);
  const mime = String(mimeType || '') || 'image/jpeg';
  const isVideo = mime.indexOf('video/') === 0;
  const blob = Utilities.newBlob(bytes, mime,
    fileName || ((isVideo ? 'video-' : 'photo-') + Date.now() + (isVideo ? '.mp4' : '.jpg')));
  target.createFile(blob);
  auditLog_(who.name, (isVideo ? 'Video' : 'Photo') + ' uploaded to ' + qn +
    ' (' + seasonName + '): ' + fileName);
  return { ok: 1 };
}

function adminLateFee(token, qn, amt, label, emailNow) {
  const who = requireAuth_(token, 'adjust');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const paid = paymentsTotal_(d);
  const bal = Number(d.total || 0) - paid;
  if (bal <= 0.005) return { ok: 0, error: 'This invoice has no unpaid balance — no fee to apply.' };
  const a = Number(String(amt).replace(/[$,\s]/g, ''));
  if (!isFinite(a) || a <= 0) return { ok: 0, error: 'Enter a positive fee amount.' };
  const payBy = (d.season && d.season.payByShort) || 'the due date';
  const feeLabel = String(label || '').trim() || ('Late payment fee — balance unpaid after ' + payBy);
  d.lines = d.lines || [];
  d.lines.push({ sec: 'Adjustments', label: feeLabel, calc: '', amt: a, desc: '' });
  ensureManual_(d).adjustments.push({ label: feeLabel, amt: a });
  recomputeTotals_(d);
  const newBal = Number(d.total) - paid;
  saveQuoteRow_(ctx, 'Late fee added — balance ' + usd_(newBal));
  auditLog_(who.name, 'Late fee ' + usd_(a) + ' "' + feeLabel + '" on ' + d.quoteNo);
  let mailMsg = 'Customer not emailed yet.';
  if (emailNow && d.email) {
    sendCustomerEmail_(d, feeLabel + ' (+' + usd_(a) + ')', true);
    followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, 'late fee applied', who.name));
    mailMsg = 'Updated invoice emailed to ' + d.email + '.';
  }
  sendNotification_(d, ctx.sh.getName(), true, ctx.sh.getRange(ctx.rowNum, COL.PDF).getValue());
  return { ok: 1, msg: 'Fee applied — new balance ' + usd_(newBal) + '. ' + mailMsg };
}

/* ================= SEND TO ALL =================
 * Some emails are seasonal announcements rather than replies to one customer:
 * the spring relaunch alert and the autumn end-of-season note. Those get a
 * send-to-all, reachable without pulling up a quote first.
 *
 * Everything about this is built to make an accidental mass send hard:
 *   - only the kinds that are genuinely announcements can be sent this way,
 *   - preview reads and reports, and sends nothing,
 *   - the preview shows the count PER TAB, so "who is this actually going to"
 *     is answerable before pressing send rather than after,
 *   - leads are excluded, always. Someone who poked at the pricing and left is
 *     not a customer and must never receive a seasonal email.
 * Each send is recorded on the quote and in the Activity Log, like any other.
 */
const BULK_KINDS_ = {
  spring: {
    label: 'Spring relaunch alert',
    /* Nothing to relaunch for a customer whose unit we never stored. */
    skipTabs: ['No Storage'],
    status: 'Spring alert sent'
  },
  fall: {
    label: 'End of season note',
    /* Kept for No Storage on purpose: we are not storing their unit, but they
       still have to get it to us for winterizing, so the timing question and
       the last call for extra work both still apply. */
    skipTabs: [],
    status: 'End-of-season note sent'
  },
  /* "Our rates are final — here is your firm quote." Not an announcement like
     the other two: it carries each customer's own figures and PDF. It is here
     for the picker, which is how Chris asked to send it — scroll the list,
     tick the ones to go. So it differs from the other two in four ways:
       - nobody starts ticked (startTicked:false); every send is chosen,
       - IMPORTED DRAFTS ARE IN (includeImports). They are exactly the quotes
         waiting for this email, and sending it is what releases a draft onto
         its storage tab — recordEmail_ does that, as it does for any send.
         Leads stay out, always.
       - a quote that cannot honestly be called firm is held back and listed
         with the reason (blocker) — see firmQuoteBlocker_,
       - it attaches a PDF each, so the console sends it in batches (batch). */
  firmquote: {
    label: 'Firm quote — rates are final',
    skipTabs: [],
    status: 'Firm quote sent',
    includeImports: true,
    startTicked: false,
    batch: 10,
    blocker: function (d) { return firmQuoteBlocker_(d); }
  },
  /* "Last call for storage" — everyone still missing a deposit or a signed
     agreement before the pay-by date. Hand-picked like the firm quote
     (startTicked:false): somebody who signed a paper copy at the counter is
     on this list until the scan is uploaded, so each send is a tick. Its bar
     (lastCallBlocker_) holds back, with the reason, everyone who has both.
     Imported drafts stay out: they have not been sent a quote to settle.
     No status (''), for the sign chase's reason — see buildEmailFor_. */
  lastcall: {
    label: 'Last call for storage — deposit / agreement still missing',
    skipTabs: [],
    status: '',
    startTicked: false,
    batch: 10,
    blocker: function (d) { return lastCallBlocker_(d); }
  }
};

function bulkTargets_(kind) {
  const cfg = BULK_KINDS_[kind];
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const targets = [], byTab = {}, noEmail = [], notReady = [];
  ss.getSheets().forEach(function (sh) {
    const tab = sh.getName();
    if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
    /* Leads are never emailed, by any kind. Imported drafts only by a kind
       that says so (the firm quote), because sending one releases it. */
    if (isStartedTab_(tab)) return;
    if (isOffstageTab_(tab) && !(cfg.includeImports && isImportTab_(tab))) return;
    if (cfg.skipTabs.indexOf(tab) > -1) return;
    const last = sh.getLastRow();
    if (last < 2) return;
    sh.getRange(2, 1, last - 1, HEADERS.length).getValues().forEach(function (r, i) {
      const qn = String(r[COL.QN - 1] || '');
      if (!qn) return;
      const email = String(r[COL.EMAIL - 1] || '').trim();
      if (!email) { noEmail.push(qn); return; }
      let d2 = null;
      try { d2 = JSON.parse(r[COL.PAYLOAD - 1] || ''); } catch (e) {}
      if (!d2) { noEmail.push(qn); return; }
      d2.email = d2.email || email;
      /* Not storing this season: held back from every kind, and listed with
         the reason so "why isn't Smith on the list" answers itself. */
      if (notStoringActive_(d2)) {
        notReady.push({ qn: qn, tab: tab, why: 'Marked not storing this season' +
            (d2.notStoring.note ? ' — ' + d2.notStoring.note : '') + '.',
          name: [d2.lastName, d2.firstName].filter(Boolean).join(', ') || String(d2.owner || '') });
        return;
      }
      /* A kind with its own bar (the firm quote) reports who fails it and why,
         rather than dropping them silently: "why isn't Smith on the list" has
         to be answerable from the screen. */
      const why = cfg.blocker ? String(cfg.blocker(d2) || '') : '';
      if (why) {
        notReady.push({ qn: qn, tab: tab, why: why,
          name: [d2.lastName, d2.firstName].filter(Boolean).join(', ') || String(d2.owner || '') });
        return;
      }
      targets.push({ d: d2, sh: sh, row: i + 2, tab: tab });
      byTab[tab] = (byTab[tab] || 0) + 1;
    });
  });
  return { targets: targets, byTab: byTab, noEmail: noEmail, notReady: notReady };
}

/* Narrow a computed recipient list to the ones staff ticked.
   ---------------------------------------------------------------------------
   This is a FILTER and must never be anything else. The list of who may receive
   a seasonal email is decided by bulkTargets_, which is where the lead
   exclusion and the per-kind tab rules live; the selection can only ever remove
   from that list. A quote number the console sends that is not already a target
   is ignored, not looked up and added — otherwise the checkbox list would
   become a way to email anyone on the sheet, leads included.

   `only` absent (null/undefined) means everyone, which is what the spreadsheet
   menu passes and what preview counts. An EMPTY array means nobody, and must
   not be mistaken for "everyone" — that is the difference between sending zero
   emails and sending five hundred. */
function bulkFilterTargets_(targets, only) {
  if (only === null || only === undefined) return targets.slice();
  if (!Array.isArray(only)) return [];
  const want = {};
  only.forEach(function (q) { want[String(q).trim().toUpperCase()] = 1; });
  return targets.filter(function (t) {
    return want[String((t.d && t.d.quoteNo) || '').trim().toUpperCase()] === 1;
  });
}

function adminBulkPreview(token, kind) {
  requireAuth_(token, 'email');
  const cfg = BULK_KINDS_[kind];
  if (!cfg) return { ok: 0, error: 'That email has no send-to-all version.' };
  const t = bulkTargets_(kind);
  if (!t.targets.length) {
    return { ok: 0, error: t.notReady.length
      ? 'Nobody is ready for this email yet. ' + t.notReady.length + ' quote(s) held back — first reason: ' +
        t.notReady[0].qn + ': ' + t.notReady[0].why
      : 'Nobody to send to — no quotes with an email address.' };
  }
  /* Render the real thing for the first recipient, so what staff approve is a
     real email rather than a description of one. */
  let sample = null;
  try {
    const built = buildEmailFor_(t.targets[0].d, kind, '', '');
    if (built) sample = { subject: built.subject, html: built.html, to: t.targets[0].d.email };
  } catch (e) {}
  return {
    ok: 1, kind: kind, label: cfg.label,
    count: t.targets.length,
    /* The actual roster, so staff can untick the handful who should not get it
       rather than sending to everyone else one at a time. */
    recipients: t.targets.map(function (x) {
      /* When this kind last went to this quote, so a customer is not sent the
         same email twice by somebody working down the list on a second day. */
      const prior = (x.d.emailLog || []).filter(function (e) {
        /* A draft still waiting in Gmail is not a send. One the sweep confirmed
           went out is, and so is any ordinary send. */
        return e && e.kind === kind && (!e.draft || e.draft.state === 'sent');
      });
      const od = openDraftFor_(x.d, kind);
      return { qn: String(x.d.quoteNo || ''), tab: x.tab,
        name: [x.d.lastName, x.d.firstName].filter(Boolean).join(', ') || String(x.d.owner || ''),
        email: String(x.d.email || ''),
        lastSent: prior.length ? String(prior[prior.length - 1].ts || '') : '',
        draft: od ? { made: String(od.ts || ''), stale: !!od.draft.stale } : null,
        total: usd_(Number(x.d.total || 0)),
        cnote: customerNoteOf_(x.d) ? 1 : 0 };
    }),
    /* Absent means ticked, which is what the two announcements always did. */
    startTicked: cfg.startTicked !== false,
    includeImports: !!cfg.includeImports,
    batch: cfg.batch || 0,
    notReady: t.notReady,
    byTab: Object.keys(t.byTab).sort().map(function (k) { return { tab: k, n: t.byTab[k] }; }),
    noEmail: t.noEmail.length,
    skipped: cfg.skipTabs,
    /* Free Gmail allows roughly 500 recipients a day. Worth knowing BEFORE a
       send stops halfway through a season's customers. */
    quotaWarning: t.targets.length > 400,
    sample: sample
  };
}

/* The send itself, with no notion of who asked for it — so the console and the
   spreadsheet menu reach the same customers with the same email rather than
   each keeping its own copy of "who gets a seasonal note". Always audited: a
   mass send is the one action nobody should have to guess about later. */
function bulkSendKind_(kind, by, only) {
  const cfg = BULK_KINDS_[kind];
  const t = bulkTargets_(kind);
  /* Everyone who COULD receive it, then narrowed to who staff ticked. The
     narrowing can only remove — see bulkFilterTargets_. */
  const chosen = bulkFilterTargets_(t.targets, only);
  const skipped = t.targets.length - chosen.length;
  let sent = 0;
  const failed = [], held = [];
  chosen.forEach(function (x) {
    /* A draft of this same email is waiting in Gmail. Sending now would
       reach them twice the moment somebody opens Drafts; delete the draft
       first if the send is really wanted. */
    if (openDraftFor_(x.d, kind)) { held.push(x.d.quoteNo || '(unknown)'); return; }
    try {
      /* Sending an imported draft MOVES its row off the Import tab
         (recordEmail_ -> leaveImportTab_ -> deleteRow), which shifts every
         draft below it up by one. The rows in `x` were read before the first
         send, so for a kind that reaches drafts, confirm the quote is still
         where we think before writing anything to it — otherwise the second
         draft's status and payload land on the third draft's row. */
      if (cfg.includeImports &&
          String(x.sh.getRange(x.row, COL.QN).getValue() || '').trim() !== String(x.d.quoteNo || '').trim()) {
        const c = findQuoteCtx_(x.d.quoteNo);
        if (!c) throw new Error('row not found');
        x.sh = c.sh; x.row = c.rowNum;
      }
      const built = buildEmailFor_(x.d, kind, '', '');
      if (!built) throw new Error('could not build the email');
      const opts = { htmlBody: built.html, name: 'Quest Watersports', replyTo: REPLY_TO };
      const logo = getLogoBlob_();
      if (logo) opts.inlineImages = { questlogo: logo };
      if (built.attachPdf) { const pdf = getPdfBlob_(x.d.quoteNo, x.d); if (pdf) opts.attachments = [pdf]; }
      if (FROM_ALIAS) opts.from = FROM_ALIAS;
      GmailApp.sendEmail(x.d.email, built.subject, built.subject, opts);
      /* A kind with no status (the last call) leaves the column alone rather
         than blanking it. */
      const stv = built.status || cfg.status;
      if (stv) x.sh.getRange(x.row, COL.STATUS).setValue(stv);
      recordEmail_(x.sh, x.row, x.d, kind, by);
      sent++;
    } catch (e) {
      failed.push(x.d.quoteNo || '(unknown)');
      console.error('Bulk ' + kind + ' failed for ' + x.d.quoteNo + ': ' + e);
    }
  });
  auditLog_(by, 'SEND TO ALL "' + cfg.label + '" — ' + sent + ' of ' + chosen.length +
    ' sent' + (skipped ? ' (' + skipped + ' deselected of ' + t.targets.length + ' eligible)' : '') +
    (held.length ? '; held, a draft is waiting in Gmail: ' + held.join(', ') : '') +
    (failed.length ? '; failed: ' + failed.join(', ') : ''));
  return { sent: sent, total: chosen.length, eligible: t.targets.length, skipped: skipped, failed: failed, held: held };
}

function adminBulkSend(token, kind, only) {
  const who = requireAuth_(token, 'email');
  const cfg = BULK_KINDS_[kind];
  if (!cfg) return { ok: 0, error: 'That email has no send-to-all version.' };
  if (!bulkTargets_(kind).targets.length) return { ok: 0, error: 'Nobody to send to.' };
  /* An empty selection is a real answer, not a missing one: say so rather than
     falling through to "everyone". */
  if (Array.isArray(only) && !only.length) {
    return { ok: 0, error: 'Nobody is ticked — select at least one customer.' };
  }
  const r = bulkSendKind_(kind, who.name, only);
  if (!r.total) return { ok: 0, error: 'None of the selected quotes are eligible for this email.' };
  return {
    ok: 1, sent: r.sent, total: r.total, skipped: r.skipped, failed: r.failed.length, held: r.held.length,
    msg: 'Sent to ' + r.sent + ' of ' + r.total + ' customer(s).' +
      (r.skipped ? ' ' + r.skipped + ' deselected.' : '') +
      (r.held.length ? ' ' + r.held.length + ' not sent — a draft of this email is already waiting in Gmail.' : '') +
      (r.failed.length ? ' ' + r.failed.length + ' failed — see the Activity Log.' : '')
  };
}

/* ================= DRAFTS INSTEAD OF SENDS =================
 * The Apps Script send quota on a free Gmail account is ~100 recipients a day,
 * and every customer save, receipt and service@ notification draws on the same
 * pot — so a season's worth of firm quotes cannot leave through
 * GmailApp.sendEmail in a week. Creating a DRAFT costs nothing against that
 * quota, and sending a draft by hand from Gmail runs under Gmail's own, far
 * larger daily limit. Chris used to write every one of these emails himself;
 * "open and press send" is a step up, not a step back.
 *
 * So the send-to-all picker has a second button: the same recipients, the same
 * builder, the same PDF — but each one lands in this account's Drafts instead
 * of leaving. Two things follow from the script no longer being the sender:
 *
 *   1. It cannot see the send. Creating the draft records a `draft` entry in
 *      the quote's Email History, state 'open', and changes NOTHING else — no
 *      status, no reminder-hold release, no Import-tab move. Those all happen
 *      when the sweep (draftSweepCheck, 6:30pm Central, or the console's
 *      "Check drafts now") finds the draft gone from Drafts and the same
 *      subject in Sent: only then does it run recordEmail_, exactly as a
 *      scripted send would have.
 *   2. A draft is frozen at creation. If the quote changes afterwards — a
 *      re-price, a customer edit — the numbers in the draft are wrong, so the
 *      sweep marks it `stale` and the picker says so. Delete it in Gmail and
 *      create it again.
 *
 * A draft gone from Drafts but not (yet) in Sent is NOT written off at once:
 * Gmail's search index can lag a fresh send. It is stamped `missing`, and only
 * a sweep a day or more later that still cannot find it marks it 'discarded'.
 * An unreachable Gmail leaves every entry exactly as it was — a search that
 * fails must never become the reason a sent email is recorded as thrown away.
 *
 * service@ is CC'd on every draft (Chris's ask) and stays the reply-to: that
 * CC is the copy the office keeps, since no notification is sent for a draft.
 *
 * The rule in CLAUDE.md that says "never create a Gmail draft addressed to a
 * customer" is about Claude doing so while testing. This is staff choosing
 * each recipient and pressing a button, and it is the exception that rule
 * points at.
 */
/* How far back the sweep looks in Sent, and how long a draft may be gone
   from Drafts without turning up there before it is written off. */
const DRAFT_SEARCH_DAYS_ = 90;
const DRAFT_MISSING_GRACE_MS_ = 20 * 3600 * 1000;

/* The Gmail draft of `kind` still waiting on this quote, or null. */
function openDraftFor_(d, kind) {
  const log = (d && d.emailLog) || [];
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (e && e.kind === kind && e.draft && e.draft.state === 'open') return e;
  }
  return null;
}

/* Exactly what bulkSendKind_ hands GmailApp.sendEmail, plus the CC. */
function draftOpts_(built, d) {
  const opts = { htmlBody: built.html, name: 'Quest Watersports', replyTo: REPLY_TO, cc: NOTIFY_EMAIL };
  const logo = getLogoBlob_();
  if (logo) opts.inlineImages = { questlogo: logo };
  if (built.attachPdf) { const pdf = getPdfBlob_(d.quoteNo, d); if (pdf) opts.attachments = [pdf]; }
  if (FROM_ALIAS) opts.from = FROM_ALIAS;
  return opts;
}

function adminBulkDraft(token, kind, only) {
  const who = requireAuth_(token, 'email');
  const cfg = BULK_KINDS_[kind];
  if (!cfg) return { ok: 0, error: 'That email has no send-to-all version.' };
  /* Unlike a send, there is no "everyone" here: every draft is a ticked name. */
  if (!Array.isArray(only) || !only.length) return { ok: 0, error: 'Nobody is ticked — select at least one customer.' };
  const t = bulkTargets_(kind);
  const chosen = bulkFilterTargets_(t.targets, only);
  if (!chosen.length) return { ok: 0, error: 'None of the selected quotes are eligible for this email.' };
  let made = 0;
  const waiting = [], failed = [];
  chosen.forEach(function (x) {
    /* One draft per email per quote. A second would be sent as a second copy. */
    if (openDraftFor_(x.d, kind)) { waiting.push(x.d.quoteNo || '(unknown)'); return; }
    try {
      const built = buildEmailFor_(x.d, kind, '', '');
      if (!built) throw new Error('could not build the email');
      const dr = GmailApp.createDraft(x.d.email, built.subject, built.subject, draftOpts_(built, x.d));
      x.d.emailLog = x.d.emailLog || [];
      x.d.emailLog.push({ ts: new Date().toLocaleString(), kind: kind, to: x.d.email || '', by: who.name,
        draft: { id: String(dr.getId()), state: 'open', subject: built.subject,
                 status: built.status || cfg.status || '',
                 total: Number(x.d.total || 0), made: new Date().toISOString() } });
      /* No recordEmail_ here, on purpose: nothing has been sent. The row does
         not move and the reminder hold stays — see the section comment. */
      x.sh.getRange(x.row, COL.PAYLOAD).setValue(JSON.stringify(x.d));
      made++;
    } catch (e) {
      failed.push(x.d.quoteNo || '(unknown)');
      console.error('Draft ' + kind + ' failed for ' + x.d.quoteNo + ': ' + e);
    }
  });
  auditLog_(who.name, 'DRAFTS "' + cfg.label + '" — ' + made + ' of ' + chosen.length + ' created in Gmail' +
    (waiting.length ? '; already waiting: ' + waiting.join(', ') : '') +
    (failed.length ? '; failed: ' + failed.join(', ') : ''));
  return {
    ok: 1, made: made, total: chosen.length, waiting: waiting.length, failed: failed.length,
    msg: 'Created ' + made + ' draft(s) in Gmail.' +
      (waiting.length ? ' ' + waiting.length + ' already had one waiting.' : '') +
      (failed.length ? ' ' + failed.length + ' failed — see the Activity Log.' : '')
  };
}

/* Did the draft behind `entry` leave? The quote number is in every subject, so
   Sent is searched for it and the exact subject is then compared — search
   alone tokenises hyphens and could match a neighbouring number. */
function draftWasSent_(entry, qn) {
  const made = Date.parse((entry.draft && entry.draft.made) || '') || 0;
  const want = String((entry.draft && entry.draft.subject) || '');
  const threads = GmailApp.search('in:sent newer_than:' + DRAFT_SEARCH_DAYS_ + 'd "' + String(qn) + '"', 0, 20);
  for (let i = 0; i < threads.length; i++) {
    const msgs = threads[i].getMessages();
    for (let j = 0; j < msgs.length; j++) {
      const m = msgs[j];
      if (String(m.getSubject()) !== want) continue;
      if (made && m.getDate() && m.getDate().getTime() < made - 60000) continue;
      return { sentAt: m.getDate() ? m.getDate().toLocaleString() : new Date().toLocaleString() };
    }
  }
  return null;
}

function draftSweep_(by) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  /* Which quotes have a draft open: quote number and payload columns only,
     and a substring check before any JSON.parse — most rows have no draft. */
  const qns = [];
  ss.getSheets().forEach(function (sh) {
    if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
    const last = sh.getLastRow();
    if (last < 2) return;
    const q = sh.getRange(2, COL.QN, last - 1, 1).getValues();
    const p = sh.getRange(2, COL.PAYLOAD, last - 1, 1).getValues();
    p.forEach(function (r, i) {
      const raw = String(r[0] || '');
      if (raw.indexOf('"draft"') < 0 || raw.indexOf('"open"') < 0) return;
      const qn = String(q[i][0] || '').trim();
      if (qn && qns.indexOf(qn) < 0) qns.push(qn);
    });
  });
  const out = { checked: 0, sent: 0, open: 0, stale: 0, missing: 0, discarded: 0, unreachable: 0, sentQns: [] };
  if (!qns.length) return out;
  /* What is still in Drafts. Read once; one bad Gmail call must not turn into
     a hundred "discarded" marks. */
  let inDrafts = null;
  try { inDrafts = {}; GmailApp.getDrafts().forEach(function (dr) { inDrafts[String(dr.getId())] = 1; }); }
  catch (e) { out.unreachable = qns.length; console.error('draftSweep_: Drafts unreadable — ' + e); return out; }
  qns.forEach(function (qn) {
    let ctx = findQuoteCtx_(qn);
    if (!ctx) return;
    const d = ctx.d;
    let changed = false;
    const sentNow = [];
    (d.emailLog || []).forEach(function (e) {
      if (!e || !e.draft || e.draft.state !== 'open') return;
      out.checked++;
      if (inDrafts[String(e.draft.id)]) {
        /* Still waiting. Say whether the quote has moved on since — a
           different total, or the customer note edited after the draft was
           built (the PDF in the draft carries the old one). */
        const edited = (Date.parse(d.notesAt || '') || 0) > (Date.parse(e.draft.made || '') || 0);
        const stale = edited || Math.abs(Number(d.total || 0) - Number(e.draft.total || 0)) > 0.005;
        if (!!e.draft.stale !== stale) { e.draft.stale = stale; changed = true; }
        if (e.draft.missing) { delete e.draft.missing; changed = true; }
        out.open++; if (stale) out.stale++;
        return;
      }
      let hit;
      try { hit = draftWasSent_(e, qn); }
      catch (err) { out.unreachable++; console.error('draftSweep_: Sent unreadable for ' + qn + ' — ' + err); return; }
      if (hit) {
        e.draft.state = 'sent'; e.draft.sentAt = hit.sentAt; delete e.draft.missing;
        sentNow.push(e); changed = true;
        return;
      }
      /* Gone, and not found in Sent. Give the index a day before deciding. */
      const first = Date.parse(e.draft.missing || '') || 0;
      if (first && Date.now() - first > DRAFT_MISSING_GRACE_MS_) {
        e.draft.state = 'discarded'; changed = true; out.discarded++;
      } else {
        if (!first) { e.draft.missing = new Date().toISOString(); changed = true; }
        out.missing++;
      }
    });
    if (sentNow.length) {
      sentNow.forEach(function (e) {
        /* The full treatment a scripted send would have given it — status,
           Email History, reminder-hold release, the Import-tab move. */
        if (e.draft.status) ctx.sh.getRange(ctx.rowNum, COL.STATUS).setValue(e.draft.status);
        const after = recordEmail_(ctx.sh, ctx.rowNum, d, e.kind, String(e.by || '') + ' (sent from Gmail)');
        if (after && after.sh) { ctx.sh = after.sh; ctx.rowNum = after.rowNum; }
        out.sent++; out.sentQns.push(qn);
      });
    } else if (changed) {
      ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
    }
  });
  invalidateStorageView_();
  auditLog_(by, 'DRAFT SWEEP — ' + out.checked + ' draft(s) checked: ' + out.sent + ' sent' +
    (out.sentQns.length ? ' (' + out.sentQns.join(', ') + ')' : '') + ', ' + out.open + ' still waiting' +
    (out.stale ? ' (' + out.stale + ' stale)' : '') +
    (out.missing ? ', ' + out.missing + ' gone but not yet seen in Sent' : '') +
    (out.discarded ? ', ' + out.discarded + ' discarded' : '') +
    (out.unreachable ? ', ' + out.unreachable + ' could not be checked' : ''));
  return out;
}

/* The 6:30pm trigger. Reads Gmail and the sheet; sends nothing, so the
   automatic-email pause does not apply to it. */
function draftSweepCheck() {
  try { draftSweep_('System (draft sweep)'); }
  catch (e) { console.error('draftSweepCheck failed: ' + e); }
}

function adminDraftSweep(token) {
  const who = requireAuth_(token, 'email');
  const r = draftSweep_(who.name);
  r.ok = 1;
  r.msg = r.checked
    ? r.sent + ' sent since last check, ' + r.open + ' still waiting in Gmail' +
      (r.stale ? ' (' + r.stale + ' stale — delete and re-create)' : '') +
      (r.missing ? ', ' + r.missing + ' gone but not yet found in Sent' : '') +
      (r.discarded ? ', ' + r.discarded + ' discarded' : '') +
      (r.unreachable ? ', ' + r.unreachable + ' could not be checked' : '') + '.'
    : 'No drafts are waiting.';
  return r;
}

/* ================= IMPORT A LEGACY WINTER-SERVICES SHEET =================
 * Before this system existed, every quote was one spreadsheet per customer,
 * built from the "Winter services menu master pricing" template. Those files
 * live in the season folders on Drive, and staff still occasionally build a
 * one-off that way. This reads one and turns it into a quote here.
 *
 * The template is a two-page form. Page 1 is the services menu in two blocks:
 *
 *   LEFT  (engine / drive train / water systems)   qty c0 | price c1 | label c2 | amount c3
 *   RIGHT (retrieval / storage / wrap / misc)      qty c5 | price c6 | label c7 | amount c10
 *
 * THE LABELS CANNOT BE TRUSTED. In many of these files the label column was a
 * live formula pointing at the master pricing workbook, and that link is
 * broken — the labels read $0, or #REF!, depending on the file. What survives
 * in those files is the UNIT PRICE, so that is what we match on: the template
 * lists its services in a fixed order at fixed prices, and matching that
 * sequence identifies a line without needing its name.
 *
 * Some files are broken beyond that: the prices are #REF! too. Those can only
 * ever yield contact details, dimensions and notes. The importer says so
 * plainly rather than handing back a quote with nothing on it.
 */

/* The template's services, in the order they appear, with the unit price that
   identifies each one. Two entries deliberately share a price (inboard and
   I/O basic are both $298; R/S/R over 36' and shrinkwrap labour are both $23)
   — order is what separates them, which is why this is a list and not a map. */
const LEGACY_LEFT_ = [
  { key: 'inboardBasic',  price: 298,  label: 'Basic winterization — inboard' },
  { key: 'ioBasic',       price: 298,  label: 'Basic winterization — I/O' },
  { key: 'outboardBasic', price: 177,  label: 'Basic winterization — outboard' },
  { key: 'pwcBasic',      price: 111,  label: 'Basic winterization — PWC' },
  { key: 'inboardFull',   price: 458,  label: 'Full service — inboard' },
  { key: 'ioFull',        price: 502,  label: 'Full service — I/O' },
  { key: 'outboardFull',  price: 253,  label: 'Full service — outboard' },
  { key: 'pwcFull',       price: 230,  label: 'Full service — PWC' },
  { key: 'trans',         price: 144,  label: 'Transmission / V-drive' },
  { key: 'transom',       price: 191,  label: 'I/O transom service' },
  { key: 'ballast',       price: 80,   label: 'Ballast system' },
  { key: 'waterCold',     price: 122,  label: 'Water system — cold only' },
  { key: 'waterHead',     price: 252,  label: 'Water system including 1 head' },
  { key: 'pumpout',       price: 88,   label: 'Pumpout service charge' },
  { key: 'addlHeads',     price: 46,   label: 'Additional heads' },
  { key: 'ac',            price: 116,  label: 'Air conditioning' },
  { key: 'genBasic',      price: 101,  label: 'Generator — basic' },
  { key: 'genOil',        price: 270,  label: 'Generator — including oil & filter' }
];
const LEGACY_RIGHT_ = [
  { key: 'rsrUnder36',    price: 17,   label: 'Retrieve, set & relaunch (36′ and under)' },
  { key: 'rsrOver36',     price: 23,   label: 'Retrieve, set & relaunch (over 36′)' },
  { key: 'rrTrailer',     price: 198,  label: 'Retrieve & relaunch on customer trailer' },
  { key: 'outside',       price: 18,   label: 'Outside storage' },
  { key: 'wrapLabor',     price: 23,   label: 'Shrinkwrap labour' },
  { key: 'wrapInWater',   price: 11,   label: 'Additional shrinkwrap labour (in water)' },
  { key: 'wrapMaterials', price: 0.75, label: 'Shrinkwrap materials' },
  { key: 'wrapUpto20',    price: 325,  label: 'Shrinkwrap total, up to 20′' },
  { key: 'wrapUpto24',    price: 425,  label: 'Shrinkwrap total, up to 24′' },
  { key: 'premInsideNT',  price: 8.29, label: 'Premium inside storage (not on trailer)' },
  { key: 'premInsideT',   price: 7.29, label: 'Premium inside storage (on trailer)' },
  { key: 'insideNT',      price: 6.29, label: 'Inside storage (not on trailer)' },
  { key: 'insideT',       price: 5.29, label: 'Inside storage (on trailer)' },
  { key: 'golf',          price: 365,  label: 'Golf cart storage' },
  { key: 'powerwash',     price: 5.39, label: 'Powerwash hull' },
  { key: 'blocking',      price: 185,  label: 'Blocking, stands & handling' },
  { key: 'lateRetrieval', price: 225,  label: 'Late retrieval surcharge' }
];

function legacyNum_(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const t = String(v).replace(/[$,\s]/g, '');
  if (!t || /#REF|#VALUE|#N\/A|#DIV/i.test(String(v))) return null;
  const n = Number(t);
  return isFinite(n) ? n : null;
}
function legacyText_(v) {
  const t = String(v === null || v === undefined ? '' : v).trim();
  if (!t || /#REF|#VALUE|#N\/A/i.test(t) || t === '0') return '';
  return t;
}
/* Find the row/col of a header caption, so the fields beside it can be read
   without assuming the template never shifted a row. */
function legacyFind_(rows, re) {
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      if (re.test(String(rows[r][c] || ''))) return { r: r, c: c };
    }
  }
  return null;
}

/* The section captions are plain typed text in every one of these files,
   broken or not. Lining them up is how we prove a customer sheet and a master
   sheet are the same template generation before trusting one to explain the
   other. Anything less and a shifted row would silently mis-price a quote. */
const LEGACY_ANCHORS_ = [
  /Basic engine winterization/i,
  /Full service engine winterization/i,
  /Drive train service/i,
  /Water systems winterization/i,
  /Blocking & washing/i,
  /Misc\. & special requests/i
];
function legacyRowOf_(rows, re) {
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < (rows[r] || []).length; c++) {
      if (re.test(String(rows[r][c] || ''))) return r;
    }
  }
  return -1;
}
/* Do these two grids agree, row for row, about where the sections are? */
function legacyAligned_(rows, master) {
  let seen = 0;
  for (let i = 0; i < LEGACY_ANCHORS_.length; i++) {
    const a = legacyRowOf_(rows, LEGACY_ANCHORS_[i]);
    const b = legacyRowOf_(master, LEGACY_ANCHORS_[i]);
    if (a < 0 || b < 0) continue;
    if (a !== b) return false;
    seen++;
  }
  return seen >= 3;   // a couple of coincidences is not agreement
}

/* `master` is the grid of "Winter services menu master pricing". It is
   optional, and only consulted where the customer file cannot answer for
   itself: in the broken files the price and label columns were live links to
   that workbook and now read #REF!, but the QUANTITIES the customer typed are
   still there. Chris's original design was to swap the master year over year,
   so a cell in a customer file means whatever the same cell means in the
   master — which is exactly what makes those files recoverable. */
function parseLegacyGrid_(rows, master) {
  const out = { owner: '', phone: '', email: '', ymm: '', loa: null, beam: null, lwt: null,
                notes: '', picked: [], unreadable: 0, warnings: [], usedMaster: false,
                storageChoice: null, extraUnits: null, totalUnreliable: false };
  const M = (master && master.length) ? master : null;
  const aligned = M ? legacyAligned_(rows, M) : false;
  if (M && !aligned) {
    out.warnings.push('This sheet does not line up with the master pricing file — it looks like a ' +
      'different version of the template. Anything it could not read for itself has been left out ' +
      'rather than guessed.');
  }

  const own = legacyFind_(rows, /^\s*Owner:/i);
  if (own) out.owner = legacyText_(rows[own.r][own.c + 1]);
  const ph = legacyFind_(rows, /Phone\s*&\s*email/i);
  if (ph) {
    out.phone = legacyText_(rows[ph.r][ph.c + 1]);
    out.email = legacyText_(rows[ph.r][ph.c + 2]);
  }
  const ym = legacyFind_(rows, /Yr\s*\/\s*make\s*\/\s*mod/i);
  if (ym) {
    out.ymm = legacyText_(rows[ym.r][ym.c + 1]);
    /* Dimensions sit in the two rows directly under the Yr/make/mod caption:
       LOA and Beam on the first, length-with-trailer on the second. They are
       plain typed numbers, so they survive even in the broken files. */
    const d1 = rows[ym.r + 1] || [], d2 = rows[ym.r + 2] || [];
    out.loa  = legacyNum_(d1[ym.c]);
    out.beam = legacyNum_(d1[ym.c + 2]);
    out.lwt  = legacyNum_(d2[ym.c]);
  }
  const nt = legacyFind_(rows, /^\s*Notes\/extras:/i);
  if (nt) {
    const same = String(rows[nt.r][nt.c] || '').replace(/^\s*Notes\/extras:\s*/i, '').trim();
    out.notes = same || legacyText_(rows[nt.r][nt.c + 1]);
  }

  /* Walk each block in template order. For each service, scan downward for the
     next row whose price cell holds that unit price, then read the quantity
     beside it. Scanning forward (never back) is what keeps the two $298 rows
     and the two $23 rows from being confused for one another. */
  const walk = function (defs, qtyCol, priceCol, amtCol) {
    let from = 0, mFrom = 0;
    defs.forEach(function (def) {
      /* First ask the customer's own sheet. */
      for (let r = from; r < rows.length; r++) {
        const p = legacyNum_((rows[r] || [])[priceCol]);
        if (p === null || Math.abs(p - def.price) > 0.005) continue;
        from = r + 1;
        const qty = legacyNum_((rows[r] || [])[qtyCol]);
        const amt = legacyNum_((rows[r] || [])[amtCol]);
        if (qty !== null && qty > 0) {
          out.picked.push({ key: def.key, label: def.label, qty: qty,
                            unit: def.price, amount: amt === null ? 0 : amt });
        }
        return;
      }
      /* It could not answer. If we have an aligned master, the row this
         service lives on there is the row it lives on here, so read the
         quantity from that row of the customer's file. */
      if (M && aligned) {
        for (let r = mFrom; r < M.length; r++) {
          const p = legacyNum_((M[r] || [])[priceCol]);
          if (p === null || Math.abs(p - def.price) > 0.005) continue;
          mFrom = r + 1;
          const qty = legacyNum_((rows[r] || [])[qtyCol]);
          if (qty !== null && qty > 0) {
            out.usedMaster = true;
            /* The extended amount was a formula too, so it is gone. Rebuild it
               from the master's unit price and what they ticked, and mark it
               as recovered so nobody mistakes it for what was on the original
               piece of paper. */
            out.picked.push({ key: def.key, label: def.label, qty: qty,
                              unit: def.price, amount: null, recovered: true });
          }
          return;
        }
      }
      out.unreadable++;
    });
  };
  walk(LEGACY_LEFT_, 0, 1, 3);
  walk(LEGACY_RIGHT_, 5, 6, 10);

  /* --- Two things these old sheets do that the new system deliberately cannot,
         both of them Chris's own working habits rather than mistakes ---

     1. SIDE-BY-SIDE STORAGE PRICING. To quote the difference between inside
        and outside, both were ticked on one sheet. The sheet's total is then
        the sum of BOTH and is not a number anybody was ever quoted — on the
        real example it overstates the inside option by $1,856 and the outside
        option by $1,459. So: never sum them, never pick one, and do not trust
        the stated total. Staff say which one the customer took.

     2. MORE THAN ONE UNIT ON A SHEET. Jet skis and golf carts got tagged onto
        a boat's sheet, because in the old system fewer files was better. Here
        the opposite is true: one quote per unit is what makes storage tabs,
        haul-out lists and re-pricing work. So this reports the extras and the
        import makes a separate quote for each. */
  const STORAGE_KEYS_ = ['outside', 'insideNT', 'insideT', 'premInsideNT', 'premInsideT'];
  const storages = out.picked.filter(function (x) { return STORAGE_KEYS_.indexOf(x.key) > -1; });
  if (storages.length > 1) {
    out.storageChoice = storages.map(function (x) { return { key: x.key, label: x.label, amount: x.amount }; });
    out.totalUnreliable = true;
    out.warnings.push('This sheet prices ' + storages.length + ' storage options side by side (' +
      storages.map(function (x) { return x.label; }).join(' and ') + '), which is how the old ' +
      'sheets quoted the difference. Its total is the sum of all of them and is not what the ' +
      'customer was quoted. Choose the one they actually took.');
  }

  /* Extra units riding on a boat's sheet. */
  const extras = [];
  const pwc = out.picked.filter(function (x) { return x.key === 'pwcBasic' || x.key === 'pwcFull'; });
  const boaty = out.picked.some(function (x) {
    return ['inboardBasic','ioBasic','outboardBasic','inboardFull','ioFull','outboardFull',
            'trans','transom'].indexOf(x.key) > -1;
  });
  const pwcQty = pwc.reduce(function (a, x) { return a + x.qty; }, 0);
  if (pwcQty > 0 && boaty) {
    extras.push(pwcQty + ' jet ski winterization' + (pwcQty === 1 ? '' : 's') + ' on a boat’s sheet');
  } else if (pwcQty > 1) {
    /* Several skis and no boat is NOT automatically several quotes. Two skis on
       one tandem trailer is ONE quote here — the quote page says so in as many
       words ("Tandem trailer with two skis? Set it to 2") and prices the space
       the whole rig occupies: one footprint, one haul-out row, one storage
       line. Two skis on two trailers is one quote each, for the same reason.
       The old sheet records the winterizing count and never the trailers, so
       this asks rather than asserting, and says which way the money runs if the
       answer is the other one. */
    out.warnings.push('This sheet winterizes ' + pwcQty + ' jet skis. On ONE trailer that is one ' +
      'quote here: the count comes across as ' + pwcQty + ' and storage is priced on the single ' +
      'stored footprint, which is what this import has done. On separate trailers it is one quote ' +
      'each, because each trailer is its own footprint and its own haul-out row — import this one, ' +
      'correct its count and dimensions, and build the other by hand. The sheet does not say ' +
      'which, and taking two trailers as one charges for about half the space they occupy.');
  }
  const golf = out.picked.filter(function (x) { return x.key === 'golf'; });
  if (golf.length && (boaty || pwcQty > 0)) {
    extras.push('golf cart storage on the same sheet as another unit');
  }
  if (extras.length) {
    out.extraUnits = extras;
    out.warnings.push('This sheet covers more than one unit — ' + extras.join(', ') + '. In the ' +
      'old system fewer files was better; here one quote per unit is what makes the storage tabs, ' +
      'the haul-out list and re-pricing work, so these need separating.');
  }

  const total = LEGACY_LEFT_.length + LEGACY_RIGHT_.length;
  if (out.usedMaster) {
    out.warnings.push('This file’s prices were broken links (#REF!). What the customer ticked is ' +
      'still in the sheet, so the services were recovered by reading the master pricing file at ' +
      'the same positions. Line amounts are recalculated, not copied — check the total against ' +
      'the original before treating it as what they were quoted.');
  }
  if (out.unreadable >= total) {
    out.warnings.push('This file’s prices are broken (#REF!) and the master pricing file could ' +
      'not fill them in, so no services could be read — only the customer details, dimensions ' +
      'and notes. Add the services here by hand.');
  } else if (out.unreadable > 0) {
    out.warnings.push(out.unreadable + ' of the ' + total + ' menu lines could not be read in this ' +
      'file. Check the imported quote against the original before sending it.');
  }
  if (!out.picked.length && out.unreadable < total) {
    out.warnings.push('No services are ticked on this sheet — it looks like a quote that was ' +
      'started and never filled in.');
  }
  return out;
}

/* --- Getting one of these files off Drive and into a readable grid ---
   Drive converts .ods and .xlsx to a Sheet on upload, which is the same trick
   the backup restore uses, so the OAuth scopes are already approved. The
   converted copy is a temporary and is always binned again. */
const LEGACY_TMP_PREFIX_ = 'QW legacy import — ';
const LEGACY_FOLDER_KEY_ = 'LEGACY_FOLDER_ID';
const LEGACY_MASTER_RE_ = /master pricing/i;
const LEGACY_SHEET_MIMES_ = [
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.google-apps.spreadsheet'
];

/* Which folder are we importing from? An admin can pin one in Script
   Properties; otherwise we look for a folder whose name reads like a season. */
function legacyFolder_() {
  const pinned = PropertiesService.getScriptProperties().getProperty(LEGACY_FOLDER_KEY_);
  if (pinned) { try { return DriveApp.getFolderById(pinned); } catch (e) {} }
  const it = DriveApp.searchFolders('title contains "Storage" and trashed = false');
  const found = [];
  while (it.hasNext()) {
    const f = it.next();
    if (/storage\s*20\d\d\s*[-–]\s*20\d\d/i.test(f.getName())) found.push(f);
  }
  found.sort(function (a, b) { return a.getName() < b.getName() ? 1 : -1; });  // newest season first
  return found.length ? found[0] : null;
}

function legacyReadGrid_(fileId, name) {
  let tmpId = null, made = false;
  try {
    const file = DriveApp.getFileById(fileId);
    if (file.getMimeType() === 'application/vnd.google-apps.spreadsheet') {
      tmpId = fileId;
    } else {
      tmpId = uploadAsSheet_(file.getBlob(), LEGACY_TMP_PREFIX_ + (name || file.getName()));
      made = true;
    }
    const sh = SpreadsheetApp.openById(tmpId).getSheets()[0];
    const last = sh.getLastRow(), lastC = sh.getLastColumn();
    if (!last || !lastC) return [];
    return sh.getRange(1, 1, last, Math.max(lastC, 12)).getValues();
  } finally {
    if (made && tmpId) { try { DriveApp.getFileById(tmpId).setTrashed(true); } catch (e) {} }
  }
}

/* The master pricing grid, read once per call and cached for the rest of it.
   This is what makes the #REF! files recoverable. */
let LEGACY_MASTER_CACHE_ = null;
function legacyMasterGrid_() {
  if (LEGACY_MASTER_CACHE_ !== null) return LEGACY_MASTER_CACHE_;
  LEGACY_MASTER_CACHE_ = [];
  const folder = legacyFolder_();
  if (!folder) return LEGACY_MASTER_CACHE_;
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (!LEGACY_MASTER_RE_.test(f.getName())) continue;
    try { LEGACY_MASTER_CACHE_ = legacyReadGrid_(f.getId(), f.getName()); } catch (e) {}
    break;
  }
  return LEGACY_MASTER_CACHE_;
}

/* The customer's name, dug out of the filename. Every one of these files is
   called some variation of "<name> - Winter Services.ods", so left as-is the
   list is a column of identical boilerplate with the useful part buried in the
   middle. Strip the extension and the "winter services" wording and what is
   left is what staff are actually looking for. */
function legacyLabel_(name) {
  let t = String(name || '');
  t = t.replace(/\.(ods|xlsx|xls)$/i, '');
  t = t.replace(/[\s\-–_]*winter\s*services[\s\-–_]*/i, ' ');
  t = t.replace(/\s{2,}/g, ' ').replace(/^[\s\-–_]+|[\s\-–_]+$/g, '').trim();
  return t || String(name || '');
}

/* Every customer sheet in the season folder, sorted by name. Skips the master,
   the storage list, and LibreOffice's ~$ lock files. */
function adminImportList(token) {
  requireAuth_(token, 'adjust');
  const folder = legacyFolder_();
  if (!folder) {
    return { ok: 0, error: 'No season folder found on Drive. Expected a folder named like ' +
      '"Storage 2025-2026". An admin can pin one by setting LEGACY_FOLDER_ID in Script Properties.' };
  }
  const files = [];
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    const n = f.getName();
    if (n.indexOf('~$') === 0) continue;                 // LibreOffice lock file
    if (LEGACY_MASTER_RE_.test(n)) continue;             // the price list itself
    if (LEGACY_SHEET_MIMES_.indexOf(f.getMimeType()) < 0) continue;
    files.push({ id: f.getId(), name: n, label: legacyLabel_(n),
                 at: f.getLastUpdated().toISOString(), size: f.getSize() });
  }
  /* Alphabetical by the cleaned-up name. Newest-first is the wrong order when
     you are looking for one person: you know the name, not the date. */
  files.sort(function (a, b) {
    return a.label.toLowerCase() < b.label.toLowerCase() ? -1
         : a.label.toLowerCase() > b.label.toLowerCase() ? 1 : 0;
  });
  return { ok: 1, folder: folder.getName(), files: files,
           hasMaster: legacyMasterGrid_().length > 0 };
}

function adminImportPreview(token, fileId, fileName, base64Data, pick) {
  requireAuth_(token, 'adjust');
  let rows;
  try {
    if (base64Data) {
      /* A one-off someone built outside the season folder. */
      const blob = Utilities.newBlob(Utilities.base64Decode(base64Data),
        'application/octet-stream', String(fileName || 'sheet'));
      const tmp = uploadAsSheet_(blob, LEGACY_TMP_PREFIX_ + new Date().toISOString());
      try {
        const sh = SpreadsheetApp.openById(tmp).getSheets()[0];
        const last = sh.getLastRow(), lastC = sh.getLastColumn();
        rows = (last && lastC) ? sh.getRange(1, 1, last, Math.max(lastC, 12)).getValues() : [];
      } finally { try { DriveApp.getFileById(tmp).setTrashed(true); } catch (e) {} }
    } else if (fileId) {
      rows = legacyReadGrid_(fileId, fileName);
    } else {
      return { ok: 0, error: 'Pick a file or upload one.' };
    }
  } catch (err) {
    return { ok: 0, error: 'Could not read that file: ' + (err.message || err) };
  }
  if (!rows || !rows.length) return { ok: 0, error: 'That file appears to be empty.' };

  const parsed = parseLegacyGrid_(rows, legacyMasterGrid_());
  const mapped = legacyToState_(parsed, pick || null);
  let priced = null;
  try {
    const r = computeQuote(mapped.state);
    priced = {
      total: usd_(r.lines.reduce(function (a, l) { return a + Number(l.amt || 0); }, 0)),
      lines: r.lines.map(function (l) {
        return { sec: l.sec, label: l.label, calc: l.calc || '', amt: usd_(l.amt || 0) };
      }),
      needs: r.need || []
    };
  } catch (e) {
    return { ok: 0, error: 'Read the sheet, but could not price it: ' + (e.message || e) };
  }
  return {
    ok: 1,
    file: String(fileName || ''),
    owner: parsed.owner, phone: fmtPhone(parsed.phone), email: parsed.email, ymm: parsed.ymm,
    loa: parsed.loa, beam: parsed.beam, lwt: parsed.lwt, notes: parsed.notes,
    picked: parsed.picked.map(function (x) {
      return { label: x.label, qty: x.qty, was: x.amount === null ? '' : usd_(x.amount),
               recovered: !!x.recovered };
    }),
    oldTotalUnreliable: !!parsed.totalUnreliable,
    storageChoice: parsed.storageChoice || null,
    chosenStorage: mapped.storageKey || '',
    extraUnits: parsed.extraUnits || null,
    warnings: (parsed.warnings || []).concat(mapped.notes || []),
    unmapped: mapped.unmapped || [],
    usedMaster: !!parsed.usedMaster,
    priced: priced,
    state: mapped.state
  };
}

/* ===========================================================================
   WHERE AN APPENDED QUOTE ACTUALLY GOES
   ---------------------------------------------------------------------------
   This exists because of a morning of imports that were reported as saved and
   were not there afterwards. The importer used to do this:

       sh.appendRow(new Array(HEADERS.length).fill(''));
       const ctx = { d: d, sh: sh, rowNum: sh.getLastRow() };

   which reads like "reserve a row and take its number" and is not. A row of
   empty strings is a row of EMPTY CELLS: the sheet's data region never grows,
   and getLastRow() still points at the last row that has something in it. So
   every imported quote was written ON TOP of that row:

     - on a tab that already had quotes, over the MOST RECENT quote — the
       import looked fine, and the quote it landed on was destroyed. Import a
       batch and each one eats the one before it, which is why five that had
       already been done had to be done again;
     - on an empty tab (Golf Cart, E-bike), over the HEADER row — where
       findQuoteRow_ cannot see it, because every scan starts at row 2, and
       where takenQuoteNos_ stops recognising the tab as a quote tab at all,
       so the number can be handed out again later. The console said
       "Imported as QW-26-3445 on Golf Cart", and looking that number up
       answered "Quote not found".

   Nothing announced either one. So: find the bottom the way every other write
   path here does (getLastRow() + 1), refuse to write when something is already
   sitting in the row we picked, and read the number back out of the sheet
   before telling anybody it was imported.
=========================================================================== */

/* The first free row on a quote tab. Never row 1, never a row with a quote
   already in it — this throws instead, because the whole point is that a write
   that cannot go where we think it goes must be an error and not a silent
   overwrite. */
function nextQuoteRow_(sh) {
  const row = Math.max(sh.getLastRow(), 1) + 1;
  const here = String(sh.getRange(row, COL.QN).getValue() || '').trim();
  if (here) {
    throw new Error('Row ' + row + ' of "' + sh.getName() + '" already holds quote ' +
      here + ' — nothing was written. Tell Chris.');
  }
  return row;
}

/* A quote tab whose header row was overwritten by the bug above: row 1 holds a
   real quote that nothing can find. Move it to the bottom, where it is an
   ordinary row again, and put the header back.

   Deliberately narrow. It acts ONLY when column 3 of row 1 holds something
   that already reads as a full quote number — not when it is blank, not when
   it is some other text. Every tab in this spreadsheet gets offered to this
   function, and writing HEADERS across row 1 of the Activity Log or a tab
   somebody made by hand would be a far worse bug than the one it repairs.

   Returns the row the quote was moved to, or 0 when there was nothing to
   rescue (including the ordinary case: row 1 is the header). */
function rescueClobberedHeader_(sh) {
  const c3 = String(sh.getRange(1, COL.QN).getValue() || '').trim();
  if (c3 === HEADERS[COL.QN - 1]) return 0;          // 'Quote #' — nothing wrong
  if (!c3) return 0;
  const qn = normalizeQuoteNo(c3, new Date().getFullYear());
  if (!qn || qn !== c3.toUpperCase()) return 0;      // not a quote number: leave it alone
  const first = sh.getRange(1, 1, 1, HEADERS.length).getValues()[0];
  /* Computed while row 1 still counts as content, so an otherwise empty tab
     gives row 2 rather than row 1 again. */
  const to = Math.max(sh.getLastRow(), 1) + 1;
  sh.getRange(to, 1, 1, HEADERS.length).setValues([first]);
  sh.getRange(to, COL.TOTAL, 1, 2).setNumberFormat('$#,##0.00');
  sh.getRange(to, COL.ITEMS).setWrap(true);
  sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
  try { sh.setFrozenRows(1); } catch (e) {}
  return to;
}

/* The storage tab an import is about to land on: created if it is new, header
   restored if it is missing, and any quote stranded in row 1 rescued first. */
function quoteTabFor_(ss, tabName) {
  let sh = ss.getSheetByName(tabName);
  if (!sh) {
    sh = ss.insertSheet(tabName);
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    try { sh.setFrozenRows(1); } catch (e) {}
    return sh;
  }
  rescueClobberedHeader_(sh);
  if (String(sh.getRange(1, COL.QN).getValue() || '').trim() !== HEADERS[COL.QN - 1]) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    try { sh.setFrozenRows(1); } catch (e) {}
  }
  return sh;
}

/* Sweep every tab for a quote stranded in a header row. Runs at the top of an
   import, so Chris gets the ones already lost back simply by carrying on with
   the batch — the repair does not wait for anybody to open the script editor.
   Costs one cell read per tab, which is what takenQuoteNos_ already pays. */
function rescueAllQuoteTabs_() {
  const out = [];
  SpreadsheetApp.getActiveSpreadsheet().getSheets().forEach(function (sh) {
    if (sh.getName() === DELETED_TAB) return;
    let row = 0;
    try { row = rescueClobberedHeader_(sh); } catch (e) { row = 0; }
    if (row) out.push({ tab: sh.getName(), row: row,
                        quoteNo: String(sh.getRange(row, COL.QN).getValue() || '') });
  });
  return out;
}

/* ---------------------------------------------------------------------------
   ONE-TIME REPAIR, run from the editor: menu Run > repairImportedRows.
   Does what an import now does on its own, across every tab at once, and then
   says what it found — including any quote number that ended up on two rows,
   which is possible because a tab with a clobbered header is invisible to
   takenQuoteNos_ and its numbers could have been handed out a second time.
   Writes nothing except the rescues; sends nothing. */
function repairImportedRows() {
  const rescued = rescueAllQuoteTabs_();
  const seen = {}, dupes = [];
  SpreadsheetApp.getActiveSpreadsheet().getSheets().forEach(function (sh) {
    if (String(sh.getRange(1, COL.QN).getValue() || '') !== HEADERS[COL.QN - 1]) return;
    const last = sh.getLastRow();
    if (last < 2) return;
    sh.getRange(2, COL.QN, last - 1, 1).getValues().forEach(function (r, i) {
      const qn = String(r[0] || '').trim().toUpperCase();
      if (!qn) return;
      const where = sh.getName() + ' row ' + (i + 2);
      if (seen[qn]) dupes.push(qn + ': ' + seen[qn] + ' and ' + where);
      else seen[qn] = where;
    });
  });
  const lines = [];
  lines.push(rescued.length
    ? 'Rescued ' + rescued.length + ' quote(s) out of a header row:'
    : 'Nothing stranded in a header row — no rescue needed.');
  rescued.forEach(function (r) { lines.push('  ' + r.quoteNo + ' -> ' + r.tab + ' row ' + r.row); });
  if (dupes.length) {
    lines.push('DUPLICATE quote numbers — these need a human:');
    dupes.forEach(function (t) { lines.push('  ' + t); });
  } else lines.push('No duplicate quote numbers.');
  const report = lines.join('\n');
  console.log(report);
  try { auditLog_('repairImportedRows', report.replace(/\n/g, ' | ')); } catch (e) {}
  return report;
}

/* ---------------------------------------------------------------------------
   WHAT THE IMPORTS ACTUALLY LEFT BEHIND — run from the editor: importAudit.
   Repairs first (above), then reconciles: every "IMPORTED …" line in the
   Activity Log against what is findable on the sheet right now, looked up the
   way the console looks a quote up. Anything it cannot find was overwritten
   before this was fixed and has to be imported again.

   Nothing about those customers is gone. The old per-customer sheet is still
   in the season folder on Drive, and the PDF that import filed is still there
   too — it is the ROW that was overwritten, and re-importing writes a new one.

   Sends nothing, and writes nothing beyond the rescues. */
function importAudit() {
  const repair = repairImportedRows();

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const log = ss.getSheetByName('Activity Log');
  const seen = {};     // quoteNo -> the first log line that mentions it
  const order = [];
  if (log && log.getLastRow() > 1) {
    log.getRange(2, 1, log.getLastRow() - 1, 3).getValues().forEach(function (r) {
      const action = String(r[2] || '');
      const m = action.match(/^IMPORTED\s+(QW-\d{2}-\d{3,5})\b(.*)$/);
      if (!m) return;
      const qn = m[1].toUpperCase();
      if (seen[qn]) return;
      seen[qn] = { when: r[0], who: String(r[1] || ''), rest: m[2].replace(/^\s*—\s*/, '') };
      order.push(qn);
    });
  }

  /* Present on the sheet, by the same rule every other sweep uses: a tab is a
     quote tab when its column 3 header says so, and a quote is found from row
     2 down. If it is not visible to that, it is not visible to the console. */
  const live = {};
  ss.getSheets().forEach(function (sh) {
    if (String(sh.getRange(1, COL.QN).getValue() || '') !== HEADERS[COL.QN - 1]) return;
    const last = sh.getLastRow();
    if (last < 2) return;
    sh.getRange(2, COL.QN, last - 1, 1).getValues().forEach(function (r, i) {
      const qn = String(r[0] || '').trim().toUpperCase();
      if (qn) live[qn] = sh.getName() + ' row ' + (i + 2);
    });
  });

  const missing = order.filter(function (qn) { return !live[qn]; });
  const lines = [repair, ''];
  lines.push('Imports in the Activity Log: ' + order.length);
  lines.push('Of those, on the sheet now:  ' + (order.length - missing.length));
  if (!missing.length) {
    lines.push('Nothing is missing — every import that was logged is there.');
  } else {
    lines.push('');
    lines.push('MISSING — overwritten before the fix, import these again:');
    missing.forEach(function (qn) {
      const s = seen[qn];
      lines.push('  ' + qn + '  —  ' + s.rest + '   (' + new Date(s.when).toLocaleString() +
        ', ' + s.who + ')');
    });
    lines.push('');
    lines.push('The old sheet for each is still in the season folder on Drive, so');
    lines.push('re-importing is the whole of the fix. Nothing was sent to anybody.');
  }
  const report = lines.join('\n');
  console.log(report);
  return report;
}

/* Writing it. The imported quote is an ordinary quote from here on: a fresh
   number, priced at TODAY's rates by the shared engine, on the right storage
   tab, with its own PDF. What it carries from the old sheet is the customer's
   choices, not their old prices — that is what lets it re-price later like
   everything else. No customer is emailed. */
function adminImportApply(token, state, meta) {
  const who = requireAuth_(token, 'adjust');
  return importApplyCore_(who, state, meta, '');
}

/* QUICK QUOTE (Nov 2026) — the console's price-check card, saved as a quote.
   Chris: "a way for me to quickly make a quote and check prices from the admin
   page … without having to tab through the customer facing quote generator."
   The pricing on that card is the shared engine running in the browser and
   needs nothing from here; this is only the Save button.

   It goes through importApplyCore_ on purpose. That path already builds a
   payload from engine STATE (never from a browser's priced lines), prices it
   here with the embedded engine, mints a number against the sheet, writes the
   row onto the storage tab the state implies, reads it back, and HOLDS THE
   9am REMINDER until a human sends the customer something. Every one of those
   is what a staff-made quote needs, and a second copy of that write is a
   second place for the column list to go stale.

   Any signed-in staff may use it — the customer page creates quotes with no
   PIN at all, so gating this tighter would only push staff back onto it.
   Never emails anyone, the customer or service@. */
function adminQuickQuote(token, state, meta) {
  const who = requireAuth_(token, 'view');
  meta = meta || {};
  const last = String(meta.lastName || (state && state.lastName) || '').trim();
  if (!last) return { ok: 0, error: 'A last name is needed — it is how the quote is looked up later.' };
  if (!state || ['boat', 'jetski', 'golf', 'ebike'].indexOf(state.unit) < 0) {
    return { ok: 0, error: 'Pick what is being quoted first.' };
  }
  const first = String(meta.firstName || state.firstName || '').trim();
  return importApplyCore_(who, state, {
    origin: 'console', firstName: first, lastName: last,
    owner: (first ? first + ' ' : '') + last,
    note: String(meta.note || '').slice(0, 2000)
  }, '');
}

/* The write, shared by the one-at-a-time importer and the bulk run. Pulled out
   rather than copied because the two differ in exactly one thing -- which tab
   the row lands on -- and a second copy of "build the payload, price it, write
   the columns" is a second place for the column list to go stale.

   `tabOverride` is the bulk run putting everything on IMPORT_TAB. Empty means
   the historical behaviour: the storage tab the dimensions imply. */
function importApplyCore_(who, state, meta, tabOverride) {
  if (!state || !state.unit) return { ok: 0, error: 'Nothing to import — preview it first.' };
  meta = meta || {};

  /* Before anything else, put back any quote an earlier import left stranded in
     a header row. It has to happen here rather than only in quoteTabFor_: the
     number about to be minted is read off the sheet, and a tab whose header is
     gone is not counted as a quote tab — so a stranded quote's number could be
     handed to this customer as well. */
  rescueAllQuoteTabs_();

  const owner = String(meta.owner || '').trim();
  const parts = owner.split(/\s+/);
  const st = JSON.parse(JSON.stringify(state));
  /* The quick quote knows which half is which; an old sheet only has one
     string to split, and "Mary Ann Van Dyke" is a guess either way. */
  const fromConsole = meta.origin === 'console';
  if (fromConsole) {
    st.lastName = String(meta.lastName || '').trim();
    st.firstName = String(meta.firstName || '').trim();
  } else {
    st.lastName = parts.length > 1 ? parts[parts.length - 1] : owner;
    st.firstName = parts.length > 1 ? parts.slice(0, -1).join(' ') : '';
  }
  st.quoteNo = '';
  const srcLabel = fromConsole ? 'Quick quote in the staff console' : 'Imported from ' + (meta.file || 'a previous sheet');

  /* Minted server-side against what is already on the sheet. An import runs
     in a batch — hundreds in a sitting — which is precisely the shape that
     makes a blind random draw collide (see uniqueQuoteNo_). */
  const qn = uniqueQuoteNo_('');

  const d = {
    status: srcLabel + ' — not yet sent',
    quoteNo: qn, ts: new Date().toISOString(),
    unit: st.unit === 'jetski' ? 'Jet ski' : st.unit === 'golf' ? 'Golf cart' :
          st.unit === 'ebike' ? 'E-bike' : 'Boat',
    owner: owner, firstName: st.firstName, lastName: st.lastName,
    phone: st.phone || '', email: st.email || '', ymm: st.ymm || '',
    notes: st.notes || '',
    slipNo: '', hhoAddr: '', keyLoc: '',
    hasTrailer: st.hasTrailer ? 1 : 0,
    depositBase: depositBaseFor(st),
    payMode: 'deposit', payments: [], emailLog: [],
    /* The dates this quote is written under. Without it the PDF prints
       "Total — ... by " and "a service charge beginning " with nothing after
       them, because that block reads d.season and an imported quote never had
       one — the stamp used to be built on the customer page alone. */
    season: seasonStamp(),
    state: st, lines: [], total: '0.00',
    /* Why this quote exists and what it came from, in the staff note — which
       is exactly the "what was I thinking" record Chris asked for. */
    staffNote: fromConsole
      ? ('Made with Quick quote in the staff console by ' + who.name + '.' + (meta.note ? '\n' + meta.note : ''))
      : ('Imported from the old winter-services sheet' +
      (meta.file ? ' "' + meta.file + '"' : '') + '.' +
      (meta.oldTotal ? ' That sheet said ' + meta.oldTotal + '.' : '') +
      (meta.oldTotalUnreliable ? ' Its total priced more than one storage option side by side, so it was not a quoted figure.' : '') +
      (meta.note ? '\n' + meta.note : '')),
    staffNoteBy: who.name,
    staffNoteAt: new Date().toLocaleString()
  };

  const cross = rebuildLinesFromState_(d);
  if (!cross.rebuilt) return { ok: 0, error: 'Could not price the imported quote: ' + cross.reason };
  recomputeTotals_(d);
  notePriceChange_(d, null, fromConsole ? srcLabel + ' (' + who.name + ')' :
    'Imported from ' + (meta.file || 'a previous sheet') +
    (meta.oldTotal ? ' (old sheet said ' + meta.oldTotal + ')' : ''));

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  /* d.storageTab is left as the engine computed it, so the quote knows where it
     belongs the moment it is sent off; only the ROW is parked elsewhere.
     NEVER appendRow(blanks) THEN ASK getLastRow() — that is how forty quotes went
     through row 1 of a brand-new Import tab. nextQuoteRow_ works the row out
     from the data that is actually there and refuses one that already holds a
     quote; quoteTabFor_ creates the tab with its header written in place and
     rescues anything stranded in row 1 first. */
  const tabName = tabOverride || d.storageTab || 'No Storage';
  const sh = quoteTabFor_(ss, tabName);
  const ctx = { d: d, sh: sh, rowNum: nextQuoteRow_(sh) };
  sh.getRange(ctx.rowNum, COL.LAST).setValue(d.lastName);
  sh.getRange(ctx.rowNum, COL.FIRST).setValue(d.firstName);
  sh.getRange(ctx.rowNum, COL.QN).setValue(qn);
  sh.getRange(ctx.rowNum, COL.TS).setValue(new Date());
  sh.getRange(ctx.rowNum, COL.UNIT).setValue(d.unit);
  sh.getRange(ctx.rowNum, COL.PHONE).setValue(fmtPhone(d.phone));
  sh.getRange(ctx.rowNum, COL.EMAIL).setValue(d.email);
  sh.getRange(ctx.rowNum, COL.YMM).setValue(d.ymm);
  sh.getRange(ctx.rowNum, COL.DIMS).setValue(d.dims || '');
  sh.getRange(ctx.rowNum, COL.NOTES).setValue(d.notes);
  saveQuoteRow_(ctx, d.status);
  /* HOLD THE AUTOMATIC REMINDER OFF AN IMPORTED QUOTE.
     dailyReminderCheck mails any quote older than REMINDER_AFTER_DAYS that has
     no reminder marker, no payment and an email address — which an imported
     row is, ten days after it is created. That email opens "Your Quest
     Watersports winter quote is waiting", and it would be going, unprompted
     and with nobody's finger on it, to people who never built a quote.

     The marker in the reminder column is what dailyReminderCheck already
     honours, so this needs no change there. adminSendEmail clears it the
     moment a human actually sends this customer something — the same
     write-a-marker, drop-it-on-graduation pattern the lead follow-up uses. */
  sh.getRange(ctx.rowNum, COL.REM).setValue(IMPORT_HOLD_MARK + new Date().toLocaleDateString());

  /* READ IT BACK. "Imported as QW-26-3445" was printed by code that had never
     checked, and staff spent a morning trusting it. The row is on the sheet or
     this did not happen — and the same scan the console will use to find it
     afterwards (from row 2 down, by quote number) is the one that has to find
     it now, so a quote written somewhere nothing can see it still fails. */
  const landedRow = findQuoteRow_(sh, qn);
  if (landedRow !== ctx.rowNum) {
    if (fromConsole) return { ok: 0, error: 'The quote did not land on the "' + tabName + '" tab — ' +
      'nothing has been saved under ' + qn + '. Look it up before trying again.' };
    return { ok: 0, error: 'The import did not land on the "' + tabName + '" tab — ' +
      'nothing has been saved under ' + qn + '. Do not re-import until Chris has looked: ' +
      'run repairImportedRows from the Apps Script editor.' };
  }

  /* Never "IMPORTED …" for a quick quote: bulkImportRepair reconciles every
     line that starts that way against the sheet. */
  if (fromConsole) {
    auditLog_(who.name, 'QUICK QUOTE ' + qn + ' created — ' + d.unit + ', ' + tabName +
      ' row ' + landedRow + ', ' + usd_(Number(d.total || 0)));
    return { ok: 1, quoteNo: qn, tab: tabName, row: landedRow, total: usd_(Number(d.total || 0)),
             msg: 'Saved as ' + qn + ' on ' + tabName + '. No one has been emailed.' };
  }
  auditLog_(who.name, 'IMPORTED ' + qn + ' from "' + (meta.file || '?') + '" — ' +
    d.unit + ', ' + tabName + ' row ' + landedRow + ', ' + usd_(Number(d.total || 0)) +
    (meta.oldTotal ? ' (old sheet said ' + meta.oldTotal + ')' : ''));

  return { ok: 1, quoteNo: qn, tab: tabName, row: landedRow, total: usd_(Number(d.total || 0)),
           msg: 'Imported as ' + qn + ' on ' + tabName + '. No customer has been emailed.' };
}

/* Turn a parsed legacy sheet into engine state.
   ---------------------------------------------------------------------------
   The old menu and the new engine describe the same services, but the engine
   works from what the customer CHOSE rather than from priced lines — which is
   what lets a quote re-price years later. So this converts choices, not money:
   the imported quote is priced fresh at today's rates, and the old total is
   kept only to show alongside it.

   `pick` is the storage key staff chose when the sheet priced several side by
   side. Without it a comparison sheet imports with no storage at all, which is
   correct — better an obviously incomplete quote than a confidently wrong one. */
function legacyToState_(parsed, pick) {
  const q = {};
  (parsed.picked || []).forEach(function (x) { q[x.key] = (q[x.key] || 0) + x.qty; });
  const notes = [], unmapped = [];

  /* Which storage did they take? */
  const STORAGE_MAP_ = { outside: 'outside', insideNT: 'inside', insideT: 'inside',
                         premInsideNT: 'insidePrem', premInsideT: 'insidePrem' };
  let storageKey = null;
  if (pick && q[pick]) storageKey = pick;
  else {
    const found = Object.keys(STORAGE_MAP_).filter(function (k) { return q[k]; });
    if (found.length === 1) storageKey = found[0];
  }

  /* A boat sits on its trailer if the storage line says so, or if it was NOT
     charged blocking — blocking is the "no trailer" line on the old menu, and
     that is the most reliable signal the sheet gives. */
  let hasTrailer = false;
  if (storageKey === 'insideT' || storageKey === 'premInsideT') hasTrailer = true;
  else if (q.rrTrailer) hasTrailer = true;
  else if (storageKey && !q.blocking) hasTrailer = true;

  /* Unit type: boat unless the sheet only ever mentions a jet ski or a cart. */
  const boaty = q.inboardBasic || q.ioBasic || q.outboardBasic || q.inboardFull ||
                q.ioFull || q.outboardFull || q.trans || q.transom;
  const pwcQty = (q.pwcBasic || 0) + (q.pwcFull || 0);
  let unit = 'boat';
  if (!boaty && pwcQty) unit = 'jetski';
  else if (!boaty && !pwcQty && q.golf) unit = 'golf';

  /* Dimensions. The old sheet has one set of boxes whatever the unit is — LOA,
     beam, and length with trailer — but the engine reads a jet ski's size from
     skiLen/skiWid and never looks at the boat fields. Copying the numbers
     across unchanged is what made every jet ski import say "still needs stored
     length & width" and price its storage at nothing, with the measurements
     sitting right there on the sheet in front of you.

     A jet ski is stored and serviced on its trailer, so its stored footprint is
     the trailer length × the width at the widest point — which is exactly what
     the quote page asks for in those two boxes ("tip of the trailer tongue to
     the rearmost point"), and exactly what the old sheet's LWT and beam hold.
     LOA is the hull alone. It stands in when the sheet carries no LWT, and says
     so when it does, because a ski on its trailer takes up more room than its
     hull length. */
  let loa = parsed.loa || 0, beam = parsed.beam || 0, lwt = parsed.lwt || 0;
  let skiLen = 0, skiWid = 0;
  let storage = storageKey ? STORAGE_MAP_[storageKey] : 'none';
  if (unit === 'jetski') {
    skiLen = lwt || loa;
    skiWid = beam;
    if (skiLen && skiWid) {
      notes.push('stored size read as ' + skiLen + ' × ' + skiWid + ' ft from the sheet\'s ' +
        (lwt ? 'length with trailer × beam'
             : 'LOA × beam — the sheet carried no length with trailer, so that is the ' +
               'hull alone, and on its trailer it takes up more room than that') +
        '. Check it against the unit before saving.');
    }
    /* Nothing on a jet ski quote reads the boat boxes and its dimension line
       cannot show them, so leaving them set would put numbers on the row that
       no surface would ever print. */
    loa = 0; beam = 0; lwt = 0;
    hasTrailer = true;          // the quote page forces this too: no trailer, no winter service
    /* Inside, on its trailer, is the only storage a jet ski can be quoted here.
       An old sheet that stored one outside, or in premium inside, has no
       equivalent — and the engine prices a storage choice it does not recognise
       at nothing, silently, which is the whole failure mode this guards. */
    if (storage === 'insidePrem') {
      storage = 'inside';
      unmapped.push('premium inside storage for a jet ski — priced here at the standard ' +
        'inside-on-trailer rate');
    } else if (storage !== 'inside' && storage !== 'none') {
      unmapped.push(storage + ' storage for a jet ski — jet skis are stored inside on their ' +
        'trailers here, so no storage has been carried over');
      storage = 'none';
    }
  }

  const st = {
    unit: unit,
    firstName: '', lastName: '', phone: fmtPhone(parsed.phone || ''), email: parsed.email || '',
    ymm: parsed.ymm || '', notes: parsed.notes || '',
    loa: loa, beam: beam, lwt: lwt,
    skiLen: skiLen, skiWid: skiWid, skiDetail: 0,
    hasTrailer: hasTrailer,
    engines: { inboard: { qty: 0, level: 'basic' }, io: { qty: 0, level: 'basic' },
               outboard: { qty: 0, level: 'basic' }, jet: { qty: 0, level: 'basic' }, pwc: { qty: 0, level: 'basic' } },
    dtTrans: q.trans || 0, dtTransom: q.transom || 0,
    ballast: q.ballast || 0, addlHeads: q.addlHeads || 0,
    waterCold: !!q.waterCold, waterHead: !!q.waterHead, pumpout: !!q.pumpout,
    ac: !!q.ac, genBasic: !!q.genBasic, genFull: !!q.genOil,
    storage: storage,
    retrieval: 'none',
    wrap: !!(q.wrapLabor || q.wrapUpto20 || q.wrapUpto24 || q.wrapMaterials),
    inWater: !!q.wrapInWater,
    powerwash: !!q.powerwash, acidWash: false, lateRetrieval: !!q.lateRetrieval,
    hho: false, slipNo: '', hhoAddr: '', keyLoc: '',
    bottomTouch: false, bottomStrip: false, propRefurb: false,
    extDetail: false, washWax: false, intDetail: false, intWipe: false,
    quoteNo: '', payMode: 'deposit'
  };

  /* Motors. A boat may have several of ONE type and never a mix (CLAUDE.md
     section 4), so if the old sheet lists more than one type say so rather
     than quietly building a boat that cannot exist. */
  const setEngine = function (key, basic, full) {
    const b = q[basic] || 0, f = q[full] || 0;
    if (f) { st.engines[key] = { qty: f, level: 'full' }; if (b) notes.push('both basic and full ' + key + ' winterizing were on the sheet; kept full'); }
    else if (b) st.engines[key] = { qty: b, level: 'basic' };
  };
  setEngine('inboard', 'inboardBasic', 'inboardFull');
  setEngine('io', 'ioBasic', 'ioFull');
  setEngine('outboard', 'outboardBasic', 'outboardFull');
  if (unit === 'jetski') {
    setEngine('pwc', 'pwcBasic', 'pwcFull');
  }
  const active = ['inboard', 'io', 'outboard'].filter(function (k) { return st.engines[k].qty > 0; });
  if (active.length > 1) {
    notes.push('the sheet lists ' + active.length + ' different motor types (' + active.join(', ') +
      '); a boat can only have one type here, so check which is right');
  }

  /* Retrieval. Inside storage includes it; outside charges it separately. */
  if (q.rsrUnder36 || q.rsrOver36) st.retrieval = 'quest';
  else if (q.rrTrailer) st.retrieval = 'custTrailer';

  /* On a COMPARISON sheet the companion lines belong to one option, not both.
     Shrinkwrap and separately-charged retrieval go with OUTSIDE storage; inside
     includes retrieval and rarely wants wrap. Carrying them onto an inside
     import silently inflates it — on the real example by exactly $841, the
     wrap labour and materials. So say so and let staff decide, rather than
     either dropping a line they wanted or keeping one they did not. */
  if (parsed.storageChoice && (st.storage === 'inside' || st.storage === 'insidePrem')) {
    const companions = [];
    if (st.wrap) companions.push('shrinkwrap');
    if (q.rsrUnder36 || q.rsrOver36) companions.push('retrieve, set & relaunch');
    if (companions.length) {
      notes.push('this sheet priced storage options side by side, and ' + companions.join(' and ') +
        ' normally belongs with the OUTSIDE option — inside storage already includes retrieval. ' +
        'They have been carried over; take them off if they were part of the option not taken');
    }
  }

  /* Things the old menu had that the new one prices differently or not at all. */
  if (q.wrapUpto20 || q.wrapUpto24) {
    unmapped.push('a flat-rate shrinkwrap total — the new engine prices wrap per foot, so the ' +
      'figure will differ');
  }
  if (q.golf && unit !== 'golf') unmapped.push('golf cart storage (needs its own quote)');
  if (pwcQty && unit !== 'jetski') unmapped.push(pwcQty + ' jet ski winterization(s) (need their own quote)');
  if (unit === 'jetski') {
    /* The jet ski price list is winterizing, detailing, inside storage and the
       late surcharge — and nothing else. Anything else the old sheet charged
       lands in a field the engine's jet ski branch never reads, so it would
       come out as a quote quietly short by that amount rather than as an error. */
    const dropped = [];
    if (st.wrap || st.inWater) { dropped.push('shrinkwrap'); st.wrap = false; st.inWater = false; }
    if (st.powerwash) { dropped.push('powerwash'); st.powerwash = false; }
    if (dropped.length) {
      unmapped.push(dropped.join(' and ') + ' on a jet ski — not on the jet ski price list here, ' +
        'so it has been left off; add it as a staff line if they still want it');
    }
  }

  return { state: st, notes: notes, unmapped: unmapped, storageKey: storageKey };
}

/* ================= RE-PRICE AT CURRENT RATES =================
 * When the season rates change, existing quotes do NOT follow on their own.
 * A quote only re-prices when the customer reloads and re-saves it, and a
 * quote with a payment on it never re-prices at all — the customer save path
 * is locked so a stale browser tab cannot overwrite a paid invoice.
 *
 * That leaves the sheet holding a mix of old and new prices with no way to
 * tell which is which. This is the staff-side answer: show what every quote
 * would become at today's rates, then write the ones you choose.
 *
 * Rules this obeys:
 *   - Preview writes NOTHING. It prices deep copies and reports.
 *   - The staff journal is replayed, so discounts and priced requests survive.
 *   - Deposits are untouched. Payments are an append-only ledger; the balance
 *     simply moves. Quest's stated position is that last year's numbers were
 *     ball-park and are not honoured on the strength of a deposit.
 *   - A quote whose storage tab would MOVE is reported, never moved. Relocating
 *     somebody is a conversation, and a bulk job is the wrong place for it.
 *   - No customer is emailed. Who gets told, and when, is a separate decision.
 */
function repriceScan_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const out = [];
  ss.getSheets().forEach(function (sh) {
    const tab = sh.getName();
    if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
    /* Leads have no pricing, so they are out. Imported drafts are IN: they were
       priced at whatever rates were live on the day of the import, and the
       season's imports were run under 2025-2026 rates before the 2026-2027
       card existed. Skipping them here left no way at all to move a draft onto
       new rates. They are re-priced where they sit — see `draft` below. */
    if (isStartedTab_(tab)) return;
    const draft = isImportTab_(tab);
    const last = sh.getLastRow();
    if (last < 2) return;
    sh.getRange(2, 1, last - 1, HEADERS.length).getValues().forEach(function (r, i) {
      const qn = String(r[COL.QN - 1] || '');
      if (!qn) return;
      let d = null;
      try { d = JSON.parse(r[COL.PAYLOAD - 1] || ''); } catch (e) {}
      const row = {
        qn: qn, tab: tab, row: i + 2, draft: draft,
        name: [r[COL.LAST - 1], r[COL.FIRST - 1]].filter(Boolean).join(', '),
        unit: String(r[COL.UNIT - 1] || '')
      };
      if (!d) { row.skip = 'no stored quote data'; out.push(row); return; }
      row.d = d;
      const paid = paymentsTotal_(d);
      row.paidNum = paid;
      row.locked = !!(d.payments && d.payments.length);
      const beforeNum = Number(d.total || 0);
      row.beforeNum = beforeNum;
      if (!d.state) {
        row.skip = 'saved before selections were stored — re-price by hand';
        out.push(row); return;
      }
      /* The one locked-in quote. Paid quotes are otherwise in scope on
         purpose — a deposit does not hold a ball-park number — and this is
         not a second category, it is a single customer we agreed a firm
         price with. See FIRM_QUOTE_NO in pricing-engine.js. */
      if (priceIsFirm_(qn, PRICING.ratesLabel)) {
        row.skip = 'price agreed and firm through ' + FIRM_QUOTE_THROUGH + ' — signed and paid';
        out.push(row); return;
      }
      /* Price a COPY. Nothing here may touch the sheet or the live payload. */
      let copy;
      try { copy = JSON.parse(JSON.stringify(d)); }
      catch (e) { row.skip = 'unreadable payload'; out.push(row); return; }
      try {
        const cross = rebuildLinesFromState_(copy);
        if (!cross.rebuilt) { row.skip = cross.reason || 'could not be priced'; out.push(row); return; }
        applyManualOps_(copy);
      } catch (e) { row.skip = 'pricing failed: ' + (e.message || e); out.push(row); return; }
      const afterNum = Number(copy.total || 0);
      row.afterNum = afterNum;
      row.deltaNum = afterNum - beforeNum;
      /* Same total, but priced and dated while rates were estimates. Once the
         rates are final such a quote still carries last season's pay-by date
         and a PDF with the estimate banner on it, and the firm-quote email
         refuses it (firmQuoteBlocker_). Re-pricing it costs nothing and fixes
         all three, so it is offered like a quote whose price moved. */
      row.restamp = !PRICING.provisional && priceStampStale_(d);
      row.newBalanceNum = afterNum - paid;
      /* A draft's row is parked on the Import tab while d.storageTab already
         names where it belongs, so the two always differ and that is not a
         move. It stays parked; only a send releases it (recordEmail_). */
      const toTab = copy.storageTab || tab;
      if (!draft && toTab !== tab) row.wouldMove = toTab;    // reported, never acted on
      out.push(row);
    });
  });
  return out;
}

function repriceRowOut_(x) {
  const o = {
    qn: x.qn, tab: x.tab, name: x.name, unit: x.unit,
    locked: !!x.locked, paid: usd_(x.paidNum || 0),
    before: usd_(x.beforeNum || 0)
  };
  if (x.skip) { o.skip = x.skip; return o; }
  if (x.wouldMove) o.wouldMove = x.wouldMove;
  o.after = usd_(x.afterNum || 0);
  o.deltaNum = Number((x.deltaNum || 0).toFixed(2));
  o.delta = (x.deltaNum >= 0 ? '+' : '−') + usd_(Math.abs(x.deltaNum || 0));
  o.newBalance = (x.newBalanceNum < -0.005)
    ? 'CREDIT ' + usd_(-x.newBalanceNum) : usd_(Math.max(0, x.newBalanceNum || 0));
  o.restamp = !!x.restamp;
  o.changed = Math.abs(x.deltaNum || 0) > 0.005 || o.restamp;
  return o;
}

function adminRepricePreview(token) {
  requireAuth_(token, 'adjust');
  const scan = repriceScan_();
  const rows = scan.map(repriceRowOut_);
  const eligible = scan.filter(function (x) { return !x.skip && !x.wouldMove; });
  const changed = eligible.filter(function (x) { return Math.abs(x.deltaNum || 0) > 0.005 || x.restamp; });
  const net = changed.reduce(function (a, x) { return a + x.deltaNum; }, 0);
  return {
    ok: 1,
    rows: rows,
    total: scan.length,
    eligible: eligible.length,
    changed: changed.length,
    unchanged: eligible.length - changed.length,
    skipped: scan.filter(function (x) { return !!x.skip; }).length,
    moving: scan.filter(function (x) { return !!x.wouldMove; }).length,
    lockedChanged: changed.filter(function (x) { return x.locked; }).length,
    netNum: Number(net.toFixed(2)),
    net: (net >= 0 ? '+' : '−') + usd_(Math.abs(net)),
    season: (typeof SEASON !== 'undefined' && SEASON.seasonLabel) ? SEASON.seasonLabel : ''
  };
}

/* Applied in batches. Regenerating a quote PDF takes seconds, and Apps Script
   stops a call at six minutes — a whole season in one request would time out
   part way through with no record of where it stopped. The console sends the
   quote numbers in chunks and shows progress; `first` triggers the one-time
   spreadsheet snapshot so the whole job can be undone from Drive. */
function adminRepriceApply(token, only, first) {
  const who = requireAuth_(token, 'adjust');
  if (!Array.isArray(only) || !only.length) {
    return { ok: 0, error: 'Nothing selected — tick at least one quote.' };
  }
  let snapshotUrl = '';
  if (first) {
    try { snapshotUrl = snapshotBeforeRestore_().getUrl(); }
    catch (e) { return { ok: 0, error: 'Could not save a backup first, so nothing was changed: ' + (e.message || e) }; }
    auditLog_(who.name, 'RE-PRICE started — snapshot saved: ' + snapshotUrl);
  }

  const scan = repriceScan_();
  const chosen = bulkFilterTargets_(scan.map(function (x) {
    return { d: { quoteNo: x.qn }, x: x };
  }), only).map(function (w) { return w.x; });

  const done = [], failed = [], refused = [];
  chosen.forEach(function (x) {
    if (x.skip) { refused.push(x.qn + ' (' + x.skip + ')'); return; }
    if (x.wouldMove) { refused.push(x.qn + ' (would move to ' + x.wouldMove + ')'); return; }
    try {
      const ctx = findQuoteCtx_(x.qn);
      if (!ctx) throw new Error('row not found');
      const d = ctx.d;
      const beforeNum = Number(d.total || 0);
      const cross = rebuildLinesFromState_(d);
      if (!cross.rebuilt) throw new Error(cross.reason || 'could not be priced');
      applyManualOps_(d);
      /* RE-PRICED MEANS RE-DATED. The prices this quote now carries are this
         season's, so the dates printed beside them have to be too. d.season is
         what the PDF's totals block and fine print read — the pay-by date, the
         date late charges start, the season label — and it was only ever
         written by the customer page. Leaving it alone here is how a quote
         ends up quoting 2026-2027 money against a "balance due by November 15,
         2025" and a service charge starting "Dec 1, 2025".

         This is the one place that overrides pricesValidSentence's habit of
         keeping a quote's original date, and deliberately: that rule exists so
         an OLD quote keeps the terms it was quoted under, which stops being
         the right answer at the moment we re-price it into a new season. */
      d.season = seasonStamp();
      /* If the tab moved between preview and now, stop rather than write a
         quote onto the wrong sheet. */
      const parked = isImportTab_(ctx.sh.getName());
      if (!parked && (d.storageTab || ctx.sh.getName()) !== ctx.sh.getName()) {
        throw new Error('storage location changed — re-price this one by hand');
      }
      /* A draft keeps saying it is an import. saveQuoteRow_ writes the status
         and never the reminder column or the row's tab, so the reminder hold
         and the parking both survive a re-price: nobody is emailed and the
         crew still cannot see it until somebody sends it. */
      saveQuoteRow_(ctx, parked ? 'Imported — re-priced at current rates, not yet sent'
                                : 'Re-priced at current rates — not yet sent');
      const afterNum = Number(d.total || 0);
      auditLog_(who.name, 'RE-PRICED ' + x.qn + ': ' + usd_(beforeNum) + ' → ' + usd_(afterNum) +
        (x.locked ? ' (deposit on file, balance follows)' : ''));
      done.push(x.qn);
    } catch (e) {
      failed.push(x.qn + ' — ' + (e.message || e));
      console.error('Re-price failed for ' + x.qn + ': ' + e);
    }
  });

  return {
    ok: 1, done: done.length, failed: failed, refused: refused,
    snapshotUrl: snapshotUrl,
    msg: 'Re-priced ' + done.length + ' quote(s).' +
      (refused.length ? ' ' + refused.length + ' skipped.' : '') +
      (failed.length ? ' ' + failed.length + ' failed — see the Activity Log.' : '')
  };
}

/* MAY WE PUT HANDS ON THIS UNIT?
   ---------------------------------------------------------------------------
   Chris's rule: a unit is pulled only when the agreement is SIGNED and a
   deposit is IN. A deposit is not a signature and a signature is not a deposit;
   either one alone is a hold, and the two holds are different chases — one
   legal, one financial, usually two different people in the shop.

   THIS LIVES ON THE SERVER because three surfaces now ask the question: the
   staff console, the printed haul-out sheet, and Harbor Haul Out. A copy per
   surface is a liability rule that can go stale on two of them without anybody
   noticing, and the one that goes stale is the one that clears a boat it
   should not have. The clients read the answer; none of them computes it.

   `stamp` is the wording the paper and the screens print, so a hold cannot be
   described two different ways in two places. Chris, Oct 2026: only NEITHER
   says "DO NOT PULL" — a hold names what is missing and nothing more, so the
   words "do not pull" keep meaning the one state nobody may touch. */
function haulAuth_(hasDeposit, hasContract) {
  if (hasContract && hasDeposit) {
    return { state: 'cleared', why: '', label: 'Signed', stamp: '' };
  }
  if (!hasContract && !hasDeposit) {
    return { state: 'blocked', why: 'both', label: 'NO DEPOSIT \u00b7 NO CONTRACT',
             stamp: 'NO DEPOSIT \u00b7 NO CONTRACT \u2014 DO NOT PULL' };
  }
  if (hasContract) {
    /* Signed, nothing paid. The liability is covered; the money is not. */
    return { state: 'hold', why: 'payment', label: 'NO DEPOSIT',
             stamp: 'NO DEPOSIT' };
  }
  return { state: 'hold', why: 'signature', label: 'NO CONTRACT',
           stamp: 'NO SIGNED CONTRACT' };
}

/* `opt.fresh`: Harbor Haul Out's Refresh button. A deliberate tap asks for the
   sheet as it is now, past the cache; opening the app, and the console, take
   the cached copy. */
function adminStorageView(token, opt) {
  const T0 = Date.now();
  requireAuth_(token, 'view');
  const out = storageViewBuild_(opt);
  /* `_t`: what each phase cost, and `reads`: which route the sheet read took
     ('cache' when nothing was read). Harbor Haul Out shows the round trip
     against serverMs after every refresh, so a slow open can be pinned to the
     server or to the signal from the phone itself. */
  out._t = Object.assign({ auth: Date.now() - T0 - (out._t ? out._t.total : 0) }, out._t || {});
  return out;
}
/* The view itself, no session check: adminStorageView is the console's way in
   and diagnoseSpeed() (run from the editor) times the same code. */
function storageViewBuild_(opt) {
  const T0 = Date.now();
  /* The heaviest read in the console — every row of every tab, and the payload
     of each one. Ten minutes of cache, dropped by any write (see the cache
     section above), is the difference between a storage sheet that opens and one
     that times out. */
  /* The cached copy carries the shape it was built with. A deploy that adds a
     field to these rows would otherwise be answered for the next two minutes
     with rows that do not have it -- and the console cannot tell "no deposit"
     from "this row predates the deposit flag", so every quote would read as
     unpaid until the cache aged out. A version that does not match is a miss. */
  const cached = (opt && opt.fresh) ? null : cacheGetBig_('storageView');
  if (cached) {
    try {
      const r = JSON.parse(cached);
      if (r && r.groups && r.v === STORAGE_VIEW_V_) {
        r.cached = 1; r.reads = 'cache'; r._t = { cache: Date.now() - T0, total: Date.now() - T0 };
        return r;
      }
    } catch (e) {}
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const groups = [];
  /* The Import tab is left out of the READ, not just skipped below. Its rows
     never reach this view, and it holds more payloads than every storage tab
     put together (122 drafts against some 30 units, Sep 2026) — so fetching
     it was most of what this call shipped out of Sheets and then threw away,
     on the one read Harbor Haul Out waits on at the harbor. */
  const sheets = ss.getSheets().filter(function (sh) { return !isImportTab_(sh.getName()); });
  /* Every quote tab in one batch (quoteTabGrids_) — this view is dropped by
     every write, so it is rebuilt often, and it was four trips per tab. The
     per-tab reads below are the fallback. */
  const tRead0 = Date.now();
  const grids = quoteTabGrids_(ss, sheets, [[1, COL.DIMS], [COL.PAYLOAD, COL.PAYLOAD]]);
  const tRead = Date.now() - tRead0;
  const where = [];                      // every (quote, tab, row) read, for the row cache
  const notStoring = [];                 // marked not storing this season — kept off every group
  /* The Heritage Harbor list, matched against every row below. Cached, so
     this is one cache read, not a sheet read. Never the reason the view
     fails to open. */
  let hhIdx = null;
  try { hhIdx = hhIndexes_(); } catch (e) { hhIdx = null; }
  sheets.forEach(function (sh, si) {
    if (grids) {
      if (!grids[si]) return;
    } else if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
    /* Not a storage area. The crew must not be shown a boat nobody has agreed
       to store, and the haul-out counts must not include one. IMPORT_TAB. */
    if (isImportTab_(sh.getName())) return;
    const rows = [];
    let head = [], pays = [];
    if (grids) {
      head = grids[si][0].slice(1);
      pays = grids[si][1].slice(1);
    } else {
      const last = sh.getLastRow();
      if (last > 1) {
        /* Two narrow reads instead of one wide one. Everything shown comes from
           columns 1..DIMS, plus the payload for keys, slip and the season-done
           answer — so the itemised services, the customer notes and the link
           columns never leave the sheet. */
        head = sh.getRange(2, 1, last - 1, COL.DIMS).getValues();
        pays = sh.getRange(2, COL.PAYLOAD, last - 1, 1).getValues();
      }
    }
    {
      head.forEach(function (r, i) {
        if (!r[COL.QN - 1]) return;
        where.push({ qn: r[COL.QN - 1], tab: sh.getName(), row: i + 2 });
        const bal = Number(r[COL.BAL - 1] || 0);
        let keys = '', slip = '', trailer = null, done = null, paid = 0, contract = false,
            trailerLoc = '', notes = 0, placementState = '', placementAt = '', alert = '', cnote = '',
            winter = null, season = '', hh = '', ns = false, nsNote = '', noStore = false, tq = [];
        try {
          const pd = JSON.parse(pays[i][0] || '{}');
          /* Deposit and signed contract come off the payload that is already
             being parsed for keys and slip -- no extra column, no second read.
             The console's money/contract filter therefore costs nothing, which
             is the whole bar for adding anything to this call. */
          paid = paymentsTotal_(pd);
          contract = !!pd.contractUrl;
          /* The haul-out sheet needs what the customer actually has, so read
             the EFFECTIVE state — a boat we re-measured or relocated must
             appear on the sheet as it is now, not as they first described it.
             Same for keys and slip: a staff correction has to reach the sheet
             the crew is holding, with the top-level copy as the fallback for
             quotes saved before selections were stored. */
          const st = effectiveState_(pd) || pd.state || null;
          keys = String((st && st.keyLoc !== undefined ? st.keyLoc : pd.keyLoc) || '');
          slip = String((st && st.slipNo !== undefined ? st.slipNo : pd.slipNo) || '');
          trailerLoc = String((st && st.trailerLoc !== undefined ? st.trailerLoc : pd.trailerLoc) || '');
          placementState = placementStateOf_(pd);
          noStore = st ? st.storage === 'none' : false;
          placementAt = String((placementOf_(pd) && placementOf_(pd).at) || '');
          /* Short by construction, so carrying it on every row costs nothing
             and saves the crew opening a unit to find out it was urgent. */
          alert = String((placementAlertOf_(pd) && placementAlertOf_(pd).text) || '');
          /* The COUNT only. The notes themselves are the detail screen's job —
             shipping every note of every quote through the list would put this
             call straight back over the edge the payload column already pushed
             it over once. */
          notes = (pd.placementNotes || pd.yardNotes || []).length;
          /* What the CUSTOMER typed in "Notes / special requests". Until this
             it reached staff only on the PDF, which nobody reads twice. Off
             the payload already parsed — no column read — and capped, so a
             customer who wrote an essay cannot put this call back over the
             edge; the quote card shows the whole thing. */
          cnote = customerNoteOf_(pd).slice(0, CNOTE_LIST_MAX_);
          /* The derived winterization alert — its own field, never folded into
             `alert`. See WINTERIZE_SECS_. */
          winter = winterizeStatusOf_(pd);
          if (st && st.hasTrailer !== undefined) trailer = !!st.hasTrailer;
          done = pd.seasonDone || null;
          /* Which season's card this quote is priced on. d.season is written
             by seasonStamp() on every save, import and re-price, so its label
             moves to the new season exactly when the money does — which is
             what staff need to see during a rollover: who is still on last
             year's rates. Off the payload already parsed; costs nothing. */
          season = String((pd.season && pd.season.label) || '');
          /* On the Heritage Harbor list and not yet settled: 'open'. The slip
             just read above is what settles it without anybody opening the
             quote. Only the state crosses — the matched name and how it
             matched are the quote card's business. */
          const hf = hhFlagOf_(pd, hhIdx, r, slip);
          hh = hf ? hf.state : '';
          ns = notStoringActive_(pd);
          nsNote = ns ? String(pd.notStoring.note || '') : '';
          /* Items to quote, detailing and hull washes — itemsToQuoteOf_. Last,
             so a problem here can never cost the row anything above. */
          tq = itemsToQuoteOf_(pd, st);
        } catch (e) {}
        /* Not storing this season: never a unit to store or pull, never in a
           count — listed apart so the console can still open it. */
        if (ns) {
          notStoring.push({ qn: r[COL.QN - 1], tab: sh.getName(), note: nsNote,
            name: [r[COL.LAST - 1], r[COL.FIRST - 1]].filter(Boolean).join(', '),
            unit: r[COL.UNIT - 1] || '', ymm: r[COL.YMM - 1] || '' });
          return;
        }
        rows.push({ qn: r[COL.QN - 1],
          name: [r[COL.LAST - 1], r[COL.FIRST - 1]].filter(Boolean).join(', '),
          unit: r[COL.UNIT - 1] || '', ymm: r[COL.YMM - 1] || '', dims: r[COL.DIMS - 1] || '',
          status: r[COL.STATUS - 1] || '', keys: keys,
          slip: slip, trailer: trailer, seasonDone: done,
          /* "Has money on it", not "owes nothing": a $500 deposit and a quote
             paid in full are both on the deposit side of that line, and a quote
             with a zero balance because it was never priced is not. */
          deposit: paid > 0.005, paidTxt: paid > 0.005 ? usd_(paid) : '',
          /* Formatted here, like every other phone number in the system — the
             list is a place staff read one off and dial it, and a second format
             is how the one-format rule dies. COL.PHONE is inside the 1..DIMS
             range already being read, so this costs no extra sheet traffic. */
          trailerLoc: trailerLoc, notes: notes, phone: fmtPhone(String(r[COL.PHONE - 1] || '')),
          /* Decided here, once, and read by every client. See haulAuth_. */
          auth: haulAuth_(paid > 0.005, contract),
          /* Which of Harbor Haul Out's three lists this unit is on. */
          placementState: placementState, placementAt: placementAt,
          /* No storage bought: its season ends "picked up", not "stored". */
          noStorage: noStore,
          /* The one thing somebody must know before touching this boat. */
          alert: alert,
          /* Winterization still to be ticked off in the mechanic app, or null. */
          winter: winter,
          /* The Items to Quote list: detailing, quoted-on-request work and hull
             washes on this quote, each with where its price stands. Empty for
             most units. See itemsToQuoteOf_. */
          tq: tq,
          /* Done with Harbor Haul Out: see hhoDone_. The console still lists it. */
          hhoDone: hhoDone_(noStore, placementState, winter),
          /* The customer's own note, trimmed for the list. See customerNoteOf_. */
          cnote: cnote,
          /* Signed agreement on file. Deposit taken and this still false is the
             chase list -- the console tags those rows in red. */
          contract: contract,
          /* Season label of the rates on this quote; '' if it predates the
             stamp. The console compares it to currentSeason (below). */
          season: season,
          /* Heritage Harbor list: '' (on neither list), 'open' (confirm),
             'slip', 'yes', 'no', 'dockwa' or 'notslip'. See hhFlagOf_. */
          hh: hh,
          balance: bal < -0.005 ? 'CREDIT ' + usd_(-bal) : bal > 0.005 ? usd_(bal) : 'Paid' });
      });
    }
    rows.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    /* Flagged here rather than matched on the tab name in the console: a lead
       has no quote yet, so it belongs in neither deposit bucket, and the name
       of the lead tab is this file's business. */
    groups.push({ tab: sh.getName(), count: rows.length, lead: isStartedTab_(sh.getName()), rows: rows });
  });
  // storage areas first, No Storage last
  groups.sort(function (a, b) {
    const w = function (t) { return t === 'No Storage' ? 2 : 1; };
    return w(a.tab) - w(b.tab) || a.tab.localeCompare(b.tab);
  });
  notStoring.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
  const out = { ok: 1, v: STORAGE_VIEW_V_, currentSeason: SEASON.seasonLabel, groups: groups,
                notStoring: notStoring };
  cachePutBig_('storageView', JSON.stringify(out), STORAGE_VIEW_TTL_);
  /* The tap that follows this list is "open one of these": prime the row cache
     for every unit so that lookup is one verified trip, not a scan. Not part
     of what is cached above — the hints have their own, longer life. */
  rememberQuoteRows_(where);
  out.reads = grids ? _gridsRoute_ : 'scan';
  out._t = { read: tRead, rows: Date.now() - tRead0 - tRead, total: Date.now() - T0 };
  return out;
}

/* RECEIVABLES — the money side of the season, on one screen.
   ---------------------------------------------------------------------------
   Chris, Oct 2026: "a receivables tab on the admin page so that I can look at
   the most recent transactions recorded and also see customers by payment
   status."

   Two lists out of ONE read, the same read the storage view makes (every
   quote tab in one batch, columns 1..TOTAL plus the payload):

   - `tx`: every payment and refund in every quote's ledger, newest first.
     The ledger is d.payments — append-only, refunds are negative entries
     (docs/ref/DATA-AND-MONEY.md § Signed balances) — so this list is simply
     those entries laid end to end. Payments recorded since Oct 2026 carry
     `at` (when) and `by` (who); older ones have only the `date` string the
     PDF prints, so they sort by that day and show no time or name.
   - `customers`: one row per quote with its bucket — unpaid, partial, paid,
     credit, or notstoring. The balance is the payload's total − paid, the
     same signed figure writeMoneyCols_ puts in the Balance column, never
     clamped: a credit is a credit.

   What is deliberately NOT here, and why:
   - The Import and lead tabs (isOffstageTab_). A draft owes nothing and a lead
     has no quote — the same rule the 1st/15th balance report follows.
   - A quote with no total and no payment. There is nothing to receive on it;
     it is counted (`unpriced`) so the numbers still add up, not listed.
   - Not-storing quotes are listed in their own bucket and kept out of the
     outstanding total, because they owe nothing for a season they are
     skipping — but money already taken on one is still money taken, so its
     payments stay in `tx` and in `collected`.
   - Outstanding is every balance owed on Unpaid and Partly paid. From Nov
     2026 it counted only COMMITTED quotes (a deposit or a signed contract),
     while the Unpaid list still held customers who had not said yes. Chris,
     Dec 2026, once he had bulk-marked those not storing: "now that I've
     cleaned it up, Outstanding should include the ones left in unpaid." So
     the not-storing mark is now the one thing that keeps a priced quote out
     of Outstanding. `committed` stays on each row and `totals.uncommitted`
     (the part of Outstanding with no deposit and no contract) is still sent,
     for the Unpaid heading's breakdown — it is not subtracted from anything.

   Read-only, on CONSOLE_GET_FNS_, cached like the storage view and dropped by
   the same writes (invalidateStorageView_). `opt.fresh` skips the cache. */
const RECEIVABLES_V_ = 4;   // 3: `place` on each customer; 4: outstanding = every owing quote again
const RECEIVABLES_TX_MAX_ = 400;   // newest first; the count says how many more exist

function adminReceivables(token, opt) {
  requireAuth_(token, 'view');
  return receivablesBuild_(opt);
}

/* When a ledger entry happened, as a number to sort by. `at` is exact; the
   older `date` is the script's toLocaleDateString() (M/D/YYYY), which V8
   parses as that day's midnight. Unreadable → 0, so it sorts last rather
   than throwing. */
function paymentWhen_(p) {
  const t1 = p && p.at ? Date.parse(p.at) : NaN;
  if (isFinite(t1)) return t1;
  const t2 = p && p.date ? Date.parse(String(p.date)) : NaN;
  return isFinite(t2) ? t2 : 0;
}

function receivablesBuild_(opt) {
  const T0 = Date.now();
  const cached = (opt && opt.fresh) ? null : cacheGetBig_('receivables');
  if (cached) {
    try {
      const r = JSON.parse(cached);
      if (r && r.customers && r.v === RECEIVABLES_V_) { r.cached = 1; r.reads = 'cache'; return r; }
    } catch (e) {}
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets().filter(function (sh) { return !isOffstageTab_(sh.getName()); });
  const grids = quoteTabGrids_(ss, sheets, [[1, COL.TOTAL], [COL.PAYLOAD, COL.PAYLOAD]]);
  const customers = [], tx = [];
  const where = [];   // (quote, tab, row) for the row cache — see below
  let unpriced = 0;
  sheets.forEach(function (sh, si) {
    let head = [], pays = [];
    if (grids) {
      if (!grids[si]) return;
      head = grids[si][0].slice(1);
      pays = grids[si][1].slice(1);
    } else {
      if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
      const last = sh.getLastRow();
      if (last < 2) return;
      head = sh.getRange(2, 1, last - 1, COL.TOTAL).getValues();
      pays = sh.getRange(2, COL.PAYLOAD, last - 1, 1).getValues();
    }
    head.forEach(function (r, i) {
      const qn = r[COL.QN - 1];
      if (!qn) return;
      where.push({ qn: qn, tab: sh.getName(), row: i + 2 });
      let pd = null;
      try { pd = JSON.parse(pays[i][0] || 'null'); } catch (e) { pd = null; }
      const name = [r[COL.LAST - 1], r[COL.FIRST - 1]].filter(Boolean).join(', ');
      const unit = String(r[COL.UNIT - 1] || '');
      /* The payload is the truth; the columns are the fallback for a row
         whose payload will not parse, so it is still listed, not lost. */
      const ledger = (pd && pd.payments) || [];
      const total = pd ? Number(pd.total || 0) : Number(r[COL.TOTAL - 1] || 0);
      const paid = pd ? paymentsTotal_(pd) : Number(r[COL.TOTAL - 1] || 0) - Number(r[COL.BAL - 1] || 0);
      const bal = total - paid;
      let lastWhen = 0, lastPay = null;
      ledger.forEach(function (p, k) {
        const when = paymentWhen_(p);
        if (!lastPay || when >= lastWhen) { lastWhen = when; lastPay = p; }
        tx.push({ qn: qn, name: name, unit: unit, amt: Number(p.amt || 0),
                  method: String(p.method || ''), date: String(p.date || ''),
                  at: String(p.at || ''), by: String(p.by || ''), when: when, k: k });
      });
      const ns = !!(pd && notStoringActive_(pd));
      if (!ns && Math.abs(total) <= 0.005 && !ledger.length) { unpriced++; return; }
      const bucket = ns ? 'notstoring'
                   : bal < -0.005 ? 'credit'
                   : bal <= 0.005 ? 'paid'
                   : paid > 0.005 ? 'partial' : 'unpaid';
      customers.push({ qn: qn, name: name, unit: unit, ymm: String(r[COL.YMM - 1] || ''),
        tab: sh.getName(), status: String(r[COL.STATUS - 1] || ''),
        phone: fmtPhone(String(r[COL.PHONE - 1] || '')), email: String(r[COL.EMAIL - 1] || ''),
        total: total, paid: paid, bal: bal, bucket: bucket,
        contract: !!(pd && pd.contractUrl),
        /* Where the unit is in the season (placementStateOf_): 'pulled',
           'dropped', 'stored', 'pickedup' or ''. Chris, Dec 2026: the Unpaid
           list flags a unit that is already here, and one with a contract, so
           nobody bulk-marks a boat sitting in the building as not storing. */
        place: pd ? placementStateOf_(pd) : '',
        placeAt: pd ? String((placementOf_(pd) && placementOf_(pd).at) || '') : '',
        committed: paid > 0.005 || !!(pd && pd.contractUrl), payCount: ledger.length,
        lastDate: lastPay ? String(lastPay.date || '') : '', lastAt: lastPay ? String(lastPay.at || '') : '',
        lastWhen: lastWhen });
    });
  });
  /* Newest first. Two entries on the same day with no time (the older ones)
     fall back to ledger order, so a quote's same-day refund sorts above the
     payment it refunds, as it would with times on both. */
  tx.sort(function (a, b) { return b.when - a.when || b.k - a.k; });
  customers.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
  const sum = function (list, f) { return list.reduce(function (n, x) { return n + f(x); }, 0); };
  const owing = customers.filter(function (c) { return c.bucket === 'unpaid' || c.bucket === 'partial'; });
  const isOut = function (c) { return !c.committed; };
  const credits = customers.filter(function (c) { return c.bucket === 'credit'; });
  const out = { ok: 1, v: RECEIVABLES_V_, builtAt: new Date().toISOString(),
    totals: {
      billed: sum(customers.filter(function (c) { return c.bucket !== 'notstoring'; }), function (c) { return c.total; }),
      collected: sum(tx, function (t) { return t.amt; }),
      outstanding: sum(owing, function (c) { return c.bal; }),
      uncommitted: sum(owing.filter(isOut), function (c) { return c.bal; }),
      credit: sum(credits, function (c) { return -c.bal; })
    },
    unpriced: unpriced, txCount: tx.length,
    tx: tx.slice(0, RECEIVABLES_TX_MAX_).map(function (t) { delete t.k; return t; }),
    customers: customers };
  cachePutBig_('receivables', JSON.stringify(out), STORAGE_VIEW_TTL_);
  /* The Unpaid list's bulk "not storing" writes to every ticked quote: prime
     the row cache so each of those finds its row in one verified trip. */
  rememberQuoteRows_(where);
  out.reads = grids ? _gridsRoute_ : 'scan';
  out._t = { total: Date.now() - T0 };
  return out;
}

/* POSSIBLE DUPLICATES — a review list, never a delete.
   ---------------------------------------------------------------------------
   Chris, Nov 2026: "flag potential duplicate quotes. Do not delete the
   duplicates automatically but create a list of them to be reviewed. Keep the
   one that has a deposit; if no deposit keep the one that was edited most
   recently. Same customer name but different units are not duplicates."

   Duplicates arrive three ways, and the first run over the live sheet (Nov
   2026) found all three: an Import-tab draft left behind after the same quote
   was sent from its real tab, the same old-sheet file imported twice, and an
   unfinished lead (Quote Started) for a boat that was then quoted properly.

   SAME CUSTOMER: same last name (spaces and punctuation ignored, so "Van Dyke"
   is "VanDyke", and a name split across the wrong boxes still meets itself --
   dupSameSurname_) AND the same first name, email or phone. Surname alone would
   merge spouses and relatives -- Gail and Larry share one, with two units.

   SAME UNIT (dupUnitSame_): same kind (jet ski / PWC / waverunner are one
   kind), and then the descriptions must not CONTRADICT and must AGREE:
     - contradict: two different model years (a 2019 and a 2022 VX Cruiser
       are two skis), a different unit number ("#2", "Tandem Trailer 1/3" vs
       "2/3" -- staff number a customer's second unit exactly this way), or
       lengths more than DUP_LEN_SLACK_FT_ apart.
     - agree: a shared make/model word (spelling slips allowed: "Chaparrel"
       is "Chaparral"), or, when neither says a make, identical dimensions.
   A pair that agrees on everything is `high`; one that only shares a word or
   two is `medium` -- still listed, worded as a maybe.

   WHICH ONE TO KEEP, in this order (dupKeeper_):
     1. One with money on it (Paid column > 0). Two with money: both are real
        and the group says so -- that is a refund conversation, not a tidy-up.
     2. A quote on a real tab over a draft on the Import or lead tab. Chris's
        rule is "most recently edited", but on the first run every Import
        draft carried a NEWER date than the quote actually sent to the
        customer -- the Nov 5 re-price touched the drafts and nothing else.
        Keeping the draft would have listed the quote the customer holds (one
        of them signed) for deletion. A draft is never the quote of record.
     3. The most recently edited: the payload's `ts`, which every save
        stamps; the Timestamp column when the payload will not parse.
   The reason is sent with every pick, so the screen can say WHY.

   Read-only, on CONSOLE_GET_FNS_, no cache: it runs when somebody asks, and a
   stale copy of a list whose whole point is "what is still there" is worse
   than a few seconds' wait. Nothing here writes, deletes or emails; deleting
   one is still `Delete this quote` on the quote, admin-only, archived first.
   Deleted Quotes is left out by the header probe (its column 3 says
   'Quote # (deleted)'). tools/check-duplicates.js runs it over a fake sheet. */
const DUP_LEN_SLACK_FT_ = 4;
/* Words that say what KIND of thing it is, not which one. A description made
   only of these ("Jetski", "Golf Cart") names no make, so dimensions decide. */
const DUP_GENERIC_ = ['boat', 'boats', 'jet', 'ski', 'skis', 'jetski', 'jetskis', 'pwc', 'golf', 'cart',
  'carts', 'ebike', 'bike', 'e', 'trailer', 'tandem', 'the', 'and', 'with', 'a', 'of', 'my', 'new', 'old',
  'unit', 'none', 'na', 'n', 'tbd', 'unknown', 'stored', 'no'];

function adminDuplicates(token) {
  requireAuth_(token, 'view');
  return duplicatesBuild_();
}

function dupNorm_(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
function dupKind_(unit) {
  const u = dupNorm_(unit);
  if (/jet|ski|pwc|wave|seadoo/.test(u)) return 'jetski';
  if (/golf/.test(u)) return 'golfcart';
  if (/bike/.test(u)) return 'ebike';
  return u || 'boat';
}
/* Four-digit model years only. "99 Cruisers" could be a year or a model
   number, and a wrong guess here splits a real duplicate in two. */
function dupYears_(s) {
  const m = String(s || '').match(/\b(19[5-9]\d|20[0-4]\d)\b/g) || [];
  return m.filter(function (y, i) { return m.indexOf(y) === i; });
}
/* "#2", "No. 2", "unit 2", "1/3", "2 of 3", "second": the ways staff number a
   customer's second unit. '' when the description carries none. */
function dupOrdinal_(s) {
  const t = String(s || '').toLowerCase();
  let m = t.match(/\b(\d+)\s*(?:\/|of)\s*\d+\b/);
  if (m) return m[1];
  m = t.match(/(?:#|\bno\.?\s*|\bunit\s+|\bnumber\s+)(\d+)\b/);
  if (m) return m[1];
  if (/\bsecond\b|\b2nd\b/.test(t)) return '2';
  if (/\bthird\b|\b3rd\b/.test(t)) return '3';
  return '';
}
function dupWords_(s) {
  const years = dupYears_(s);
  return String(s || '').toLowerCase()
    .replace(/\(?\b\d+\s*(?:\/|of)\s*\d+\b\)?/g, ' ').replace(/#\s*\d+/g, ' ')
    .replace(/(\d)'(\s*\d+")?/g, '$1 ').split(/[^a-z0-9]+/)
    .filter(function (w) { return w && DUP_GENERIC_.indexOf(w) < 0 && years.indexOf(w) < 0 && !/^\d{1,2}$/.test(w); });
}
/* Two words for the same thing: equal, one a prefix of the other ("waverunner"
   / "waverunners", "21" / "21ssi"), or one typo apart in a word of five
   letters or more ("chaparrel" / "chaparral"). */
function dupWordSame_(a, b) {
  if (a === b) return true;
  const s = a.length < b.length ? a : b, l = a.length < b.length ? b : a;
  if (s.length >= 3 && l.indexOf(s) === 0) return true;
  if (s.length < 5 || l.length - s.length > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < s.length && j < l.length) {
    if (s[i] === l[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (s.length === l.length) { i++; j++; } else j++;
  }
  return edits + (l.length - j) + (s.length - i) <= 1;
}
/* The longest length the dimensions give (LOA / LWT / stored L), in feet. */
function dupLength_(dims) {
  let best = 0;
  String(dims || '').replace(/\b(?:LOA|LWT|stored L|L)\s*(\d+(?:\.\d+)?)'\s*(?:(\d+)")?/g, function (m0, ft, inch) {
    const v = Number(ft) + (inch ? Number(inch) / 12 : 0);
    if (v > best) best = v;
    return m0;
  });
  return best;
}
/* `''` = different units; otherwise 'high' or 'medium'. */
function dupUnitSame_(a, b) {
  if (dupKind_(a.unit) !== dupKind_(b.unit)) return '';
  const ya = dupYears_(a.ymm), yb = dupYears_(b.ymm);
  if (ya.length && yb.length && !ya.some(function (y) { return yb.indexOf(y) >= 0; })) return '';
  if (dupOrdinal_(a.ymm) !== dupOrdinal_(b.ymm)) return '';
  const la = dupLength_(a.dims), lb = dupLength_(b.dims);
  if (la && lb && Math.abs(la - lb) > DUP_LEN_SLACK_FT_) return '';
  const wa = dupWords_(a.ymm), wb = dupWords_(b.ymm);
  const sameDims = !!dupNorm_(a.dims) && dupNorm_(a.dims) === dupNorm_(b.dims);
  if (!wa.length || !wb.length) {
    /* No make on at least one side: the only evidence left is the size. */
    if (sameDims) return (!wa.length && !wb.length) ? 'high' : 'medium';
    if (!wa.length && !wb.length && !dupNorm_(a.dims) && !dupNorm_(b.dims)) return 'medium';
    return '';
  }
  const hit = function (w, list) { return list.some(function (x) { return dupWordSame_(w, x); }); };
  const shared = wa.filter(function (w) { return hit(w, wb); }).length;
  if (!shared) return '';
  const all = wa.every(function (w) { return hit(w, wb); }) && wb.every(function (w) { return hit(w, wa); });
  return all && (sameDims || !dupNorm_(a.dims) || !dupNorm_(b.dims)) && ya.join() === yb.join() ? 'high' : 'medium';
}
/* The surname test forgives a name typed across the wrong box: "Chris Van" /
   "Dyke" is the same man as "Christopher" / "VanDyke" -- the full name of one
   ends with the other's surname. That is the only looseness; the first name,
   email or phone must still agree. */
function dupSameSurname_(a, b) {
  if (!a.lastKey || !b.lastKey) return false;
  if (a.lastKey === b.lastKey) return true;
  const ends = function (x, y) { return y.lastKey.length >= 4 && (x.firstKey + x.lastKey).slice(-y.lastKey.length) === y.lastKey &&
    (x.firstKey + x.lastKey).length > y.lastKey.length && x.lastKey.length < y.lastKey.length; };
  return ends(a, b) || ends(b, a);
}
function dupSameCustomer_(a, b) {
  if (!dupSameSurname_(a, b)) return false;
  if (a.firstKey && a.firstKey === b.firstKey) return true;
  if (a.email && a.email === b.email) return true;
  return !!(a.phone && a.phone.length >= 7 && a.phone === b.phone);
}
function dupEditedAt_(pd, tsCell) {
  const t1 = pd && pd.ts ? Date.parse(pd.ts) : NaN;
  if (isFinite(t1)) return t1;
  const t2 = tsCell instanceof Date ? tsCell.getTime() : Date.parse(String(tsCell || ''));
  return isFinite(t2) ? t2 : 0;
}
/* Pick the one to keep; the rest are the review list. */
function dupKeeper_(list) {
  const paid = list.filter(function (q) { return q.paid > 0.005; });
  const live = list.filter(function (q) { return !q.draft; });
  const newest = function (xs) { return xs.slice().sort(function (a, b) { return b.editedAt - a.editedAt; })[0]; };
  if (paid.length === 1) return { keep: paid[0], why: 'deposit', note: '' };
  if (paid.length > 1) return { keep: newest(paid), why: 'deposit',
    note: 'More than one of these has money on it — check which payment belongs where before removing anything.' };
  if (live.length && live.length < list.length) {
    const k = newest(live);
    return { keep: k, why: 'live', note: '' };
  }
  return { keep: newest(list), why: 'recent', note: '' };
}

function duplicatesBuild_() {
  const T0 = Date.now();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  const grids = quoteTabGrids_(ss, sheets, [[1, COL.DIMS], [COL.PAYLOAD, COL.PAID]]);
  const quotes = [];
  sheets.forEach(function (sh, si) {
    let head = [], tail = [];
    if (grids) {
      if (!grids[si]) return;
      head = grids[si][0].slice(1);
      tail = grids[si][1].slice(1);
    } else {
      if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
      const last = sh.getLastRow();
      if (last < 2) return;
      head = sh.getRange(2, 1, last - 1, COL.DIMS).getValues();
      tail = sh.getRange(2, COL.PAYLOAD, last - 1, 2).getValues();
    }
    const tabName = sh.getName();
    head.forEach(function (r, i) {
      const qn = String(r[COL.QN - 1] || '').trim();
      if (!qn) return;
      const t = tail[i] || [];
      let pd = null;
      try { pd = JSON.parse(t[0] || 'null'); } catch (e) { pd = null; }
      const paid = pd ? paymentsTotal_(pd) : Number(t[1] || 0);
      quotes.push({
        qn: qn, tab: tabName, draft: isOffstageTab_(tabName),
        name: [r[COL.FIRST - 1], r[COL.LAST - 1]].map(function (x) { return String(x || '').trim(); }).filter(Boolean).join(' '),
        lastKey: dupNorm_(r[COL.LAST - 1]), firstKey: dupNorm_(r[COL.FIRST - 1]),
        email: String(r[COL.EMAIL - 1] || '').trim().toLowerCase(),
        phone: String(r[COL.PHONE - 1] || '').replace(/\D/g, '').slice(-10),
        unit: String(r[COL.UNIT - 1] || ''), ymm: String(r[COL.YMM - 1] || ''), dims: String(r[COL.DIMS - 1] || ''),
        status: String(r[COL.STATUS - 1] || ''),
        total: pd ? Number(pd.total || 0) : 0, paid: paid,
        contract: !!(pd && pd.contractUrl), emails: (pd && pd.emailLog && pd.emailLog.length) || 0,
        editedAt: dupEditedAt_(pd, r[COL.TS - 1])
      });
    });
  });
  /* Every same-customer, same-unit pair, joined into groups. A quote copied
     to a second tab mid-relocation shares its number: one quote, not two. */
  const parent = quotes.map(function (q, i) { return i; });
  const find = function (i) { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const edges = [];
  for (let i = 0; i < quotes.length; i++) {
    for (let j = i + 1; j < quotes.length; j++) {
      const a = quotes[i], b = quotes[j];
      if (a.qn === b.qn || !dupSameCustomer_(a, b)) continue;
      const c = dupUnitSame_(a, b);
      if (!c) continue;
      edges.push({ i: i, c: c });
      parent[find(i)] = find(j);
    }
  }
  const byRoot = {}, conf = {};
  quotes.forEach(function (q, i) { (byRoot[find(i)] = byRoot[find(i)] || []).push(q); });
  /* One maybe in a group makes the whole group a maybe. */
  edges.forEach(function (e) { const r = find(e.i); if (conf[r] !== 'medium') conf[r] = e.c; });
  const card = function (q) {
    return { qn: q.qn, tab: q.tab, draft: q.draft, name: q.name, unit: q.unit, ymm: q.ymm, dims: q.dims,
      status: q.status, total: q.total, paid: q.paid, contract: q.contract, emails: q.emails,
      editedAt: q.editedAt ? new Date(q.editedAt).toISOString() : '' };
  };
  const groups = [];
  Object.keys(byRoot).forEach(function (k) {
    const list = byRoot[k];
    const seen = {};
    const uniq = list.filter(function (q) { if (seen[q.qn]) return false; seen[q.qn] = 1; return true; });
    if (uniq.length < 2) return;
    const pick = dupKeeper_(uniq);
    groups.push({ name: pick.keep.name, unit: pick.keep.unit, ymm: pick.keep.ymm,
      confidence: conf[k] || 'high', why: pick.why, note: pick.note,
      keep: card(pick.keep),
      review: uniq.filter(function (q) { return q !== pick.keep; })
        .sort(function (a, b) { return b.editedAt - a.editedAt; }).map(card) });
  });
  groups.sort(function (a, b) {
    return (a.confidence === b.confidence ? 0 : a.confidence === 'high' ? -1 : 1) ||
      String(a.name).localeCompare(String(b.name));
  });
  return { ok: 1, builtAt: new Date().toISOString(), scanned: quotes.length, groups: groups,
    reviewCount: groups.reduce(function (n, g) { return n + g.review.length; }, 0),
    reads: grids ? _gridsRoute_ : 'scan', _t: { total: Date.now() - T0 } };
}

/* THE CUSTOMER'S NOTE — "Notes / special requests" on the quote page.
   ---------------------------------------------------------------------------
   d.notes, typed by the customer (or carried over from an old sheet by the
   importer, which reads it into state.notes). Not the staff note, which is
   staff-only and never leaves the console; this one the customer wrote and has
   already seen on their own PDF, so showing it to any staff member is safe. */
const CNOTE_LIST_MAX_ = 160;
function customerNoteOf_(d) {
  if (!d) return '';
  const v = (d.notes !== undefined && d.notes !== null && String(d.notes).trim() !== '')
    ? d.notes : (d.state && d.state.notes);
  return String(v || '').trim();
}

/* THE SERVICE TRACKER'S FEED — the work waiting on units that are here.
   ---------------------------------------------------------------------------
   Chris, Sep 2026: "have the service tracker pull winterize jobs from the
   winter system when boats are marked as either pulled or dropped off, so the
   mechanics can see what needs to be winterized or any other jobs that need
   to be completed before storage."

   So the mechanic app (QuestWS/servicetracker) asks here for every unit on
   Harbor Haul Out's **To store** list — placement 'pulled' or 'dropped', the
   same two states PLACEMENT_STATES_ files under 'store' — and gets back what
   the quote says is to be done to it. Nothing else crosses.

   What decides each piece:

   - ONE DIRECTION. This answers; it never writes, and nothing the service
     tracker does changes a quote. What a mechanic ticks off lives over there.
     A read that can write is a read that can re-price a quote by accident.
   - A SHARED KEY, NOT A STAFF PIN. There is no person on the other end to
     sign in: it is one Apps Script asking another. `TRACKER_KEY` in this
     script's properties and `WINTER_KEY` in the tracker's hold the same long
     random string, and neither repo holds it (both are public). No key set
     here means the feed answers nobody — the safe default for a fresh copy.
   - THE WORK, NOT THE MONEY. Labels only. No amount, no balance, no deposit,
     no contract, no phone or email: a mechanic needs to know that the boat
     wants a full-service winterization and a shrinkwrap, not what it cost.
     Storage, Retrieval, Misc, Discounts and Adjustments are left out — they
     are not work anybody does to the unit before it goes into a spot.
   - THE ALERT AND THE CUSTOMER'S NOTE DO CROSS. Both are staff-facing
     already (Harbor Haul Out shows them on the row), both are about the unit
     in front of the mechanic, and "owner says don't touch the canvas" is the
     one thing somebody about to wrap it must know. Neither reaches a customer
     from the tracker: its mechanic app is behind a sign-in.
   - OPEN QUOTE REQUESTS CROSS, MARKED. "Impeller change — quote to follow"
     is still work the customer asked for; the mechanic sees it flagged as
     not yet priced, which is also a nudge to get it priced. */
const TRACKER_SKIP_SECS_ = { 'Storage': 1, 'Retrieval': 1, 'Misc': 1, 'Discounts': 1, 'Adjustments': 1 };
const TRACKER_FEED_V_ = 1;

/* WINTERIZATION PENDING — the second alert, and deliberately not the first.
   ---------------------------------------------------------------------------
   Chris, Sep 2026: "add an alert in the Harbor Haul Out app for boats that are
   pending winterization. Winterizes will need to be marked off in the mechanic
   app and then will clear that alert. Please make it separate from the
   existing alert banner so that existing alerts do not get lost."

   So it is DERIVED, never typed: a unit that is here (pulled, dropped off or
   stored) and whose quote carries winterization work not yet ticked off in the
   service tracker's mechanic app. Nobody sets it and nobody clears it by hand;
   the last tick clears it. It is its own field (`winter` on the storage row and
   on adminLookup), drawn in its own strip, and never touches d.placementAlert —
   "no keys, do not tow" must not be buried under, or overwritten by, a
   reminder that the engine still needs antifreeze.

   Which lines are winterization: the engines (Winterization, Engine
   winterization), the drive train and the water systems — everything that
   freezes and cracks. Shrinkwrap, washing and detailing are before-storage
   work too, and they are on the mechanic's list, but a boat stored without a
   wash is not a boat with a cracked block in March.

   The ticks arrive from the tracker (trackerSetTicks_) and live on the payload
   as d.winterWork = { done: [{label, by, at}], at } — payload only, like
   d.placement: no status, no re-price, no PDF. Carried across a customer save
   for the same reason placement is. A still-in-the-water unit has no alert:
   nobody can winterize a boat that is not here yet. */
const WINTERIZE_SECS_ = { 'Winterization': 1, 'Engine winterization': 1, 'Drive train': 1, 'Water systems': 1 };
const WINTERIZE_STATES_ = { 'pulled': 1, 'dropped': 1, 'stored': 1 };

function winterDoneOf_(d) {
  const out = {};
  ((d && d.winterWork && d.winterWork.done) || []).forEach(function (t) {
    if (t && t.label) out[String(t.label)] = t;
  });
  return out;
}

/* {total, pending:[labels]} for a unit that is here with winterization on its
   quote; null when there is nothing to say. */
function winterizeStatusOf_(d) {
  if (!WINTERIZE_STATES_[placementStateOf_(d)]) return null;
  const items = trackerWorkOf_(d).filter(function (w) { return w.winterize; });
  if (!items.length) return null;
  const done = winterDoneOf_(d);
  return { total: items.length,
           pending: items.filter(function (w) { return !done[w.label]; }).map(function (w) { return w.label; }) };
}

/* ITEMS TO QUOTE — detailing, quoted-on-request work and hull washes.
   ---------------------------------------------------------------------------
   Chris, Oct 31 2026: a list of every quote with items to be quoted, "also
   include ones with details that have already been quoted like jetski
   details". Built that day by hand from a sheet export; Nov 4 2026: "I need a
   list of all power washes and acid washes … included with the detail quotes
   list. They also need to be visible in Harbor Haul Out", and the same list
   must come out the same every time it is printed.

   So the rule lives here, once, and rides the storage view row (`tq`). The
   console prints "Items to Quote as of <date>" from it and Harbor Haul Out
   shows it on the row and the opened unit. Neither decides anything.

   One entry per item, {l: label, s: state, a: amount or null, w: 1 if a hull
   wash}. States:
     'open'   — asked for and still waiting on a price (in quotesRequested)
     'quoted' — has a price on the quote (staff-priced request the customer
                accepted, jetski detail, powerwash, acid wash)
     'awaiting' — staff priced it; the customer has not answered (amount set)
     'call'   — the customer asked us to call them about it (amount set)
     'declined' — the customer said no (amount set)
     'asked'  — ticked on the quote but neither open nor priced (an edit took
                its line off by hand). Listed so somebody looks, not dropped.
     'dims'   — a wash is on, but no line yet because the LOA/beam is missing.
   Read off the EFFECTIVE state, so a service staff took off in the console is
   not on the list and one they added is. Payload already parsed — no read. */
const TQ_WASH_RE_ = /^(Powerwash hull|Acid wash hull)/;
function itemsToQuoteOf_(d, st) {
  st = st || (d && d.state) || {};
  const lines = (d && d.lines) || [];
  const open = String((d && d.quotesRequested) || '').split('; ').filter(function (x) { return x; });
  const priced = (d && d.manual && d.manual.priced) || [];
  const out = [];
  const lineFor = function (label) {
    return lines.filter(function (l) { return String(l.label || '') === label; })[0] || null;
  };
  QUOTE_ITEMS.forEach(function (q) {
    const key = q[0], label = q[1];
    const pr = priced.filter(function (p) { return p && p.rqLabel === label; })[0];
    /* Quoted, and waiting on the customer's answer (or ours, for a call). */
    if (pr && !offerOnQuote(pr)) {
      out.push({ l: label, s: { pending: 'awaiting', call: 'call', declined: 'declined' }[offerStatus(pr)], a: Number(pr.amt) || 0 });
      return;
    }
    const ln = pr ? lineFor(pr.label) : null;
    if (ln) { out.push({ l: label, s: 'quoted', a: Number(ln.amt) || 0 }); return; }
    if (open.indexOf(label) !== -1) { out.push({ l: label, s: 'open', a: null }); return; }
    if (st[key]) out.push({ l: label, s: 'asked', a: null });
  });
  /* Priced lines that are not requests: the jetski detail and the two washes. */
  lines.forEach(function (l) {
    const lab = String(l.label || '');
    const wash = TQ_WASH_RE_.test(lab);
    if (!wash && l.sec !== 'Detailing') return;
    out.push({ l: lab, s: 'quoted', a: Number(l.amt) || 0, w: wash ? 1 : 0 });
  });
  /* A wash is ticked but cannot price yet (no LOA, or no beam for acid). */
  const hasLine = function (re) { return lines.some(function (l) { return re.test(String(l.label || '')); }); };
  if (st.acidWash && !hasLine(/^Acid wash hull/)) out.push({ l: 'Acid wash hull', s: 'dims', a: null, w: 1 });
  else if (st.powerwash && !st.acidWash && !hasLine(/^Powerwash hull/)) out.push({ l: 'Powerwash hull', s: 'dims', a: null, w: 1 });
  return out;
}

/* The service tracker's ticks, for one quote or many: {qn: [{label, by, at}]}.
   Each list is the WHOLE state for that quote, so sending it twice changes
   nothing and an item un-ticked over there is un-ticked here. One read of every
   quote tab finds the ones that actually differ; only those are re-read and
   written, each immediately after its own fresh read, the same window every
   console write has. */
const TRACKER_TICKS_MAX_ = 300;
function trackerSetTicks_(ticks) {
  const want = {};
  Object.keys(ticks || {}).slice(0, TRACKER_TICKS_MAX_).forEach(function (qn) {
    const list = (Array.isArray(ticks[qn]) ? ticks[qn] : []).map(function (t) {
      return { label: String((t && t.label) || '').trim().slice(0, 200),
               by: String((t && t.by) || '').slice(0, 80), at: String((t && t.at) || '').slice(0, 40) };
    }).filter(function (t) { return t.label; });
    list.sort(function (a, b) { return a.label.localeCompare(b.label); });
    want[String(qn).trim().toUpperCase()] = list;
  });
  const same = function (d, list) {
    const had = ((d && d.winterWork && d.winterWork.done) || []).map(function (t) { return t.label; }).sort();
    return JSON.stringify(had) === JSON.stringify(list.map(function (t) { return t.label; }));
  };
  /* Which of them differ, from one read. A quote this read cannot see is
     re-checked below rather than assumed unchanged. */
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets().filter(function (sh) { return !isOffstageTab_(sh.getName()); });
  const grids = quoteTabGrids_(ss, sheets, [[COL.QN, COL.QN], [COL.PAYLOAD, COL.PAYLOAD]]);
  const seen = {};
  if (grids) {
    grids.forEach(function (g) {
      if (!g) return;
      for (let r = 1; r < g[0].length; r++) {
        const qn = String(g[0][r][0] || '').trim().toUpperCase();
        if (!want[qn]) continue;
        let d = null;
        try { d = JSON.parse(g[1][r][0] || '{}'); } catch (e) { d = null; }
        if (d && same(d, want[qn])) seen[qn] = 'same';
      }
    });
  }
  const changed = [];
  Object.keys(want).forEach(function (qn) {
    if (seen[qn] === 'same') return;
    const ctx = findQuoteCtx_(qn);
    if (!ctx || same(ctx.d, want[qn])) return;
    ctx.d.winterWork = { done: want[qn], at: new Date().toISOString() };
    ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(ctx.d));
    changed.push(qn);
  });
  if (changed.length) {
    invalidateStorageView_();
    auditLog_('Service tracker', 'Winterization ticks updated from the mechanic app: ' + changed.join(', '));
  }
  return { ok: 1, changed: changed.length };
}

/* What is to be done to the unit, off the stored (server-priced, journal-
   replayed) lines. Pure, so check-tracker-feed.js can run it. */
function trackerWorkOf_(d) {
  const out = [];
  const seen = {};
  (d && d.lines || []).forEach(function (l) {
    if (!l || TRACKER_SKIP_SECS_[String(l.sec || '')] || l.hho) return;
    const label = String(l.label || '').trim();
    if (!label || seen[label]) return;
    seen[label] = 1;
    const w = { sec: String(l.sec || ''), label: label };
    if (WINTERIZE_SECS_[w.sec]) w.winterize = true;
    out.push(w);
  });
  String((d && d.quotesRequested) || '').split('; ').forEach(function (rq) {
    const label = String(rq || '').trim();
    if (!label || seen[label]) return;
    seen[label] = 1;
    out.push({ sec: 'Quote requested', label: label, requested: true });
  });
  return out;
}

/* A NO STORAGE UNIT THE HARBOR IS FINISHED WITH.
   ---------------------------------------------------------------------------
   Chris, Nov 2026: "No storage boats do not need to be listed. Once they are
   pulled and winterized and just waiting to be picked back up, they no longer
   need to be in the haul out app and should just be found on the admin page."

   So a unit with no storage bought (the same `noStorage` the row carries,
   off the effective state, so a staff change counts) drops out of Harbor Haul Out once it is
   here (pulled, dropped off, stored or picked up) and its winterization is
   done — or it had none to do. Until then it stays: it still has to be pulled,
   and a boat whose engine is not yet winterized is still the harbor's
   business. Decided here, once, and stamped on the storage row; the app only
   leaves out a row the server marked. The console's storage view ignores the
   stamp and keeps listing it, which is where the office finds it for pickup. */
function hhoDone_(noStorage, placementState, winter) {
  if (!noStorage) return false;
  if (!placementState || !PLACEMENT_STATES_[placementState]) return false;
  return !(winter && winter.pending && winter.pending.length);
}

/* WHETHER IT IS GOING INTO STORAGE, AND WHERE — for the mechanic's tag.
   Chris, Nov 2026: "list if a boat is going into storage and which storage
   location on the service tracker mechanic app so it can be tagged
   appropriately by the mechanic."

   The answer is the TAB the quote sits on, not the customer's own answer:
   a staff relocation (manual.measured.storage) moves the row, so the tab is
   where the office has actually put it. 'No Storage' means the unit is here
   for work and goes back to the customer. How it sits — on its trailer or
   blocked on stands — is the effective state's hasTrailer, and is left out
   for land units, which are neither. */
const TRACKER_STORAGE_LABELS_ = { 'Inside': 'Inside (non-heated)', 'Premium Inside': 'Premium inside',
  'Outside': 'Outside', 'Golf Cart': 'Golf cart storage', 'E-Bike': 'E-bike storage' };
function trackerStorageOf_(tab, pd, st) {
  const t = String(tab || '').trim();
  if (!t || t === 'No Storage') return { storing: false, storageLabel: 'Not going into storage', storageHow: '' };
  let how = '';
  if (!isLandUnit_(pd) && st && st.hasTrailer !== undefined) {
    how = st.hasTrailer ? 'On its trailer' : 'Off the trailer — blocked / on stands';
  }
  return { storing: true, storageLabel: TRACKER_STORAGE_LABELS_[t] || t, storageHow: how };
}

/* One unit as the tracker sees it, or null when it is not on To store.
   `r` is the row's 1..DIMS cells, `pd` its parsed payload. */
function trackerUnitOf_(r, pd, tab) {
  const state = placementStateOf_(pd);
  if (!PLACEMENT_STATES_[state]) return null;
  /* To store, as asked — plus a unit already put away with its winterization
     still pending, or the one boat that most needs a mechanic would drop off
     the list the moment somebody stored it. */
  const wz = winterizeStatusOf_(pd);
  if (PLACEMENT_STATES_[state].list !== 'store' && !(state === 'stored' && wz && wz.pending.length)) return null;
  const st = effectiveState_(pd) || pd.state || null;
  const pick = function (k) { return String((st && st[k] !== undefined ? st[k] : pd[k]) || ''); };
  const alert = placementAlertOf_(pd);
  const store = trackerStorageOf_(tab, pd, st);
  return {
    qn: String(r[COL.QN - 1] || ''),
    name: [r[COL.LAST - 1], r[COL.FIRST - 1]].filter(Boolean).join(', '),
    unit: String(r[COL.UNIT - 1] || ''), ymm: String(r[COL.YMM - 1] || ''),
    dims: String(r[COL.DIMS - 1] || ''),
    tab: String(tab || ''),
    storing: store.storing, storageLabel: store.storageLabel, storageHow: store.storageHow,
    slip: pick('slipNo'), keys: pick('keyLoc'), trailerLoc: pick('trailerLoc'),
    state: state, stateLabel: PLACEMENT_STATES_[state].label,
    stateAt: String((placementOf_(pd) && placementOf_(pd).at) || ''),
    alert: String((alert && alert.text) || ''),
    cnote: customerNoteOf_(pd),
    work: trackerWorkOf_(pd)
  };
}

/* Every unit on To store, in the order it arrived here (oldest first — the
   one that has waited longest is the one to start on). Same read as the
   storage view: every quote tab but Import in one batch, lead tabs skipped. */
function trackerFeed_() {
  const T0 = Date.now();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets().filter(function (sh) { return !isOffstageTab_(sh.getName()); });
  const grids = quoteTabGrids_(ss, sheets, [[1, COL.DIMS], [COL.PAYLOAD, COL.PAYLOAD]]);
  const units = [];
  sheets.forEach(function (sh, si) {
    let head = [], pays = [];
    if (grids) {
      if (!grids[si]) return;
      head = grids[si][0].slice(1);
      pays = grids[si][1].slice(1);
    } else {
      if (sh.getRange(1, COL.QN).getValue() !== 'Quote #') return;
      const last = sh.getLastRow();
      if (last < 2) return;
      head = sh.getRange(2, 1, last - 1, COL.DIMS).getValues();
      pays = sh.getRange(2, COL.PAYLOAD, last - 1, 1).getValues();
    }
    head.forEach(function (r, i) {
      if (!r[COL.QN - 1]) return;
      let pd;
      try { pd = JSON.parse((pays[i] && pays[i][0]) || '{}') || {}; } catch (e) { return; }
      const u = trackerUnitOf_(r, pd, sh.getName());
      if (u) units.push(u);
    });
  });
  units.sort(function (a, b) { return String(a.stateAt).localeCompare(String(b.stateAt)); });
  return { ok: 1, v: TRACKER_FEED_V_, units: units, at: new Date().toISOString(),
           _t: { total: Date.now() - T0 } };
}

/* The key check, and the whole of this door. Compared in full every time so
   the answer does not say how much of a guess was right. A key shorter than
   24 characters is treated as none: a short one would be a guessable one. */
function trackerKeyOk_(given) {
  const want = String(PropertiesService.getScriptProperties().getProperty('TRACKER_KEY') || '');
  const got = String(given || '');
  if (want.length < 24 || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

/* THE WINTER SERVICE MENU, for a walk-in.
   ---------------------------------------------------------------------------
   Chris, Nov 2026: a work order loaded into the service tracker can be marked
   as a winterize job, and "all of the options from winter services should
   populate for me to check off" — full or basic, engine type left blank when
   the customer does not know, so the mechanic picks it at the boat.

   Built from the engine's own lists (LEVEL_DESC, BOAT_ENGINES, SERVICE_MENU),
   not a copy, so a service added here for the season is on the walk-in
   checklist the next time the tracker asks. No prices: the tracker is not
   pricing anything — the walk-in is billed in BiT. Left out: Retrieval and the
   in-water wrap, which are about getting a boat out of the harbor and into a
   spot, not work done to it at the counter. Read-only. */
const TRACKER_MENU_SKIP_ = { 'retrieval': 1, 'inWater': 1 };
function trackerMenu_() {
  return {
    ok: 1, v: 1,
    levels: [
      { id: 'basic', label: 'Basic', steps: LEVEL_DESC.basic, stepsPwc: LEVEL_DESC.basic },
      { id: 'full', label: 'Full service', steps: LEVEL_DESC.fullQuote, stepsPwc: LEVEL_DESC.fullPwcQuote }
    ],
    engines: BOAT_ENGINES.map(function (e) {
      return { id: e.id, name: e.name, pwc: !!e.likePwc };
    }).concat([{ id: 'pwc', name: 'PWC / Jetski', pwc: true }]),
    services: SERVICE_MENU.filter(function (m) { return !TRACKER_MENU_SKIP_[m.key]; }).map(function (m) {
      /* Water systems and the drive train freeze; they are winterization in
         the same sense as WINTERIZE_SECS_, and the checklist marks them so. */
      return { key: m.key, label: m.label, kind: m.kind === 'count' ? 'count' : 'flag', group: m.group,
               units: m.units, needs: m.needs || '', request: !!m.request,
               winterize: !!WINTERIZE_SECS_[m.group] };
    })
  };
}

/* THE DETAIL TRACKER — detailing and washes, for the detailers' board.
   ---------------------------------------------------------------------------
   Chris, Nov 7 2026: a new Detail Tracker app (QuestWS/servicetracker, /d/)
   where "anything on this detail menu lives" — details "pulled from winter
   work" among them — with "push notifications and live updates when a
   customer approves, declines, or wants a call back about a quote", and its
   sign-ins "the same as the harbor haul out app".

   Three things cross, all through this same keyed door:

   - fn:'details' — every quote with detailing or a wash on it, and the state
     of each such line (itemsToQuoteOf_, the same rule the printed Items to
     Quote list and Harbor Haul Out use). Unlike the mechanics' feed this
     carries the price and the customer's phone and email: the detailer is
     the one who rings about a detail quote, and the board is behind a staff
     PIN. Read-only.
   - fn:'staffPin' — is this a staff PIN, and whose? The SAME roster, the same
     wrong-PIN pause and the same counter as adminAuth, so a PIN reset in the
     console is a PIN reset on the Detail Tracker too. It mints no session
     here: the tracker seals its own token.
   - THE PING, the other way. When a customer answers (offersServe_) or staff
     price or decide a detail line, the tracker is told at once, carrying that
     quote's detail lines, so its board moves and its phones buzz without
     anybody re-reading the season. Best effort and never in the way: a failed
     ping is caught up by the tracker's hourly read of fn:'details'. The URL
     is the one the tracker itself sent on its last keyed call — nothing here
     has to be configured, and no second /exec URL lives in this file.

   Prices still change only here. Nothing the tracker sends writes a quote
   except the ticks, which take the road they always have (winterTicks). */
/* Bottom paint too — Chris, Nov 7 2026: "Bottom paint is detailing." */
const DETAIL_TRACKER_WORDS_ = /^(exterior detail|wash\s*&\s*wax|interior detail|interior wipe-?\s*down|power\s*wash|acid wash|jetski detail|bottom paint touch-?\s*up|strip bottom paint)/i;

function detailUnitOf_(qn, name, phone, email, unit, ymm, dims, pd) {
  const st = effectiveState_(pd) || pd.state || {};
  const items = itemsToQuoteOf_(pd, st).filter(function (x) { return DETAIL_TRACKER_WORDS_.test(String(x.l || '')); })
    .map(function (x) { return { l: x.l, s: x.s, a: x.a }; });
  const state = placementStateOf_(pd);
  return { qn: qn, name: name, phone: String(phone || ''), email: String(email || ''), unit: unit, ymm: ymm, dims: dims,
    loa: Number(st.loa) || null, beam: Number(st.beam) || null,
    stateLabel: (PLACEMENT_STATES_[state] || {}).label || '', items: items };
}

function trackerDetails_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets().filter(function (sh) { return !isOffstageTab_(sh.getName()); });
  const grids = quoteTabGrids_(ss, sheets, [[1, COL.DIMS], [COL.PAYLOAD, COL.PAYLOAD]]);
  const units = [];
  sheets.forEach(function (sh, si) {
    let head = [], pays = [];
    if (grids) {
      if (!grids[si]) return;
      head = grids[si][0].slice(1);
      pays = grids[si][1].slice(1);
    } else {
      if (sh.getRange(1, COL.QN).getValue() !== 'Quote #') return;
      const last = sh.getLastRow();
      if (last < 2) return;
      head = sh.getRange(2, 1, last - 1, COL.DIMS).getValues();
      pays = sh.getRange(2, COL.PAYLOAD, last - 1, 1).getValues();
    }
    head.forEach(function (r, i) {
      if (!r[COL.QN - 1]) return;
      let pd;
      try { pd = JSON.parse((pays[i] && pays[i][0]) || '{}') || {}; } catch (e) { return; }
      const u = detailUnitOf_(String(r[COL.QN - 1]), [r[COL.LAST - 1], r[COL.FIRST - 1]].filter(Boolean).join(', '),
        fmtPhone(String(r[COL.PHONE - 1] || '')), r[COL.EMAIL - 1], String(r[COL.UNIT - 1] || ''), String(r[COL.YMM - 1] || ''),
        String(r[COL.DIMS - 1] || ''), pd);
      if (u.items.length) units.push(u);
    });
  });
  return { ok: 1, v: 1, units: units, at: new Date().toISOString() };
}

/* Whose PIN is this. Shares adminAuth's pause, so the tracker is not a way
   round it. */
function trackerStaffPin_(pin) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('pinfails') || 0);
  if (fails >= 10) return { ok: 1, valid: false, error: 'Too many wrong PINs — sign-in is paused for a while. Try again later.' };
  const roster = getStaff_();
  const want = String(pin || '').trim();
  const name = want ? Object.keys(roster).find(function (n) { return roster[n].pin === want; }) : '';
  if (!name) {
    cache.put('pinfails', String(fails + 1), 900);
    return { ok: 1, valid: false, error: 'Wrong PIN.' };
  }
  cache.remove('pinfails');
  return { ok: 1, valid: true, name: name, admin: !!roster[name].admin, quote: canQuote_(roster[name]) ? 1 : 0 };
}

/* Where the tracker said it lives, kept off its own keyed calls. */
function rememberTrackerUrl_(url) {
  const u = String(url || '');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u)) return;
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('DETAIL_TRACKER_URL') !== u) props.setProperty('DETAIL_TRACKER_URL', u);
}

/* Tell the Detail Tracker this quote's detail lines moved. Never throws, and
   does nothing for a quote with no detail on it. `event` is one sentence for
   a quote the board has not pulled in yet. */
function pingDetailTracker_(d, event) {
  try {
    const props = PropertiesService.getScriptProperties();
    const url = props.getProperty('DETAIL_TRACKER_URL');
    const key = props.getProperty('TRACKER_KEY');
    if (!url || !key || !d) return false;
    const unit = detailUnitOf_(String(d.quoteNo || ''), [d.lastName, d.firstName].filter(Boolean).join(', '),
      fmtPhone(String(d.phone || '')), d.email, String(d.unit || ''), String(d.ymm || ''), '', d);
    if (!unit.items.length) return false;
    const res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'text/plain', muteHttpExceptions: true,
      followRedirects: true, payload: JSON.stringify({ api: 'detailPing', key: key, unit: unit, event: String(event || '') }) });
    return res.getResponseCode() === 200;
  } catch (e) {
    return false;
  }
}

function trackerServe_(p) {
  let out;
  try {
    if (!trackerKeyOk_(p && p.key)) out = { ok: 0, error: 'Not authorised.' };
    else if ((rememberTrackerUrl_(p.pingUrl), false)) out = null;
    else if (String(p.fn || '') === 'winterWork') out = trackerFeed_();
    else if (String(p.fn || '') === 'details') out = trackerDetails_();
    else if (String(p.fn || '') === 'staffPin') out = trackerStaffPin_(p.pin);
    else if (String(p.fn || '') === 'winterTicks') out = trackerSetTicks_(p.ticks);
    else if (String(p.fn || '') === 'menu') out = trackerMenu_();
    else out = { ok: 0, error: 'Unknown function.' };
  } catch (err) {
    out = { ok: 0, error: String(err.message || err) };
  }
  out._api = 'tracker';
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* THE INBOX REVIEW TAB — what came in by email that may never have been logged.
   ---------------------------------------------------------------------------
   Chris, Oct 2026: "I feel like I'm falling behind on logging everything."
   Customers answer quote emails, mail a check, say they sold the boat, ask to
   be launched early — to chris@questwatersports.com, which is on our own mail
   server, not Gmail. Apps Script cannot speak IMAP, so a nightly GitHub Action
   (tools/inbox-scan.py, .github/workflows/scan-inbox.yml) reads that mailbox
   and posts what it found here. This side decides what it means.

   What decides each piece:

   - IT ONLY ADDS ROWS TO ONE TAB. Nothing here touches a quote, records a
     payment or sends anything. A row is a prompt for a person: "did you log
     this?" Staff set Status to Logged or No action and move on.
   - A SHARED KEY, NOT A STAFF PIN — same door as the tracker feed.
     `INBOX_SCAN_KEY` lives in Script Properties and in the repo's Actions
     secrets, never in a file (the repo is public). setupInboxScan() makes it.
     No key set here answers nobody.
   - MATCHING IS BY QUOTE NUMBER FIRST, THEN BY THE SENDER'S ADDRESS against
     the Email column of every quote tab. Reads columns 1–Total only: the
     payload column is kilobytes per quote and nothing here needs it.
   - ONE ROW PER MESSAGE, EVER. Keyed by Message-ID, so a re-run, a backfill
     over days already scanned, or two runs racing add nothing twice.
   - NEWEST ON TOP, and a row a person has already marked is never rewritten. */
const INBOX_TAB = 'Inbox Review';
/* Column 12 holds the AI's summary and suggested action when it read the
   message, the keyword reasons when it did not; column 16 says which. Message-ID
   (15) and Reviewed by (16) are hidden: they are for the code, not for reading.
   Handled by / Handled at (17–18) are stamped by the console's Logged / No action. */
const INBOX_HEADERS_ = ['Status', 'Priority', 'Received', 'From', 'Email', 'Subject',
  'Quote #', 'Customer', 'Tab', 'Balance', 'Amounts in email', 'What it says → what to do',
  'Excerpt', 'Mailbox', 'Message-ID', 'Reviewed by', 'Handled by', 'Handled at'];
const INBOX_MID_COL_ = 15;
const INBOX_REV_COL_ = 16;
/* What the scan writes. Handled by / Handled at (17–18) are the console's. */
const INBOX_ROW_WIDTH_ = 16;
const INBOX_STATUSES_ = ['New', 'Logged', 'No action'];
const INBOX_QN_RE_ = /\bQW-?\d{2}-?\d{3,5}\b/gi;
const INBOX_PRIORITIES_ = { High: 1, Medium: 1, Low: 1 };

function inboxKeyOk_(given) {
  const want = String(PropertiesService.getScriptProperties().getProperty('INBOX_SCAN_KEY') || '');
  const got = String(given || '');
  if (want.length < 24 || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

function inboxServe_(p) {
  let out;
  try {
    if (!inboxKeyOk_(p && p.key)) out = { ok: 0, error: 'Not authorised.' };
    else if (String(p.fn || '') === 'ingest') out = inboxIngest_(p.items);
    else if (String(p.fn || '') === 'known') out = inboxKnown_();
    else out = { ok: 0, error: 'Unknown function.' };
  } catch (err) {
    out = { ok: 0, error: String(err.message || err) };
  }
  out._api = 'inbox';
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* "QW261255", "qw-26-1255" and "QW-26-1255" are the same quote. */
function inboxNormQn_(s) {
  const m = String(s || '').toUpperCase().match(/^QW-?(\d{2})-?(\d{3,5})$/);
  return m ? 'QW-' + m[1] + '-' + m[2] : '';
}

function inboxNormName_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z' -]/g, ' ').replace(/\s+/g, ' ').trim();
}

/* Every quote row's head, by quote number, by email address and by name. The
   Email cell can hold two addresses ("a@x.com, b@y.com"); each one indexes.
   Names are for staff mail: Jeff writes "the Hendersons", not an address. */
function inboxQuoteIndex_(ss) {
  const byQn = {}, byEmail = {}, byName = {}, byLast = {}, all = [];
  const push = function (map, k, q) { if (k) (map[k] = map[k] || []).push(q); };
  ss.getSheets().forEach(function (sh) {
    const name = sh.getName();
    if (name === DELETED_TAB || name === INBOX_TAB) return;
    if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
    const last = sh.getLastRow();
    if (last < 2) return;
    sh.getRange(2, 1, last - 1, COL.DEP).getValues().forEach(function (r) {
      const qn = String(r[COL.QN - 1] || '').trim();
      if (!qn) return;
      const q = { qn: qn, tab: name,
        name: [r[COL.FIRST - 1], r[COL.LAST - 1]].filter(Boolean).join(' '),
        bal: r[COL.BAL - 1], total: r[COL.TOTAL - 1], dep: r[COL.DEP - 1], ts: r[COL.TS - 1] };
      all.push(q);
      byQn[inboxNormQn_(qn) || qn.toUpperCase()] = q;
      String(r[COL.EMAIL - 1] || '').toLowerCase().split(/[\s,;]+/).forEach(function (em) {
        if (em.indexOf('@') > 0) push(byEmail, em, q);
      });
      push(byName, inboxNormName_(r[COL.FIRST - 1] + ' ' + r[COL.LAST - 1]), q);
      push(byLast, inboxNormName_(r[COL.LAST - 1]), q);
    });
  });
  return { byQn: byQn, byEmail: byEmail, byName: byName, byLast: byLast, all: all };
}

/* A name from the email → quotes. Full name first; then the surname alone,
   plural or not ("the Hendersons"), but only when it picks out three quotes
   or fewer — a surname shared by ten customers says nothing. */
function inboxQuotesByName_(name, idx) {
  const n = inboxNormName_(name);
  if (!n) return [];
  if (idx.byName[n]) return idx.byName[n];
  const words = n.replace(/^the /, '').split(' ');
  const lastWord = words[words.length - 1];
  const tries = [lastWord, lastWord.replace(/'?s$/, ''), lastWord.replace(/es$/, '')];
  for (let i = 0; i < tries.length; i++) {
    const hit = idx.byLast[tries[i]];
    if (hit && hit.length <= 3) return hit;
  }
  return [];
}

/* POS+ RECEIPTS — the register emails one for every sale, and almost none
   are winter money. Chris, Oct 2026: flag one only if it matches a winter
   customer's name and/or an expected deposit or balance. So:
     name AND amount match one quote   → High   (this is a winter payment)
     name matches, amount does not     → Medium (a winter customer; maybe a
                                                  service job — check)
     amount matches 1–3 quotes, no name → Low    (could be; the name on the
                                                  receipt didn't match)
     anything else                      → no row
   "Amount matches" is the quote's expected deposit, its balance, or its
   total, to the cent. An amount shared by more than three quotes (the
   standard deposit) says nothing on its own. Returns null for no row. */
const INBOX_POS_AMOUNT_MAX_QUOTES_ = 3;
function inboxPosMatch_(it, ai, idx) {
  const names = (ai && Array.isArray(ai.customer_names)) ? ai.customer_names.slice(0, 4) : [];
  const amounts = ((ai && Array.isArray(ai.amounts)) ? ai.amounts : (Array.isArray(it.amounts) ? it.amounts : []))
    .map(Number).filter(function (n) { return isFinite(n) && n > 0; });
  const close = function (a, b) { return b !== '' && b != null && isFinite(Number(b)) && Math.abs(a - Number(b)) < 0.005; };
  const which = function (q) {
    for (let i = 0; i < amounts.length; i++) {
      if (close(amounts[i], q.bal) && Number(q.bal) > 0) return 'balance';
      if (close(amounts[i], q.dep)) return 'deposit';
      if (close(amounts[i], q.total)) return 'total';
    }
    return '';
  };
  const byName = [];
  names.forEach(function (n) {
    inboxQuotesByName_(n, idx).forEach(function (q) { if (byName.indexOf(q) < 0) byName.push(q); });
  });
  const both = byName.filter(function (q) { return which(q); });
  if (both.length) {
    return { quotes: both, pri: 'High', why: 'POS+ receipt: name and amount match the ' + which(both[0]) + ' on ' + both[0].qn };
  }
  if (byName.length) {
    return { quotes: byName, pri: 'Medium',
             why: 'POS+ receipt in a winter customer\'s name, but the amount matches no deposit or balance — may be a service job' };
  }
  const byAmt = (idx.all || []).filter(function (q) { return which(q); });
  if (byAmt.length && byAmt.length <= INBOX_POS_AMOUNT_MAX_QUOTES_) {
    return { quotes: byAmt, pri: 'Low',
             why: 'POS+ receipt amount equals the ' + which(byAmt[0]) + ' on ' + byAmt.map(function (q) { return q.qn; }).join(', ') +
                  '; the name on the receipt does not match' };
  }
  return null;
}

/* The AI's answer, if there is one and it has the shape we asked for. */
function inboxAiOf_(it) {
  const a = it && it.ai;
  if (!a || typeof a !== 'object' || typeof a.relevant !== 'boolean') return null;
  return a;
}

/* One scanned message → one row, or null when there is nothing to review.

   With an AI review: the model decided whether there is anything to log, and
   its summary and suggested action are the row. Without one (no API key, or
   the call failed): the keyword reasons, and then a stranger naming no quote
   and saying nothing about money, service or plans is not worth a row — nor
   is staff mail, which keywords cannot tell from ordinary chatter. */
function inboxRowFor_(it, idx) {
  const cut = function (v, n) { return String(v == null ? '' : v).slice(0, n); };
  const ai = inboxAiOf_(it);
  if (ai && !ai.relevant) return null;
  if (!ai && it.staff) return null;
  const pos = it.pos ? inboxPosMatch_(it, ai, idx) : null;
  if (it.pos && !pos) return null;
  const email = cut(it.fromEmail, 200).toLowerCase().trim();
  const signals = (Array.isArray(it.signals) ? it.signals : []).map(function (s) { return cut(s, 40); });
  const amounts = ((ai && Array.isArray(ai.amounts)) ? ai.amounts : (Array.isArray(it.amounts) ? it.amounts : []))
    .map(Number).filter(function (n) { return isFinite(n) && n > 0 && n < 1e6; });

  const named = [], unknown = [];
  (Array.isArray(it.quoteNos) ? it.quoteNos : []).concat(ai && Array.isArray(ai.quote_numbers) ? ai.quote_numbers : [])
    .forEach(function (raw) {
      const qn = inboxNormQn_(raw);
      if (!qn) return;
      if (idx.byQn[qn]) { if (named.indexOf(idx.byQn[qn]) < 0) named.push(idx.byQn[qn]); }
      else if (unknown.indexOf(qn) < 0) unknown.push(qn);
    });
  const bySender = it.staff ? [] : (idx.byEmail[email] || []);
  const byName = [];
  if (ai && Array.isArray(ai.customer_names)) ai.customer_names.slice(0, 6).forEach(function (nm) {
    inboxQuotesByName_(nm, idx).forEach(function (q) { if (byName.indexOf(q) < 0) byName.push(q); });
  });
  const quotes = pos ? pos.quotes : named.length ? named : bySender.length ? bySender : byName;
  if (!ai && !quotes.length && !unknown.length && !signals.length && !amounts.length) return null;

  const why = [];
  const notes = [];
  let pri = 'Low';
  if (ai) {
    pri = INBOX_PRIORITIES_[ai.priority] ? ai.priority : 'Medium';
    why.push(cut(ai.summary, 500) + (ai.action ? ' → ' + cut(ai.action, 300) : ''));
    if (it.staff) notes.push('From staff');
    if (!pos && !named.length && !bySender.length && byName.length) notes.push('Matched by name — check it is the right customer');
    if (!quotes.length && ai.customer_names && ai.customer_names.length) notes.push('No quote found for ' + ai.customer_names.slice(0, 3).map(function (n) { return cut(n, 60); }).join(', '));
  } else {
    const has = function (s) { return signals.indexOf(s) >= 0; };
    if (named.length) why.push('Names ' + named.map(function (q) { return q.qn; }).join(', '));
    else if (bySender.length) why.push('Sender is on ' + (bySender.length === 1 ? 'a quote' : bySender.length + ' quotes'));
    else why.push('Sender is not on any quote');
    if (has('payment')) { why.push('Mentions a payment'); pri = 'High'; }
    if (has('cancel')) { why.push('May not be storing / cancelling'); pri = 'High'; }
    if (has('contact')) { why.push('Contact details may have changed'); if (pri === 'Low') pri = 'Medium'; }
    if (has('schedule')) { why.push('Pickup / launch / drop-off timing'); if (pri === 'Low') pri = 'Medium'; }
    if (has('service')) { why.push('Asks about service work'); if (pri === 'Low') pri = 'Medium'; }
    if (has('signature')) { why.push('About signing the contract'); if (pri === 'Low') pri = 'Medium'; }
    if (!quotes.length && (has('service') || has('schedule'))) why.push('Possible new customer');
  }
  if (unknown.length) notes.push(unknown.join(', ') + ' not found on the sheet');
  if (pos) { pri = pos.pri; notes.unshift(pos.why); }

  const q = quotes.length === 1 ? quotes[0] : null;
  if (!pos && q && amounts.length) {   // a POS+ receipt's priority is inboxPosMatch_'s
    const bal = Number(q.bal);
    if (amounts.some(function (a) { return Math.abs(a - bal) < 0.01; })) {
      notes.push('An amount equals the balance due'); pri = 'High';
    } else if (!ai && isFinite(bal) && bal > 0) {
      notes.push('Amount differs from the balance'); if (pri === 'Low') pri = 'Medium';
    }
  }
  const got = new Date(it.date);
  const saved = q && q.ts ? new Date(q.ts) : null;   // a Date from Sheets, or an ISO string on older rows
  if (saved && !isNaN(saved) && got > saved) {
    notes.push('Arrived after the quote was last saved');
    if (!ai && pri === 'Low') pri = 'Medium';
  }

  return ['New', pri, isNaN(got) ? '' : got,
    cut(it.fromName, 120), email, cut(it.subject, 250),
    quotes.map(function (x) { return x.qn; }).concat(unknown).join(', '),
    quotes.map(function (x) { return x.name; }).filter(function (v, i, a) { return v && a.indexOf(v) === i; }).join(' / '),
    quotes.map(function (x) { return x.tab; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).join(', '),
    q && q.bal !== '' && q.bal != null ? Number(q.bal) : '',
    amounts.map(fmtMoney_).join(', '),
    why.concat(notes).join(' · '),
    cut(it.snippet, 400), cut(it.mailbox, 80), cut(it.messageId, 300),
    ai ? 'AI · ' + cut(ai.kind || 'other', 30) + (it.dockwa ? ' · Dockwa' : '') + (it.pos ? ' · POS' : '') : 'Keywords'];
}

/* The tab, created on first use. A tab made before the AI review had 15
   columns; its header row is brought up to date and the new column hidden. */
function inboxSheet_(ss) {
  let sh = ss.getSheetByName(INBOX_TAB);
  if (!sh) {
    sh = ss.insertSheet(INBOX_TAB);
    sh.setFrozenRows(1);
    sh.setColumnWidth(6, 260); sh.setColumnWidth(12, 360); sh.setColumnWidth(13, 360);
    sh.hideColumns(INBOX_MID_COL_, 2);
  }
  const head = sh.getRange(1, 1, 1, INBOX_HEADERS_.length);
  if (head.getValues()[0].join('|') !== INBOX_HEADERS_.join('|')) {
    head.setValues([INBOX_HEADERS_]).setFontWeight('bold');
    sh.hideColumns(INBOX_MID_COL_, 2);
  }
  return sh;
}

/* Every message the tab holds, by Message-ID: its row, Status and reviewer. */
function inboxRowsByMid_(sh) {
  const out = {};
  const last = sh.getLastRow();
  if (last < 2) return out;
  const st = sh.getRange(2, 1, last - 1, 6).getValues();
  const ids = sh.getRange(2, INBOX_MID_COL_, last - 1, 2).getValues();
  ids.forEach(function (r, i) {
    if (r[0]) out[String(r[0])] = { row: i + 2, status: String(st[i][0] || ''), rev: String(r[1] || ''),
      fromName: String(st[i][3] || ''), email: String(st[i][4] || ''), subject: String(st[i][5] || '') };
  });
  return out;
}

/* Reviewed by "AI · <kind>" is a finished AI review. A bare "AI" is one made
   before the kind was stored and before Adobe's signed PDFs were read: still
   New, it is reviewed once more so it gains both. A Dockwa message (Heritage
   Harbor's slip customers, relevant only when they ask about mechanical work
   or storage) is finished only once reviewed under that rule, marked
   "· Dockwa" — the ones reviewed before Oct 30 2026 get one more look. */
function inboxAiDone_(rev, o) {
  rev = String(rev || '');
  if (rev.indexOf('AI · ') !== 0) return false;
  const who = o ? [o.fromName, o.email, o.subject].join(' ') : '';
  /* Same for POS+ receipts (Oct 30 2026): finished once matched under
     inboxPosMatch_, marked "· POS". */
  if (/dockwa/i.test(who) && !/ · Dockwa\b/.test(rev)) return false;
  if (/pos\s*\+|posplus|pos plus|pospluslogin/i.test(who) && !/ · POS\b/.test(rev)) return false;
  return true;
}

/* What the scanner need not send to the AI again: rows it already reviewed,
   and rows a person has already marked (their verdict stands either way). */
function inboxKnown_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(INBOX_TAB);
  if (!sh) return { ok: 1, settled: [] };
  const by = inboxRowsByMid_(sh);
  return { ok: 1, settled: Object.keys(by).filter(function (m) {
    return inboxAiDone_(by[m].rev, by[m]) || by[m].status !== 'New';
  }) };
}

/* New messages go in at the top. A message already on the tab is left alone
   unless it now carries an AI review and its row was keyword-made and still
   says New: then the row is rewritten with the AI's reading — or removed, if
   the AI says there is nothing to log. A row a person has marked is never
   touched. */
function inboxIngest_(items) {
  if (!Array.isArray(items)) return { ok: 0, error: 'No items.' };
  if (items.length > 200) return { ok: 0, error: 'Too many items in one call (max 200).' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: 0, error: 'Busy — try again.' };
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sh = inboxSheet_(ss);
    const width = INBOX_ROW_WIDTH_;
    const have = inboxRowsByMid_(sh);
    const idx = inboxQuoteIndex_(ss);
    const rows = [], drop = [];
    let dup = 0, skipped = 0, updated = 0;
    items.forEach(function (it) {
      const mid = String((it && it.messageId) || '').slice(0, 300);
      if (!mid) { skipped++; return; }
      const old = have[mid];
      if (old) {
        if (old.done || !inboxAiOf_(it) || inboxAiDone_(old.rev, old) || old.status !== 'New') { dup++; return; }
        old.done = 1;
        const row = inboxRowFor_(it, idx);
        if (row) { sh.getRange(old.row, 1, 1, width).setValues([row]); updated++; }
        else drop.push(old.row);
        return;
      }
      have[mid] = { done: 1 };
      const row = inboxRowFor_(it, idx);
      if (row) rows.push(row); else skipped++;
    });
    drop.sort(function (a, b) { return b - a; }).forEach(function (r) { sh.deleteRow(r); });
    if (rows.length) {
      rows.sort(function (a, b) { return (b[2] || 0) - (a[2] || 0); });
      sh.insertRowsBefore(2, rows.length);
      sh.getRange(2, 1, rows.length, width).setValues(rows);
      sh.getRange(2, 1, rows.length, 1).setDataValidation(
        SpreadsheetApp.newDataValidation().requireValueInList(INBOX_STATUSES_, true).build());
      sh.getRange(2, 3, rows.length, 1).setNumberFormat('m/d/yyyy h:mm am/pm');
      sh.getRange(2, 10, rows.length, 1).setNumberFormat('$#,##0.00;[Red]-$#,##0.00');
    }
    return { ok: 1, added: rows.length, updated: updated, removed: drop.length, duplicates: dup, skipped: skipped };
  } finally {
    lock.releaseLock();
  }
}

/* Run once from the editor. Makes the shared key (if there is none), makes
   the tab, and prints the key for the INBOX_SCAN_KEY Actions secret. Running
   it again prints the same key — it never replaces one already in use. */
function setupInboxScan() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('INBOX_SCAN_KEY');
  if (!key || key.length < 24) {
    key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('INBOX_SCAN_KEY', key);
  }
  inboxSheet_(SpreadsheetApp.getActiveSpreadsheet());
  Logger.log('Inbox Review tab is ready.\n\nCopy this into GitHub → Settings → Secrets and ' +
    'variables → Actions → New repository secret, named INBOX_SCAN_KEY:\n\n' + key);
}

/* "SCAN INBOX NOW" — the console's button for the same scan.
   ---------------------------------------------------------------------------
   The scan itself has to run on GitHub (Apps Script cannot read IMAP), so the
   button asks GitHub to start the Scan inbox workflow early, exactly as the
   Run workflow button on the Actions page does. That needs a GitHub token with
   Actions read/write on this one repo, kept in Script Properties as
   `GITHUB_ACTIONS_TOKEN` and never in a file. No token: the button says so and
   the morning run carries on regardless.

   CHRIS ONLY. It is his mailbox, so the panel, the count, the link to the tab
   and the button answer only the roster entry named INBOX_OWNER_ — not every
   admin. Checked here, on the server; the console hiding the menu item for
   everyone else is a courtesy, not the lock. Presses inside a minute of the last one
   are refused rather than queued, so a double-tap on a slow phone starts one
   scan, not two. */
const INBOX_GH_REPO_ = 'QuestWS/winter-quotes_26-27';
const INBOX_GH_WORKFLOW_ = 'scan-inbox.yml';
const INBOX_LAST_RUN_KEY_ = 'INBOX_SCAN_LAST_DISPATCH';
const INBOX_OWNER_ = 'Chris';
function inboxOwner_(token) {
  const who = requireAuth_(token, 'view');
  if (who.name !== INBOX_OWNER_) throw new Error('Only ' + INBOX_OWNER_ + ' can use the inbox scan — it reads his email.');
  return who;
}

function inboxGh_(path, method, body) {
  const tok = String(PropertiesService.getScriptProperties().getProperty('GITHUB_ACTIONS_TOKEN') || '');
  if (!tok) return null;
  const opt = { method: method || 'get', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json',
               'X-GitHub-Api-Version': '2022-11-28' } };
  if (body) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  const res = UrlFetchApp.fetch('https://api.github.com/repos/' + INBOX_GH_REPO_ + path, opt);
  let json = null;
  try { json = JSON.parse(res.getContentText() || 'null'); } catch (e) { json = null; }
  return { code: res.getResponseCode(), json: json };
}

/* How many rows still say New, and a link straight to the tab. */
function inboxReviewCount_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(INBOX_TAB);
  if (!sh) return { pending: 0, url: '' };
  const last = sh.getLastRow();
  const pending = last < 2 ? 0 : sh.getRange(2, 1, last - 1, 1).getValues()
    .filter(function (r) { return String(r[0]) === 'New'; }).length;
  return { pending: pending, url: ss.getUrl() + '#gid=' + sh.getSheetId() };
}

function adminInboxScanState(token) {
  inboxOwner_(token);
  const out = Object.assign({ ok: 1, configured: false, run: null }, inboxReviewCount_());
  const r = inboxGh_('/actions/workflows/' + INBOX_GH_WORKFLOW_ + '/runs?per_page=1');
  if (!r) return out;
  out.configured = true;
  if (r.code === 200 && r.json && r.json.workflow_runs && r.json.workflow_runs.length) {
    const w = r.json.workflow_runs[0];
    out.run = { status: w.status, conclusion: w.conclusion || '', at: w.created_at,
                manual: w.event === 'workflow_dispatch', url: w.html_url };
  } else if (r.code === 401 || r.code === 403 || r.code === 404) {
    out.tokenProblem = 'GitHub refused the token (' + r.code + '). It may have expired, or it is missing Actions access to this repo.';
  }
  return out;
}

function adminInboxScanRun(token, days) {
  const who = inboxOwner_(token);
  const n = Math.max(1, Math.min(400, Math.floor(Number(days) || 3)));
  const props = PropertiesService.getScriptProperties();
  const lastAt = Number(props.getProperty(INBOX_LAST_RUN_KEY_) || 0);
  if (Date.now() - lastAt < 60 * 1000) {
    return { ok: 0, error: 'A scan was started less than a minute ago. Give it a couple of minutes, then refresh.' };
  }
  const r = inboxGh_('/actions/workflows/' + INBOX_GH_WORKFLOW_ + '/dispatches', 'post',
    { ref: 'main', inputs: { days: String(n) } });
  if (!r) return { ok: 0, error: 'The Scan now button is not set up yet: GITHUB_ACTIONS_TOKEN is missing from Script Properties. The morning scan still runs.' };
  if (r.code !== 204) {
    return { ok: 0, error: 'GitHub would not start the scan (' + r.code + ')' +
      (r.json && r.json.message ? ': ' + String(r.json.message).slice(0, 200) : '') + '.' };
  }
  props.setProperty(INBOX_LAST_RUN_KEY_, String(Date.now()));
  auditLog_(who.name, 'INBOX SCAN started by hand (' + n + ' day' + (n === 1 ? '' : 's') + ')');
  return { ok: 1, days: n };
}

/* THE INBOX REVIEW IN THE CONSOLE — Chris works the list there, not on the tab.
   ---------------------------------------------------------------------------
   adminInboxList hands the console the rows; adminInboxMark sets one row's
   Status and stamps Handled by / Handled at. Both Chris only (inboxOwner_).

   "Apply" is deliberately not done here. A row only says what an email
   seemed to say; the console turns it into the existing action — the payment
   form, the staff note — filled in and waiting for a person to check and press
   the button. Those paths already journal, lock and send receipts correctly,
   and every customer email in this system is a human click (CLAUDE.md §4b).
   An AI-read amount posted straight to a customer's ledger would be neither. */
const INBOX_LIST_MAX_ = 400;

function inboxRowOut_(r) {
  const s = function (v) { return v == null ? '' : String(v); };
  const when = function (v) { return v instanceof Date ? v.toISOString() : s(v); };
  return {
    mid: s(r[INBOX_MID_COL_ - 1]), status: s(r[0]) || 'New', priority: s(r[1]), at: when(r[2]),
    fromName: s(r[3]), email: s(r[4]), subject: s(r[5]),
    qns: s(r[6]).split(/,\s*/).filter(Boolean), customer: s(r[7]), tab: s(r[8]),
    balance: r[9] === '' || r[9] == null ? null : Number(r[9]), amounts: s(r[10]),
    what: s(r[11]), excerpt: s(r[12]), rev: s(r[INBOX_REV_COL_ - 1]),
    by: s(r[16]), handledAt: when(r[17])
  };
}

/* ALREADY APPLIED? Chris is looking for what he missed, not for what he
   already did. A payment email whose payment is on the quote, or a contract
   email whose signed contract is on file, is hidden from the list — decided
   when the list is read, so a payment recorded after the scan still clears
   it, and nothing is written: the row stays New on the tab, and "Show
   handled" lists it with the reason.

   Which rows: a single matched quote, and a payment or signature row. The kind
   comes from the AI (stored as "AI · payment" in Reviewed by) or, for rows
   reviewed before that was stored, from the summary's wording.

   A payment counts as applied when the quote holds a payment of an amount the
   email names, recorded no earlier than PAY_LOOKBACK days before the email
   (a counter payment and the customer's "I paid today" email can be either way
   round; a deposit from August is not this week's check). An email naming no
   amount counts only if the quote is paid in full with a payment in that
   window. Only the quotes those rows name are read, one cached lookup each. */
const INBOX_PAY_LOOKBACK_DAYS_ = 21;

function inboxKindOf_(o) {
  const m = /^AI · (\w+)/.exec(o.rev || '');   // "AI · payment" or "AI · payment · Dockwa"
  if (m) return m[1];
  const t = String(o.what || '');
  if (/\b(payment|paid|pay|check|cheque|deposit|zelle|venmo|paypal|balance)\b/i.test(t)) return 'payment';
  if (/\b(sign|signed|signature|contract|agreement)\b/i.test(t)) return 'signature';
  return '';
}

/* null when nothing on the quote covers the email; else the reason it does. */
function inboxAppliedOf_(o, d) {
  if (!d) return null;
  const kind = inboxKindOf_(o);
  if (kind === 'signature') return d.contractUrl ? 'Signed contract already on file' : null;
  if (kind !== 'payment') return null;
  const sent = new Date(o.at);
  const since = isNaN(sent) ? 0 : sent.getTime() - INBOX_PAY_LOOKBACK_DAYS_ * 86400000;
  const pays = (d.payments || []).filter(function (p) {
    const when = new Date(p.at || p.date);
    return Number(p.amt) > 0 && (isNaN(when) || when.getTime() >= since);
  });
  const amts = String(o.amounts || '').split(/,\s*/).map(function (a) { return Number(a.replace(/[$,]/g, '')); })
    .filter(function (n) { return isFinite(n) && n > 0; });
  const say = function (p) {
    const when = new Date(p.at || p.date);
    return usd_(Number(p.amt)) + ' recorded' + (isNaN(when) ? '' : ' ' + Utilities.formatDate(when, Session.getScriptTimeZone(), 'MMM d')) +
      (p.by ? ' by ' + p.by : '') + (p.method ? ' (' + p.method + ')' : '');
  };
  for (let i = 0; i < pays.length; i++) {
    if (amts.some(function (a) { return Math.abs(a - Number(pays[i].amt)) < 0.01; })) return 'Already on the quote: ' + say(pays[i]);
  }
  if (!amts.length && pays.length && Number(d.total || 0) - paymentsTotal_(d) <= 0.005) {
    return 'Quote is paid in full; last payment ' + say(pays[pays.length - 1]);
  }
  return null;
}

function adminInboxList(token, includeDone) {
  inboxOwner_(token);
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(INBOX_TAB);
  if (!sh || sh.getLastRow() < 2) return { ok: 1, rows: [], pending: 0, done: 0 };
  const vals = sh.getRange(2, 1, sh.getLastRow() - 1, INBOX_HEADERS_.length).getValues();
  const rank = { High: 0, Medium: 1, Low: 2 };
  let pending = 0, done = 0, applied = 0;
  const rows = [], quotes = {};
  const quoteFor = function (qn) {
    if (!(qn in quotes)) {
      try { const ctx = findQuoteCtx_(qn); quotes[qn] = ctx ? ctx.d : null; } catch (e) { quotes[qn] = null; }
    }
    return quotes[qn];
  };
  vals.forEach(function (r) {
    if (!r[INBOX_MID_COL_ - 1]) return;
    const o = inboxRowOut_(r);
    if (o.status === 'New' && o.qns.length === 1 && /^(payment|signature)$/.test(inboxKindOf_(o))) {
      o.applied = inboxAppliedOf_(o, quoteFor(o.qns[0]));
    }
    if (o.status === 'New' && o.applied) applied++;
    else if (o.status === 'New') pending++;
    else done++;
    if ((o.status === 'New' && !o.applied) || includeDone) rows.push(o);
  });
  const open = function (o) { return o.status === 'New' && !o.applied; };
  rows.sort(function (a, b) {
    if (open(a) !== open(b)) return open(a) ? -1 : 1;
    const p = (a.priority in rank ? rank[a.priority] : 3) - (b.priority in rank ? rank[b.priority] : 3);
    return p || String(b.at).localeCompare(String(a.at));
  });
  return { ok: 1, rows: rows.slice(0, INBOX_LIST_MAX_), pending: pending, done: done, applied: applied,
           truncated: rows.length > INBOX_LIST_MAX_ };
}

function adminInboxMark(token, mid, status) {
  const who = inboxOwner_(token);
  status = String(status || '');
  if (INBOX_STATUSES_.indexOf(status) < 0) return { ok: 0, error: 'Unknown status.' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(INBOX_TAB);
  const at = sh ? inboxRowsByMid_(sh)[String(mid || '')] : null;
  if (!at) return { ok: 0, error: 'That email is no longer on the Inbox Review tab.' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { ok: 0, error: 'Busy — try again.' };
  try {
    sh.getRange(at.row, 1).setValue(status);
    sh.getRange(at.row, 17, 1, 2).setValues(status === 'New' ? [['', '']] : [[who.name, new Date()]]);
  } finally {
    lock.releaseLock();
  }
  const r = sh.getRange(at.row, 1, 1, INBOX_HEADERS_.length).getValues()[0];
  auditLog_(who.name, 'INBOX REVIEW ' + status + ' — ' + String(r[4] || '') +
    (r[6] ? ' (' + r[6] + ')' : ''));
  return { ok: 1, row: inboxRowOut_(r) };
}

/* THE IMPORTED DRAFTS, as a list you can scroll.
   ---------------------------------------------------------------------------
   adminStorageView leaves the Import tab out on purpose — it also feeds Harbor
   Haul Out and the printed haul-out sheets, and the crew must not see a boat
   nobody agreed to store. That left staff able to find a draft only by
   searching for a name they already knew. This is the same rows, from the
   Import tab only, for the console's "Imported" view — a separate call so the
   storage view's answer (and everything reading it) stays exactly as it was.

   Staff-only and read-only, like adminSearch, which already reaches this tab.
   Not cached: the Import tab is one sheet, and a draft that has just been sent
   has to disappear from this list at once, not two minutes later. */
function adminDraftList(token) {
  requireAuth_(token, 'view');
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(IMPORT_TAB);
  if (!sh) return { ok: 1, rows: [] };
  const last = sh.getLastRow();
  if (last < 2) return { ok: 1, rows: [] };
  const head = sh.getRange(2, 1, last - 1, COL.DIMS).getValues();
  const pays = sh.getRange(2, COL.PAYLOAD, last - 1, 1).getValues();
  const rows = [];
  let hhIdx = null;
  try { hhIdx = hhIndexes_(); } catch (e) { hhIdx = null; }
  head.forEach(function (r, i) {
    const qn = String(r[COL.QN - 1] || '').trim();
    if (!qn) return;
    let pd = {};
    try { pd = JSON.parse(pays[i][0] || '{}') || {}; } catch (e) { pd = {}; }
    const paid = paymentsTotal_(pd);
    const bal = Number(r[COL.BAL - 1] || 0);
    rows.push({ qn: qn,
      name: [r[COL.LAST - 1], r[COL.FIRST - 1]].filter(Boolean).join(', '),
      unit: r[COL.UNIT - 1] || '', ymm: r[COL.YMM - 1] || '', dims: r[COL.DIMS - 1] || '',
      status: r[COL.STATUS - 1] || '',
      phone: fmtPhone(String(r[COL.PHONE - 1] || '')),
      hasEmail: !!String(r[COL.EMAIL - 1] || '').trim(),
      /* Where it goes once it is sent — the engine decided this at import. */
      dest: String(pd.storageTab || ''),
      total: usd_(Number(pd.total || 0)),
      deposit: paid > 0.005,
      cnote: customerNoteOf_(pd).slice(0, CNOTE_LIST_MAX_),
      /* Last year's customers are exactly who is on the Heritage Harbor list,
         so the drafts carry the flag too. */
      hh: (function () { try { const f = hhFlagOf_(pd, hhIdx, r); return f ? f.state : ''; } catch (e) { return ''; } })(),
      balance: bal < -0.005 ? 'CREDIT ' + usd_(-bal) : bal > 0.005 ? usd_(bal) : 'Paid' });
  });
  rows.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
  return { ok: 1, rows: rows };
}

function adminPriceRequest(token, qn, rqLabel, amt, note) {
  const who = requireAuth_(token, 'quote');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const rqs = String(d.quotesRequested || '').split('; ').filter(function (x) { return x; });
  const item = String(rqLabel || '').trim();
  if (rqs.indexOf(item) === -1) return { ok: 0, error: 'That request is no longer open.' };
  const a = Number(String(amt).replace(/[$,\s]/g, ''));
  if (!isFinite(a) || a <= 0) return { ok: 0, error: 'Enter a positive price, e.g. 225.' };
  const nt = String(note || '').trim();
  const finalLabel = nt ? item + ' — ' + nt : item;
  /* Priced, NOT added: it waits on the customer (OFFER_STATES in the engine).
     The line and the total move only when they accept — offerDecide_. */
  ensureManual_(d).priced.push({ rqLabel: item, label: finalLabel, amt: a, sec: 'Additional services',
    status: 'pending', pricedBy: who.name, pricedAt: new Date().toISOString() });
  d.quotesRequested = rqs.filter(function (x) { return x !== item; }).join('; ');
  recomputeTotals_(d);
  saveQuoteRow_(ctx);
  auditLog_(who.name, 'Quoted request "' + item + '" at ' + usd_(a) + ' on ' + d.quoteNo + ' — awaiting the customer');
  pingDetailTracker_(d, '');
  return { ok: 1, msg: 'Quoted "' + item + '" at ' + usd_(a) + ' — waiting on the customer, not in the total yet. ' +
    'Send "Here are your quotes" when you are ready; nothing was emailed.' };
}

/* ============ STAFF QUOTES WAITING ON THE CUSTOMER ============
   ---------------------------------------------------------------------------
   Chris, Nov 2026: "When items are quoted, they should sit in limbo until
   approved or declined by a customer. Give me a button to send them a 'Here's
   your quotes' breakdown. When they're viewing their quotes they should be
   able to choose Accept, Decline, or Call me, I have questions."

   The life of one:
     1. Customer ticks a QUOTE_ITEMS request → it sits in quotesRequested.
     2. Staff press Price this (console, Harbor Haul Out, or the sheet menu) →
        adminPriceRequest journals it in manual.priced with status 'pending'.
        It is NOT a line and NOT in the total. The PDF lists it under
        "Quoted — waiting on your OK".
     3. Staff send "Here are your quotes" (buildEmailFor_ kind 'offers'). One
        button, to service-quotes.html, with the quote number and last name.
     4. The customer answers each one there (offersServe_, a POST): Accept puts
        the line on and moves the total; Decline and Call me do not. Every
        submission emails service@ once (notifyOfferDecisions_), a call loudest.
     5. Staff can answer on the customer's behalf from the console — they
        called, they said yes — or withdraw a quote to re-price it
        (adminOfferDecision).
   Which entries count as lines is offerOnQuote, in the engine, because the
   page replays the journal too and must agree. Legacy entries (no status)
   were priced before this and stay lines. */
const OFFERS_PAGE_URL = QUOTE_PAGE_URL + 'service-quotes.html';
/* Same pair as quoteLink_, so it opens nothing the quote page does not. */
function offersLink_(quoteNo, lastName) {
  const qn = String(quoteNo || '').trim(), ln = String(lastName || '').trim();
  if (!qn || !ln) return '';
  return OFFERS_PAGE_URL + '?quote=' + encodeURIComponent(qn) + '&ln=' + encodeURIComponent(ln);
}
function offersLinkFor_(d) { return offersLink_(d && d.quoteNo, d && d.lastName); }

/* For the console: everything, including who priced and who answered. */
function offersOut_(d) {
  return offersOf(d && d.manual).map(function (pr) {
    return { item: String(pr.rqLabel || ''), label: String(pr.label || ''), amt: Number(pr.amt) || 0,
      status: offerStatus(pr), pricedBy: String(pr.pricedBy || ''), pricedAt: String(pr.pricedAt || ''),
      by: String(pr.decidedBy || ''), at: String(pr.decidedAt || ''), note: String(pr.note || '') };
  });
}
/* For the customer: no staff names, no timestamps they did not make. */
function offersPublic_(d) {
  return offersOf(d && d.manual).map(function (pr) {
    return { item: String(pr.rqLabel || ''), label: String(pr.label || ''), amt: Number(pr.amt) || 0,
      status: offerStatus(pr), at: String(pr.decidedAt || '') };
  });
}

/* The PDF rows for what is quoted but not agreed. Declined ones are left off
   — the PDF is what they are buying, and a declined line is noise on it. */
function offersPdfRows_(d) {
  const open = offersOf(d && d.manual).filter(offerOpen);
  if (!open.length) return '';
  return '<tr><td colspan="2" class="sec">Quoted — waiting on your OK (not in the total)</td></tr>' +
    open.map(function (pr) {
      return '<tr><td>' + esc_(pr.label) + '</td><td class="amt">' + usd_(pr.amt) + '</td></tr>';
    }).join('');
}

/* One decision on one priced request. Pure on the payload — the callers do
   the reading, the saving and the telling — so check-quote-offers.js runs it.
   `choice`: accepted | declined | call | pending (re-open) | withdraw (take
   the price back off so it can be priced again; the request re-opens).
   Idempotent: the same answer twice changes nothing, so a retried POST or a
   double tap is harmless. */
const OFFER_NOTE_MAX_ = 1000;
function offerDecide_(d, item, choice, by, note) {
  const m = ensureManual_(d);
  const at = m.priced.findIndex(function (p) { return p && p.status && p.rqLabel === item; });
  if (at < 0) return { ok: 0, error: 'That quote is no longer open.' };
  const pr = m.priced[at];
  const was = offerStatus(pr);
  const sec = pr.sec || 'Additional services';
  d.lines = d.lines || [];
  const lineAt = function () {
    return d.lines.findIndex(function (l) { return l && l.label === pr.label && (l.sec || '') === sec; });
  };
  const takeLineOff = function () { const i = lineAt(); if (i > -1) d.lines.splice(i, 1); };
  if (choice === 'withdraw') {
    if (was === 'accepted') takeLineOff();
    m.priced.splice(at, 1);
    const rqs = String(d.quotesRequested || '').split('; ').filter(function (x) { return x; });
    if (rqs.indexOf(item) < 0) rqs.push(item);
    d.quotesRequested = rqs.join('; ');
    recomputeTotals_(d);
    return { ok: 1, changed: true, was: was, now: 'withdrawn', pr: pr };
  }
  if (['accepted', 'declined', 'call', 'pending'].indexOf(choice) < 0) return { ok: 0, error: 'Unknown answer.' };
  const nt = String(note || '').replace(/\r\n?/g, '\n').trim().slice(0, OFFER_NOTE_MAX_);
  if (was === choice && (choice !== 'call' || !nt || nt === String(pr.note || ''))) {
    return { ok: 1, changed: false, was: was, now: choice, pr: pr };
  }
  if (was === 'accepted') takeLineOff();
  pr.status = choice;
  pr.decidedAt = new Date().toISOString();
  pr.decidedBy = String(by || '');
  if (nt) pr.note = nt; else if (choice !== 'call') delete pr.note;
  if (choice === 'accepted' && lineAt() < 0) {
    /* Ahead of the Adjustments, where the replay (applyManualOps_) puts it,
       so the PDF does not reshuffle on the customer's next save. */
    let i = d.lines.findIndex(function (l) { return l && l.sec === 'Adjustments'; });
    if (i < 0) i = d.lines.length;
    d.lines.splice(i, 0, { sec: sec, label: pr.label, calc: '', amt: Number(pr.amt), desc: '' });
  }
  recomputeTotals_(d);
  return { ok: 1, changed: true, was: was, now: choice, pr: pr };
}

/* Staff answering for the customer (they rang, they said yes at the counter),
   re-opening one, or withdrawing it to price it again. Same permission as
   pricing one: it is the same piece of work. */
function adminOfferDecision(token, qn, item, choice, note) {
  const who = requireAuth_(token, 'quote');
  choice = String(choice || '');
  if (['accepted', 'declined', 'pending', 'withdraw'].indexOf(choice) < 0) return { ok: 0, error: 'Unknown answer.' };
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const r = offerDecide_(d, String(item || '').trim(), choice, who.name, note);
  if (!r.ok) return r;
  const label = r.pr.label || item;
  if (!r.changed) return { ok: 1, msg: '"' + label + '" was already ' + choice + '. Nothing changed.' };
  saveQuoteRow_(ctx);
  auditLog_(who.name, 'Quote "' + label + '" on ' + d.quoteNo + ': ' + r.was + ' → ' + r.now + ' (' + usd_(r.pr.amt) + ')');
  pingDetailTracker_(d, '');
  const what = choice === 'accepted' ? 'Accepted "' + label + '" for the customer — added at ' + usd_(r.pr.amt) + '.'
    : choice === 'declined' ? 'Marked "' + label + '" declined' + (r.was === 'accepted' ? ' — line taken off.' : '.')
    : choice === 'pending' ? 'Re-opened "' + label + '" — waiting on the customer again' + (r.was === 'accepted' ? '; line taken off.' : '.')
    : 'Withdrew "' + label + '" — the request is open again, price it afresh.';
  return { ok: 1, msg: what + ' Total ' + usd_(d.total) + '. No email sent.' };
}

/* ============ SYNCHRONY FINANCING (finance.html) ============
   Chris, Nov 2026: "I want customers to be able to apply and pay from this
   email", with an ADMIN FEE per term (FINANCING in the engine; grossed up so
   Quest nets the true amount).

   How it runs (no Synchrony API — that is on the back burner):
     1. The email's "Pay over time with Synchrony" button opens finance.html with the
        quote number and last name (financeLink_, the same pair as quoteLink_).
     2. The page reads the balance and every plan's admin fee and total
        (financeRead_), all worked out on the SERVER from what is owed now.
     3. The customer picks a plan. No account yet: the Synchrony Sport
        application opens in a new tab (step 'apply'), and they come back to
        the same link once approved.
     4. They AUTHORIZE: name and phone as on the account (what the Business
        Center's "Name & Phone Number" lookup takes), a tick box over the exact
        amount and plan, and their typed name (step 'authorize'). service@ gets
        READY TO CHARGE. We never take an account number or an SSN.
     5. Staff run the sale in the Business Center and enter its authorization
        code and reconciliation number
        in the console (adminFinanceCharge): admin fee line + payment +
        receipt in one step, and the rate disclosure flagged.
     6. The disclosure is signed in person whenever they next come in — an
        Adobe digital copy can be on file meanwhile (FINANCING.disclosureForm)
        — and staff mark it (adminFinanceDisclosure).
   Picking a plan or authorizing adds NOTHING to the quote: only the recorded
   charge does, so somebody who looks and then pays another way is untouched. */
const FINANCE_PAGE_URL = QUOTE_PAGE_URL + 'finance.html';
function financeLink_(quoteNo, lastName) {
  const qn = String(quoteNo || '').trim(), ln = String(lastName || '').trim();
  if (!FINANCING.applyUrl || !qn || !ln) return '';
  return FINANCE_PAGE_URL + '?quote=' + encodeURIComponent(qn) + '&ln=' + encodeURIComponent(ln);
}
function financeLinkFor_(d) { return isStartedQuote_(d) ? '' : financeLink_(d && d.quoteNo, d && d.lastName); }
function financeBalance_(d) { return Math.round((Number(d.total || 0) - paymentsTotal_(d)) * 100) / 100; }
/* The "Pay over time with Synchrony" button for an invoice email or a late fee
   warning: '' when there is nothing to finance (paid up, a credit), when the
   plan is already settled (charged, or authorized on today's balance — the
   page would only say "you're all set"), or when financing is off. One rule
   for every email that carries the button, so they cannot disagree. */
function financeOfferUrl_(d) {
  const url = financeLinkFor_(d);
  if (!url || !(financeBalance_(d) > 0.005)) return '';
  const f = d.finance;
  if (f && (f.charged || f.feeApplied)) return '';
  if (f && f.auth && Math.abs(Number(f.auth.base) - financeBalance_(d)) <= 0.005) return '';
  return url;
}
/* The button itself, worded the same everywhere. */
function financeButtonHtml_(url) {
  return url ? buttonHtml_(url, 'Pay over time with Synchrony', '#14293E') : '';
}

/* For the console: the plan, the customer's authorization, the charge and
   the disclosure — and what the plan comes to on what is owed NOW, so staff
   can see when a re-price has moved the balance since they authorized. */
function financeOut_(d) {
  const f = d && d.finance;
  if (!f || !f.key) return null;
  const now = financeQuote(financeBalance_(d), f.key);
  const au = f.auth || null;
  return { key: f.key, label: String(f.label || ''), pct: Number(f.pct) || 0, at: String(f.at || ''),
    applyAt: String(f.applyAt || ''),
    dismissed: f.dismissed || null,
    /* Which follow-up emails can go: the same bar the builder uses. */
    canFollow: !finFollowBlocker_(d),
    now: now ? { base: now.base, fee: now.fee, total: now.total, monthly: now.monthly, months: now.months,
      interest: now.interest, withInterest: now.withInterest } : null,
    auth: au ? { first: au.first, last: au.last, phone: au.phone, dlState: au.dlState || '', dlExp: au.dlExp || '',
                 sig: au.sig, at: au.at,
                 base: au.base, fee: au.fee, total: au.total, label: au.label, text: au.text } : null,
    /* The balance has moved since they authorized: charging the old figure
       would be wrong, charging a new one is not what they agreed to. */
    stale: !!(au && Math.abs(Number(au.base) - financeBalance_(d)) > 0.005 && !f.charged),
    charged: f.charged || null,
    feeApplied: f.feeApplied || null,
    disclosure: f.disclosure || null,
    disclosureUrl: f.charged || au ? financeDisclosureUrlFor_(d) : '' };
}
function financeDisclosureUrlFor_(d) {
  const f = (d && d.finance) || {};
  const amt = (f.charged && f.charged.amt) || (f.auth && f.auth.total) || 0;
  return financeDisclosureUrl({ quoteNo: d.quoteNo, plan: f.label || '', amount: amt });
}
/* What the customer's page needs, and nothing more. The name and phone are
   offered back to pre-fill the authorization — the same details the quote
   page already returns to anyone holding this quote number and last name. */
function financeReply_(d) {
  const bal = financeBalance_(d);
  const f = d.finance || null;
  const au = f && f.auth;
  return { ok: 1, quoteNo: d.quoteNo || '', firstName: d.firstName || '', unit: d.unit || '',
    term: docTerm_(d), balance: Math.max(0, bal), feeLabel: FINANCING.feeLabel,
    options: financeOptions(bal).map(function (o) { o.authText = financeAuthText(o); return o; }),
    disclosure: FINANCING.disclosure, monthlyNote: FINANCING.monthlyNote,
    applyUrl: FINANCING.applyUrl || '', chosen: f && f.key ? f.key : '',
    prefill: { first: d.firstName || '', last: d.lastName || '', phone: fmtPhone(String(d.phone || '')) },
    authorized: au && !(Math.abs(Number(au.base) - bal) > 0.005) ? { key: au.key, label: au.label, total: au.total, at: au.at,
      /* "12-month deferred interest" — the way the authorization sentence says it. */
      phrase: String(au.label || '').replace(/^(\d+) months — (.*)$/, function (m, n, p) { return n + '-month ' + p.toLowerCase(); }) } : null,
    charged: !!(f && f.charged),
    disclosureUrl: au || (f && f.charged) ? financeDisclosureUrlFor_(d) : '',
    feeApplied: !!(f && f.feeApplied), quoteUrl: quoteLinkFor_(d) };
}
function financeRead_(quote, ln) {
  if (!FINANCING.applyUrl) return { ok: 0, error: 'Online financing isn\'t open yet — please call us at (815) 433-2200.' };
  const ctx = offersCtx_(quote, ln);
  return ctx ? financeReply_(ctx.d) : { ok: 0, error: OFFERS_MISS_ };
}

/* The customer's two actions on finance.html, both POST only (doPost routes
   api:'finance' here), stamped _api:'finance', idempotent:
     step 'apply'     — they picked a plan and are off to the Synchrony
                        application. Recorded quietly (Activity Log only):
                        Synchrony tells the dealer about approvals itself.
     step 'authorize' — their written OK for Quest to charge the plan's total
                        to their Synchrony account. Stored word for word, with
                        the name and phone the Business Center looks them up
                        by ("Name & Phone Number"), and service@ is told once:
                        READY TO CHARGE.
   Never an account number, never an SSN: the Business Center finds them by
   name and phone, so we never hold card data. Once the charge is recorded the
   plan is settled — changing it is a phone call. */
function financeServe_(b) {
  const json = function (o) {
    o._api = 'finance';
    return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
  };
  try {
    if (!FINANCING.applyUrl) return json({ ok: 0, error: 'Online financing isn\'t open yet — please call us at (815) 433-2200.' });
    const step = String((b && b.step) || 'apply');
    if (step !== 'apply' && step !== 'authorize') return json({ ok: 0, error: 'Unknown request.' });
    const key = String((b && b.term) || '');
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) return json({ ok: 0, error: 'We\'re busy for a moment — please try again.' });
    try {
      const ctx = offersCtx_(b.quote, b.ln);
      if (!ctx) return json({ ok: 0, error: OFFERS_MISS_ });
      const d = ctx.d;
      const f0 = d.finance || null;
      const reply = function (extra) { return json(Object.assign(financeReply_(d), extra || {})); };
      if (f0 && (f0.charged || f0.feeApplied)) {
        return reply({ ok: 0, error: 'Your Synchrony plan is already set up on your ' + docTerm_(d).toLowerCase() +
          '. To change anything, please call us at (815) 433-2200.' });
      }
      const bal = financeBalance_(d);
      if (!(bal > 0.005)) return reply({ ok: 0, error: 'There is no balance left to finance on this ' + docTerm_(d).toLowerCase() + '.' });
      const q = financeQuote(bal, key);
      if (!q) return reply({ ok: 0, error: 'Pick one of the plans above.' });
      const when = new Date().toLocaleString();
      const f = d.finance = Object.assign({}, f0 || {}, { key: q.key, label: q.label, pct: q.pct, base: q.base,
        fee: q.fee, total: q.total, at: (f0 && f0.key === q.key && f0.at) || when });
      const nm = function (v) { return String(v || '').replace(/\s+/g, ' ').trim().slice(0, 60); };

      if (step === 'apply') {
        const fresh = !f0 || !f0.applyAt || f0.key !== q.key || f0.dismissed;
        f.applyAt = f.applyAt || when;
        f.applyIso = f.applyIso || new Date().toISOString();
        /* Applying again after staff marked "not financing" puts them back. */
        delete f.dismissed;
        if (fresh) {
          ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
          auditLog_('Customer', 'Went to the Synchrony application from ' + d.quoteNo + ' (' + q.label + ')');
        }
        /* The follow-up list (adminFinanceFollowups) reads this index, never
           the quotes themselves. */
        if (!f.auth) finIndexSet_(d, f);
        return reply({ msg: 'Opening the Synchrony application.' });
      }

      /* authorize */
      const first = nm(b.first), last = nm(b.last), sig = nm(b.sig);
      const phone = String(b.phone || '').replace(/\D/g, '').slice(-10);
      if (!first || !last) return reply({ ok: 0, error: 'Enter your first and last name as they appear on your Synchrony account.' });
      if (phone.length !== 10) return reply({ ok: 0, error: 'Enter the 10-digit phone number on your Synchrony account.' });
      /* Driver's license state + expiration: Synchrony verifies the sale
         against them. Never the number. An expired license is refused here —
         Synchrony would decline it, and it is better the customer hears now. */
      const dlState = String(b.dlState || '').trim().toUpperCase();
      if ((FINANCING.idStates || []).indexOf(dlState) < 0) {
        return reply({ ok: 0, error: 'Choose the state that issued your driver\'s license.' });
      }
      const dlExp = String(b.dlExp || '').trim();
      const em = dlExp.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const ey = em ? Number(em[1]) : 0, emo = em ? Number(em[2]) - 1 : 0, ed = em ? Number(em[3]) : 0;
      const expDay = new Date(ey, emo, ed);
      /* A real calendar date (no Feb 30), in a sane range. */
      const realDate = !!em && expDay.getFullYear() === ey && expDay.getMonth() === emo && expDay.getDate() === ed &&
        ey >= 2000 && ey <= 2100;
      const expEnd = realDate ? new Date(ey, emo, ed + 1) : null;   // valid through the whole expiry day
      if (!expEnd) {
        return reply({ ok: 0, error: 'Enter your driver\'s license expiration date.' });
      }
      if (expEnd.getTime() <= Date.now()) {
        return reply({ ok: 0, error: 'That driver\'s license has expired — Synchrony needs a current one. ' +
          'Questions? Call us at (815) 433-2200.' });
      }
      if (b.agree !== true) return reply({ ok: 0, error: 'Tick the box to authorize the charge.' });
      if (!sig) return reply({ ok: 0, error: 'Type your full name to sign.' });
      const text = financeAuthText(q);
      const prev = f0 && f0.auth;
      const same = prev && prev.key === q.key && Math.abs(Number(prev.base) - q.base) < 0.005 &&
        prev.first === first && prev.last === last && prev.phone === phone && prev.sig === sig &&
        prev.dlState === dlState && prev.dlExp === dlExp;
      if (!same) {
        f.auth = { key: q.key, label: q.label, base: q.base, fee: q.fee, total: q.total, first: first, last: last,
          phone: phone, dlState: dlState, dlExp: dlExp, sig: sig, agree: true, text: text, at: when };
        ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
        invalidateStorageView_();
        auditLog_('Customer', 'Authorized a Synchrony charge on ' + d.quoteNo + ': ' + usd_(q.total) + ', ' + q.label +
          ' (' + FINANCING.feeLabel.toLowerCase() + ' ' + usd_(q.fee) + '), signed "' + sig + '"');
        notifyFinanceAuth_(ctx, f.auth, prev);
      }
      finIndexDrop_(d.quoteNo);
      return reply({ msg: 'Thank you — you\'ve authorized ' + usd_(q.total) + ' on the ' + q.months + '-month plan. ' +
        'We\'ll run it on your Synchrony account and email your receipt.' });
    } finally { lock.releaseLock(); }
  } catch (err) {
    console.error('Finance request failed: ' + err);
    return json({ ok: 0, error: 'Something went wrong saving that — please call us at (815) 433-2200.' });
  }
}

/* One email to the office per authorization (never the customer): everything
   staff need to find the account in the Business Center and run it. */
function notifyFinanceAuth_(ctx, au, prev) {
  try {
    const d = ctx.d;
    const name = [d.firstName, d.lastName].filter(Boolean).join(' ');
    const subject = 'READY TO CHARGE — Synchrony ' + usd_(au.total) + ' · ' + (d.quoteNo || '') + ' · ' + (name || '');
    const body = [
      'The customer authorized a Synchrony charge online.' + (prev ? ' (This replaces their earlier authorization.)' : ''),
      '',
      'Look them up in the Business Center by NAME & PHONE NUMBER:',
      '  First name: ' + au.first,
      '  Last name:  ' + au.last,
      '  Phone:      ' + fmtPhone(au.phone),
      '',
      'Driver\'s license (Synchrony verifies the sale against it):',
      '  State:      ' + (au.dlState || '—'),
      '  Expires:    ' + (au.dlExp || '—'),
      '',
      'Plan:        ' + au.label,
      'Balance:     ' + usd_(au.base),
      FINANCING.feeLabel + ':   ' + usd_(au.fee),
      'CHARGE:      ' + usd_(au.total),
      '',
      'They agreed: "' + au.text + '"',
      'Signed (typed): ' + au.sig + ' — ' + au.at,
      '',
      'Then in the console: open the quote, enter the Synchrony authorization code and reconciliation number,',
      'and press "Record the Synchrony charge".',
      'That adds the admin fee, records the payment and emails their receipt. The rate disclosure is then flagged',
      'until they sign it in person.',
      '',
      'Quote #:  ' + (d.quoteNo || ''),
      'Email:    ' + (d.email || '—'),
      '', 'Open it: ' + QUOTE_PAGE_URL + 'admin/?q=' + encodeURIComponent(d.quoteNo || '')
    ].join('\n');
    const opts = { name: 'Quest Winter Quotes' };
    if (FROM_ALIAS) { opts.from = FROM_ALIAS; GmailApp.sendEmail(NOTIFY_EMAIL, subject, body, opts); }
    else MailApp.sendEmail(NOTIFY_EMAIL, subject, body, opts);
  } catch (e) { console.error('Finance notice failed for ' + (ctx && ctx.d && ctx.d.quoteNo) + ': ' + e); }
}

/* Staff, after running the sale in the Synchrony Business Center: ONE step
   that adds the admin fee line, records the payment (method names the plan
   and Synchrony's authorization code), saves once, emails the receipt and flags the rate
   disclosure for signing in person.

   It refuses rather than guess:
     - no authorization code or reconciliation number — Synchrony's two
       references for the sale, and the only link between our payment and
       theirs (Chris, Nov 2026: Synchrony has no "approval number");
     - the balance has moved since the customer authorized — they agreed to a
       figure, and this would charge a different one. They re-authorize at the
       same link, or staff take it by phone (byPhone);
     - already recorded (a second press would double the payment).
   byPhone: the customer gave the OK on the phone instead of online. Staff
   tick it; it is recorded with their name. */
/* `recon` is last, after the older arguments, so a console tab opened before
   it existed sends nothing there and is refused with a clear message rather
   than having its tick boxes read as the number. */
function adminFinanceCharge(token, qn, code, byPhone, sendReceipt, recon) {
  const who = requireAuth_(token, 'pay');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const f = d.finance;
  if (!f || !f.key) return { ok: 0, error: 'The customer has not picked a Synchrony plan.' };
  if (f.charged) return { ok: 0, error: 'Already recorded: ' + usd_(f.charged.amt) + ', authorization ' + f.charged.code +
    ' (' + f.charged.at + '). Nothing was added.' };
  const appr = String(code || '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{3,20}$/.test(appr)) return { ok: 0, error: 'Enter the authorization code from the Synchrony sale.' };
  const rec = typeof recon === 'string' ? recon.trim().toUpperCase() : '';
  if (!/^[A-Z0-9-]{3,30}$/.test(rec)) return { ok: 0, error: 'Enter the reconciliation number from the Synchrony sale.' };
  const bal = financeBalance_(d);
  const au = f.auth || null;
  if (!au && !byPhone) return { ok: 0, error: 'They have not authorized it online. If they gave you the OK on the phone, tick "Authorized by phone".' };
  if (au && !byPhone && Math.abs(Number(au.base) - bal) > 0.005) {
    return { ok: 0, error: 'The balance has changed since they authorized (' + usd_(au.base) + ' then, ' + usd_(bal) +
      ' now). Ask them to authorize again at the same link, or get their OK by phone and tick "Authorized by phone".' };
  }
  /* The old fee-only button may already have put the fee on: then the
     balance already includes it and is the amount charged. */
  let fee = 0, amt;
  if (f.feeApplied) {
    amt = bal;
  } else {
    const q = financeQuote(bal, f.key);
    if (!q) return { ok: 0, error: 'Nothing is owed, so there is nothing to charge.' };
    fee = q.fee; amt = q.total;
    const label = FINANCING.feeLabel + ' — Synchrony ' + q.label.toLowerCase();
    d.lines = d.lines || [];
    d.lines.push({ sec: 'Adjustments', label: label, calc: '', amt: fee, desc: '' });
    ensureManual_(d).adjustments.push({ label: label, amt: fee });
    recomputeTotals_(d);
    f.feeApplied = { amt: fee, base: q.base, total: q.total, at: new Date().toLocaleString(), by: who.name };
  }
  const method = 'Synchrony ' + (f.label || '').split(' — ')[0] + ' — auth ' + appr + ', recon ' + rec;
  d.payments = d.payments || [];
  d.payments.push({ amt: amt, method: method, date: new Date().toLocaleDateString(),
                    at: new Date().toISOString(), by: who.name });
  f.charged = { amt: amt, fee: fee, code: appr, recon: rec, at: new Date().toLocaleString(), by: who.name,
                authorized: au && !byPhone ? 'online' : 'phone' };
  /* Signed digitally already? Keep it; the in-person copy is still owed. */
  f.disclosure = f.disclosure && f.disclosure.state === 'digital' ? f.disclosure : { state: 'needed', at: f.charged.at };
  const paid = paymentsTotal_(d);
  const left = Number(d.total || 0) - paid;
  const status = left < -0.005 ? 'CREDIT DUE ' + usd_(-left) : left <= 0.005 ? 'Paid in full' : 'Payment received — balance ' + usd_(left);
  const pdfUrl = saveQuoteRow_(ctx, status);
  finIndexDrop_(d.quoteNo);
  auditLog_(who.name, 'Synchrony charge ' + usd_(amt) + ' on ' + d.quoteNo + ' (' + f.label + ', authorization ' + appr + ', reconciliation ' + rec +
    (fee ? ', ' + FINANCING.feeLabel.toLowerCase() + ' ' + usd_(fee) : '') + ', authorized ' + f.charged.authorized + ') → ' + status);
  let receiptMsg = '';
  if (sendReceipt && d.email) {
    sendCustomerEmail_(d, '', false, { amt: amt, method: method });
    followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, 'receipt', who.name));
    receiptMsg = ' Receipt emailed to ' + d.email + '.';
  }
  sendNotification_(d, ctx.sh.getName(), true, pdfUrl);
  return { ok: 1, msg: 'Recorded the Synchrony charge of ' + usd_(amt) + (fee ? ' (includes the ' + usd_(fee) + ' admin fee)' : '') +
    ' — ' + status + '.' + receiptMsg + ' Rate disclosure flagged until they sign it in person.' };
}

/* The rate disclosure: 'digital' (they signed the Adobe copy), 'inperson'
   (signed at the counter — done), or 'needed' (undo). Shown at the top of the
   quote in the console until it is signed in person. */
function adminFinanceDisclosure(token, qn, state) {
  const who = requireAuth_(token, 'pay');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const f = d.finance;
  if (!f || !f.key) return { ok: 0, error: 'No Synchrony plan on this quote.' };
  const st = String(state || '');
  if (['needed', 'digital', 'inperson'].indexOf(st) < 0) return { ok: 0, error: 'Unknown disclosure state.' };
  f.disclosure = { state: st, at: new Date().toLocaleString(), by: who.name };
  ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  auditLog_(who.name, 'Synchrony rate disclosure on ' + d.quoteNo + ': ' + st);
  return { ok: 1, msg: st === 'inperson' ? 'Rate disclosure signed in person — done.'
    : st === 'digital' ? 'Digital copy on file. Still to sign in person.' : 'Marked as still to sign.' };
}

/* ============ SYNCHRONY FOLLOW-UPS ============
   Who clicked "Apply for Synchrony" and has not authorized. Kept as one small
   Script Property (FIN_APPLIED_KEY_) — quote number → name, phone, plan and
   when — so the list never reads a quote payload: walking every payload is
   what once made the console time out (CLAUDE.md §7). Customer details in a
   Script Property, never in the repo. Added on 'apply'; removed on authorize,
   on a recorded charge, and on "Not financing". */
const FIN_APPLIED_KEY_ = 'FIN_APPLIED';
const FIN_FOLLOW_AFTER_MS_ = 24 * 3600 * 1000;   // Chris: a day after applying
function finIndexRead_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(FIN_APPLIED_KEY_) || '{}') || {}; }
  catch (e) { return {}; }
}
function finIndexWrite_(m) { PropertiesService.getScriptProperties().setProperty(FIN_APPLIED_KEY_, JSON.stringify(m)); }
function finIndexSet_(d, f) {
  const m = finIndexRead_();
  const qn = String(d.quoteNo || '');
  if (!qn) return;
  const was = m[qn];
  m[qn] = { at: (was && was.at) || f.applyIso || new Date().toISOString(), plan: String(f.label || ''),
    first: String(d.firstName || ''), last: String(d.lastName || ''), phone: fmtPhone(String(d.phone || '')) };
  finIndexWrite_(m);
}
function finIndexDrop_(qn) {
  const m = finIndexRead_();
  if (!Object.prototype.hasOwnProperty.call(m, String(qn || ''))) return;
  delete m[String(qn)];
  finIndexWrite_(m);
}
/* Can the follow-up email go to this quote? '' when yes. */
function finFollowBlocker_(d) {
  const f = d && d.finance;
  if (!d || isStartedQuote_(d)) return 'This is an unfinished quote.';
  if (!f || !f.key) return 'They have not picked a Synchrony plan.';
  if (f.charged) return 'The Synchrony charge is already recorded.';
  if (f.auth && Math.abs(Number(f.auth.base) - financeBalance_(d)) <= 0.005) return 'They have already authorized it — nothing to chase.';
  if (!(financeBalance_(d) > 0.005)) return 'Nothing is owed.';
  if (!financeLinkFor_(d)) return 'No link to send them to (online financing off, or no last name on the quote).';
  return '';
}
/* The console list: due (applied a day or more ago) oldest first, and how
   many are still inside their first day. Reads the index only. */
function adminFinanceFollowups(token) {
  requireAuth_(token, 'view');
  const m = finIndexRead_();
  const now = Date.now();
  const due = [];
  let recent = 0;
  Object.keys(m).forEach(function (qn) {
    const e = m[qn] || {};
    const t = Date.parse(e.at);
    if (!isFinite(t)) return;
    if (now - t < FIN_FOLLOW_AFTER_MS_) { recent++; return; }
    due.push({ qn: qn, name: [e.last, e.first].filter(Boolean).join(', '), first: e.first || '', last: e.last || '',
      phone: fmtPhone(String(e.phone || '')), plan: e.plan || '', at: e.at, days: Math.floor((now - t) / 86400000) });
  });
  due.sort(function (a, b) { return Date.parse(a.at) - Date.parse(b.at); });
  return { ok: 1, due: due, recent: recent };
}
/* "Not financing": off the list, and the follow-up buttons go. Applying
   again puts them back. */
function adminFinanceDismiss(token, qn) {
  const who = requireAuth_(token, 'email');
  const ctx = findQuoteCtx_(qn);
  if (ctx && ctx.d.finance) {
    ctx.d.finance.dismissed = { at: new Date().toLocaleString(), by: who.name };
    ctx.sh.getRange(ctx.rowNum, COL.PAYLOAD).setValue(JSON.stringify(ctx.d));
  }
  finIndexDrop_(qn);
  auditLog_(who.name, 'Synchrony follow-up closed for ' + qn + ' — not financing');
  return { ok: 1, msg: 'Off the Synchrony follow-up list.' };
}

/* The customer's quote, found by number and checked against the last name —
   the same pair that opens it on the quote page. One error for every miss, so
   the page cannot be used to learn which half was wrong. */
const OFFERS_MISS_ = 'We couldn\'t find that quote. Check the quote number and last name, or call us at (815) 433-2200.';
function offersCtx_(quote, ln) {
  const qn = normalizeQuoteNo(String(quote || '')) || String(quote || '').trim().toUpperCase();
  const last = String(ln || '').trim().toLowerCase();
  if (!qn || !last) return null;
  const ctx = findQuoteCtx_(qn);
  if (!ctx || isStartedQuote_(ctx.d)) return null;
  if (!lastNameMatches_(ctxCell_(ctx, COL.LAST), last, ctx.d)) return null;
  return ctx;
}
function offersReply_(d) {
  return { ok: 1, quoteNo: d.quoteNo || '', firstName: d.firstName || '', unit: d.unit || '',
    term: docTerm_(d), total: usd_(Number(d.total || 0)), offers: offersPublic_(d), quoteUrl: quoteLinkFor_(d) };
}
function offersRead_(quote, ln) {
  const ctx = offersCtx_(quote, ln);
  return ctx ? offersReply_(ctx.d) : { ok: 0, error: OFFERS_MISS_ };
}

/* The customer's answers — ALL of them, in one POST (doPost routes
   api:'offers' here). Chris, Nov 2026: one tap per quote, a few seconds each,
   and an email to service@ per tap, was "maddening". So the page now collects
   a choice per quote and sends them together: `answers: [{item, choice}]`
   plus one optional question. One lock, one read, one save (one PDF rebuild —
   the slow part), one email to the office summarising everything. A single
   {item, choice} body (the first version of the page, still open in somebody's
   tab) is read as a list of one.

   POST only; a GET cannot reach it, so a link scanner cannot accept anything.
   Accepted is final from this side — once it is on the quote, changing it is
   a phone call, because the work may already be booked. Idempotent per item:
   a resend changes nothing and tells nobody. */
const OFFER_CUSTOMER_CHOICES_ = ['accepted', 'declined', 'call'];
function offersServe_(b) {
  /* Stamped, like the console's _api:'console': a POST lost in transit lands on
     doGet and the quote loader answers it, and the page must be able to tell
     that answer from ours. */
  const json = function (o) {
    o._api = 'offers';
    return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
  };
  try {
    const raw = Array.isArray(b && b.answers) ? b.answers : [{ item: b && b.item, choice: b && b.choice }];
    const seen = {};
    const answers = raw.slice(0, 50).map(function (a) {
      return { item: String((a && a.item) || '').trim(), choice: String((a && a.choice) || '') };
    }).filter(function (a) {
      if (!a.item || seen[a.item]) return false;
      seen[a.item] = 1;
      return true;
    });
    if (!answers.length) return json({ ok: 0, error: 'Pick Accept, Decline or Call me for at least one quote.' });
    if (answers.some(function (a) { return OFFER_CUSTOMER_CHOICES_.indexOf(a.choice) < 0; })) {
      return json({ ok: 0, error: 'Pick Accept, Decline or Call me.' });
    }
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) return json({ ok: 0, error: 'We\'re busy for a moment — please try again.' });
    try {
      const ctx = offersCtx_(b.quote, b.ln);
      if (!ctx) return json({ ok: 0, error: OFFERS_MISS_ });
      const d = ctx.d;
      const term = docTerm_(d).toLowerCase();
      const done = [], skipped = [];
      answers.forEach(function (a) {
        const cur = offersOf(d.manual).filter(function (p) { return p.rqLabel === a.item; })[0];
        if (!cur) { skipped.push(a.item + ' — no longer open'); return; }
        if (offerStatus(cur) === 'accepted' && a.choice !== 'accepted') {
          skipped.push((cur.label || a.item) + ' — already accepted; call us to change it');
          return;
        }
        const r = offerDecide_(d, a.item, a.choice, 'Customer', a.choice === 'call' ? b.note : '');
        if (r.ok && r.changed) done.push({ pr: r.pr, was: r.was, choice: a.choice });
      });
      if (done.length) {
        /* The status column says where the quote stands in money and
           placement; answers about add-ons must not overwrite it. */
        const prevStatus = String(ctxCell_(ctx, COL.STATUS) || '');
        saveQuoteRow_(ctx, prevStatus || undefined);
        invalidateStorageView_();   // not a console call, so nothing else drops the cached lists
        auditLog_('Customer', 'Answered ' + done.length + ' quote(s) on ' + d.quoteNo + ': ' +
          done.map(function (x) { return '"' + x.pr.label + '" ' + x.was + ' → ' + x.choice + ' (' + usd_(x.pr.amt) + ')'; }).join('; '));
        notifyOfferDecisions_(ctx, done, String(b.note || '').trim());
        const nm = [d.firstName, d.lastName].filter(Boolean).join(' ');
        pingDetailTracker_(d, nm + ' answered: ' + done.map(function (x) {
          return (x.pr.label || x.pr.rqLabel) + ' ' + ({ accepted: 'accepted', declined: 'declined', call: '— call me' })[x.choice];
        }).join('; ') + ' (' + d.quoteNo + ')');
      }
      const n = function (c) { return done.filter(function (x) { return x.choice === c; }).length; };
      const bits = [];
      if (n('accepted')) bits.push(n('accepted') + ' accepted — your ' + term + ' total is now ' + usd_(d.total));
      if (n('declined')) bits.push(n('declined') + ' declined');
      if (n('call')) bits.push('we\'ll call you' + (d.phone ? ' at ' + fmtPhone(String(d.phone)) : '') + ' about ' + n('call'));
      const msg = done.length ? 'Thanks — ' + bits.join('; ') + '.' : 'Nothing changed — those answers were already saved.';
      const out = Object.assign(offersReply_(d), { msg: msg });
      if (skipped.length) out.warn = 'Not changed: ' + skipped.join('; ') + '. Questions? (815) 433-2200.';
      return json(out);
    } finally { lock.releaseLock(); }
  } catch (err) {
    console.error('Offer answer failed: ' + err);
    return json({ ok: 0, error: 'Something went wrong saving that — please call us at (815) 433-2200.' });
  }
}

/* Tell the office — ONE email per submission, however many quotes were
   answered in it. A call request is somebody waiting by the phone, so it leads
   the subject when there is one. Staff-only (NOTIFY_EMAIL); never the customer. */
function notifyOfferDecisions_(ctx, done, note) {
  try {
    const d = ctx.d;
    const name = [d.firstName, d.lastName].filter(Boolean).join(' ');
    const of = function (c) { return done.filter(function (x) { return x.choice === c; }); };
    const calls = of('call'), acc = of('accepted'), dec = of('declined');
    const parts = [];
    if (acc.length) parts.push(acc.length + ' accepted');
    if (dec.length) parts.push(dec.length + ' declined');
    if (calls.length) parts.push(calls.length + ' call');
    const head = calls.length ? 'CALL REQUESTED' : 'Quotes answered';
    const subject = head + ' — ' + (d.quoteNo || '') + ' · ' + (name || '') + ' (' + parts.join(', ') + ')';
    const row = function (x) { return '  • ' + (x.pr.label || x.pr.rqLabel || '') + ' — ' + usd_(x.pr.amt); };
    const lines = [calls.length ? 'The customer answered their quotes online and asked us to call them. Please call.'
      : 'The customer answered their quotes online.', ''];
    if (acc.length) lines.push('ACCEPTED (now lines on the ' + docTerm_(d).toLowerCase() + '):', acc.map(row).join('\n'), '');
    if (calls.length) lines.push('CALL ME, I HAVE QUESTIONS:', calls.map(row).join('\n'), '');
    if (dec.length) lines.push('DECLINED (nothing added):', dec.map(row).join('\n'), '');
    if (note && calls.length) lines.push('Their question: ' + note, '');
    lines.push(
      'Quote #:  ' + (d.quoteNo || ''),
      'Customer: ' + (name || '—'),
      'Phone:    ' + (fmtPhone(String(d.phone || ctxCell_(ctx, COL.PHONE) || '')) || '—'),
      'Email:    ' + (d.email || '—'),
      'Unit:     ' + (d.unit || '—') + (d.ymm ? '  (' + d.ymm + ')' : ''),
      'Total:    ' + usd_(Number(d.total || 0)),
      '', 'Open it: ' + QUOTE_PAGE_URL + 'admin/?q=' + encodeURIComponent(d.quoteNo || ''));
    const body = lines.join('\n');
    /* A detail line among the answers copies the detailer in (DETAIL_NOTIFY_EMAIL). */
    const detail = done.some(function (x) { return DETAIL_TRACKER_WORDS_.test(String(x.pr.rqLabel || x.pr.label || '')); });
    const opts = { name: 'Quest Winter Quotes' };
    if (detail) opts.cc = DETAIL_NOTIFY_EMAIL;
    if (FROM_ALIAS) { opts.from = FROM_ALIAS; GmailApp.sendEmail(NOTIFY_EMAIL, subject, body, opts); }
    else MailApp.sendEmail(NOTIFY_EMAIL, subject, body, opts);
  } catch (e) { console.error('Offer notice failed for ' + (ctx && ctx.d && ctx.d.quoteNo) + ': ' + e); }
}

/* ============ SEASON-DONE SURVEY (from the quote email) ============ */
function applySeasonDone_(d, choice, doneDate, note) {
  d.seasonDone = { choice: choice, date: doneDate || '', note: String(note || '').trim(), at: new Date().toLocaleString() };
  // Late Retrieval Surcharge applies when the customer says they'll finish after Nov 15
  const RULE = (d.season && d.season.lateRetrievalLabel) || 'Late retrieval surcharge (after Nov 15)';
  const AMT = (d.season && Number(d.season.lateRetrievalFee)) || 225;
  const m = ensureManual_(d);
  const hasSurcharge = (d.lines || []).some(function (l) { return l.label === RULE; });
  let afterCutoff = false;
  if (choice === 'date' && doneDate) {
    const dt = new Date(doneDate);
    const cut = new Date(dt.getFullYear(), 10, 15); // Nov 15 of the stated year
    if (!isNaN(dt.getTime()) && dt > cut) afterCutoff = true;
  }
  if (afterCutoff && !hasSurcharge) {
    d.lines = d.lines || [];
    d.lines.push({ sec: 'Adjustments', label: RULE, calc: '', amt: AMT, desc: '' });
    m.adjustments.push({ label: RULE, amt: AMT });
    recomputeTotals_(d);
  } else if (!afterCutoff && hasSurcharge) {
    // customer changed their answer to an on-time date — remove a previously auto-added surcharge
    d.lines = d.lines.filter(function (l) { return l.label !== RULE; });
    m.adjustments = m.adjustments.filter(function (a) { return a.label !== RULE; });
    recomputeTotals_(d);
  }
  return afterCutoff;
}

function adminSetSeasonDone(token, qn, choice, doneDate, note) {
  const who = requireAuth_(token, 'adjust');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const after = applySeasonDone_(d, choice, doneDate, note);
  saveQuoteRow_(ctx);
  auditLog_(who.name, 'Season-done set on ' + d.quoteNo + ': ' + choice + (doneDate ? ' ' + doneDate : '') + (after ? ' (surcharge applied)' : ''));
  return { ok: 1, msg: 'Saved' + (after ? ' — late retrieval surcharge applied. New total ' + usd_(d.total) + '.' : '.') + ' No email sent.' };
}

function adminEditLine(token, qn, idx, action, newAmt, newLabel) {
  const who = requireAuth_(token, 'adjust');
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  d.lines = d.lines || [];
  idx = Math.floor(Number(idx));
  if (!(idx >= 0 && idx < d.lines.length)) return { ok: 0, error: 'Bad line number.' };
  const line = d.lines[idx];
  const m = ensureManual_(d);
  /* The slipholder discount is not a journal line like the rest: it is
     rebuilt from manual.hho every time totals are. Deleting or editing it
     here is the same decision as the Heritage Harbor card's Remove / Approve. */
  if (line.hho) {
    const r = hhoLineEdit_(d, action === 'delete' ? 'delete' : 'edit', newAmt, who.name);
    if (!r.ok) return r;
    saveQuoteRow_(ctx);
    auditLog_(who.name, 'Slipholder discount on ' + d.quoteNo + ': ' + r.msg);
    return { ok: 1, msg: r.msg + ' No email sent yet.' };
  }
  if (action === 'delete') {
    if (line.sec === 'Adjustments') {
      const ai = m.adjustments.findIndex(function (a) { return a.label === line.label; });
      if (ai > -1) m.adjustments.splice(ai, 1);
    } else {
      const orig = originalLabelFor_(m, line.label);
      m.edits = m.edits.filter(function (e2) { return e2.label !== orig; });
      m.removed.push(orig);
    }
    d.lines.splice(idx, 1);
    recomputeTotals_(d);
    saveQuoteRow_(ctx);
    auditLog_(who.name, 'Line removed on ' + d.quoteNo + ': "' + line.label + '"');
    return { ok: 1, msg: 'Removed "' + line.label + '" — new total ' + usd_(d.total) + '. No email sent yet.' };
  }
  const a = Number(String(newAmt).replace(/[$,\s]/g, ''));
  if (!isFinite(a)) return { ok: 0, error: 'Enter a valid amount.' };
  const nl = String(newLabel || '').trim();
  if (line.sec === 'Adjustments') {
    const adj = m.adjustments.find(function (x) { return x.label === line.label; });
    if (adj) { adj.amt = a; if (nl) adj.label = nl; }
  } else {
    const orig = originalLabelFor_(m, line.label);
    let e2 = m.edits.find(function (x) { return x.label === orig; });
    if (!e2) { e2 = { label: orig }; m.edits.push(e2); }
    e2.newAmt = a;
    if (nl) e2.newLabel = nl;
  }
  line.amt = a; line.calc = '';
  if (nl) line.label = nl;
  recomputeTotals_(d);
  saveQuoteRow_(ctx);
  auditLog_(who.name, 'Line edited on ' + d.quoteNo + ': "' + line.label + '" -> ' + usd_(a));
  return { ok: 1, msg: 'Updated — new total ' + usd_(d.total) + '. No email sent yet.' };
}

/* ---- admin-only: roster management ---- */
/* Anyone signed in can SEE the pause — the banner has to show for everyone or
   it does not do its job. Only an admin can change it. */
function adminAutoPause(token) {
  requireAuth_(token, 'view');
  /* The console shows this: "running again, but nothing automatic until the
     29th" is a different state from "running", and staff who cannot see it
     will report the reminders as broken. */
  return Object.assign({ ok: 1 }, autoPauseState_(),
    { cooldown: autoPauseCooldown_(REMINDER_AFTER_DAYS * 24 * 60 * 60 * 1000) });
}
function adminSetAutoPause(token, on, reason) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  const prev = autoPauseState_();
  /* Only a real pause->running transition restarts the clocks. Clicking
     "resume" on something already running must not buy another ten days of
     silence, and starting a pause clears the last resume rather than leaving a
     stale one to expire mid-pause. */
  const resuming = prev.on && !on;
  const state = {
    on: !!on,
    reason: String(reason || '').slice(0, 200),
    by: who.name,
    at: new Date().toLocaleString(),
    resumedAt: on ? '' : (resuming ? new Date().toISOString() : (prev.resumedAt || ''))
  };
  PropertiesService.getScriptProperties().setProperty(AUTO_PAUSE_KEY_, JSON.stringify(state));
  auditLog_(who.name, 'AUTOMATIC EMAILS ' + (state.on ? 'PAUSED' : 'RESUMED') +
    (state.reason ? ' — ' + state.reason : ''));
  /* Worth an alert: this is a change to whether the system talks to customers
     at all, and the person who needs to know is not always the person who did
     it. Internal only — never near a customer address. */
  try {
    MailApp.sendEmail(NOTIFY_EMAIL,
      'Winter quotes: automatic customer emails ' + (state.on ? 'PAUSED' : 'resumed'),
      (state.on
        ? 'The 10-day quote reminder and the 24h lead follow-up are now PAUSED.\n\n'
        : 'The 10-day quote reminder and the 24h lead follow-up are running again.\n\n' +
          (resuming
            ? 'Both clocks restart from now, so nothing automatic goes out for another ' +
              REMINDER_AFTER_DAYS + ' days (' + LEAD_FOLLOWUP_AFTER_HOURS + ' hours for leads). ' +
              'Nobody gets an updated quote and a reminder about it in the same week.\n\n'
            : '')) +
      'By: ' + state.by + '\nWhen: ' + state.at +
      (state.reason ? '\nReason: ' + state.reason : '') +
      '\n\nStaff can still send emails by hand from the console; this only affects the two automatic sends.');
  } catch (e) { console.error('Pause notice failed: ' + e); }
  return Object.assign({ ok: 1 }, state,
    { cooldown: autoPauseCooldown_(REMINDER_AFTER_DAYS * 24 * 60 * 60 * 1000) });
}

function adminListStaff(token) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  const roster = getStaff_();
  return { ok: 1, staff: Object.keys(roster).map(function (n) {
    return { name: n, admin: !!roster[n].admin, perms: resolvedPerms_(roster[n]) };
  }) };
}
function adminSetPerm(token, name, perm, value) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  const roster = getStaff_();
  if (!roster[name]) return { ok: 0, error: 'No such person.' };
  if (perm === 'admin') {
    /* Same lockout hazard as removal: the console cannot recover a roster with
       no admins left in it. */
    if (!value && roster[name].admin && adminCount_(roster, name) === 0) {
      return { ok: 0, error: 'That is the last admin account. Make someone else an admin first.' };
    }
    roster[name].admin = !!value;
  }
  else { roster[name].perms = roster[name].perms || {}; roster[name].perms[perm] = value ? 1 : 0; }
  saveStaff_(roster);
  auditLog_(who.name, 'Permission "' + perm + '" for ' + name + ' set to ' + (value ? 'ON' : 'OFF'));
  return { ok: 1 };
}
/* A PIN is the ONLY credential on this console -- adminAuth looks the person
 * up BY pin, so two people sharing one would silently sign the second one in
 * as the first. Always mint through here. */
function freshPin_(roster) {
  const taken = {};
  Object.keys(roster).forEach(function (n) { taken[String(roster[n].pin)] = 1; });
  for (let i = 0; i < 500; i++) {
    const pin = String(Math.floor(1000 + Math.random() * 9000));
    if (!taken[pin]) return pin;
  }
  throw new Error('Could not find an unused PIN — the roster is implausibly large.');
}

/* How many admins would remain if `excluding` were removed or demoted. Guards
 * against the one mistake that cannot be undone from the console: leaving the
 * roster with nobody who can administer it. */
function adminCount_(roster, excluding) {
  return Object.keys(roster).filter(function (n) {
    return n !== excluding && roster[n].admin;
  }).length;
}

/* Drop every live session belonging to a person. requireAuth_ already refuses
 * a session whose roster entry is gone ("Account removed."), so this is belt
 * and braces -- but it also stops dead SESS_ properties accumulating. */
function revokeSessions_(name) {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  let n = 0;
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('SESS_') !== 0) return;
    try {
      if (JSON.parse(all[k]).name === name) { props.deleteProperty(k); n++; }
    } catch (e) {}
  });
  return n;
}

/* ================= RESTORE FROM A DAILY BACKUP =================
 * dailyBackup() emails a full .xlsx of this spreadsheet every evening. This is
 * the way back in when something goes wrong: upload one of those files and put
 * quotes back.
 *
 * Admin only, and deliberately a two-step: upload shows you a comparison and
 * writes nothing, then you choose what to restore. The rules that keep it from
 * making a bad day worse:
 *
 *  - A LIVE QUOTE IS NEVER DELETED. Restoring only ever writes rows the backup
 *    knows about. A quote taken since the backup stays exactly where it is,
 *    whichever mode you pick, so a restore can never lose newer work.
 *  - A SNAPSHOT OF THE CURRENT SHEET IS SAVED FIRST, to Drive, every time. The
 *    restore is itself undoable.
 *  - The default mode only fills in quotes that are MISSING. Overwriting rows
 *    that still exist is a separate, explicit choice.
 */
const BACKUP_TMP_PREFIX_ = 'Quest restore source — ';

/* ONE-TIME, run from the Apps Script editor after the restore feature is
 * pushed and BEFORE it is deployed. See docs/BACKUP-RESTORE.md.
 *
 * Reading an uploaded backup needs two things this script had never done:
 * open a spreadsheet by id (rather than the bound one), and upload to the
 * Drive API. Both widen the OAuth scopes Apps Script infers, and this web app
 * runs as the deploying user with anonymous access -- so a scope waiting on
 * approval can take the CUSTOMER page down, not just this feature. Running
 * this once triggers the approval prompt while nothing is live yet.
 *
 * Touches nothing: it reopens this same spreadsheet read-only and asks Drive
 * who we are. */
function checkRestoreAccess() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const again = SpreadsheetApp.openById(ss.getId());
  console.log('1/2 Sheets: reopened "' + again.getName() + '" by id — OK.');
  const res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/about?fields=user', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    console.log('2/2 Drive API returned ' + res.getResponseCode() + ' — NOT ready. ' + res.getContentText().slice(0, 200));
    return;
  }
  console.log('2/2 Drive API: OK.');
  console.log('Both permissions are granted. The backup restore will work — safe to deploy.');
}

/* Upload bytes to Drive and let Drive convert them into a Sheet on the way in.
 * Apps Script cannot read .xlsx directly; this is the conversion step. Uses the
 * same OAuth token and Drive access the daily backup already relies on, so it
 * introduces no new Google permission. */
function uploadAsSheet_(blob, name) {
  const boundary = 'quest' + Utilities.getUuid();
  const meta = { name: name, mimeType: 'application/vnd.google-apps.spreadsheet' };
  const head = '--' + boundary + '\r\n' +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) + '\r\n' +
    '--' + boundary + '\r\n' +
    'Content-Type: ' + (blob.getContentType() || 'application/octet-stream') + '\r\n\r\n';
  const tail = '\r\n--' + boundary + '--\r\n';
  const bytes = Utilities.newBlob(head).getBytes()
    .concat(blob.getBytes())
    .concat(Utilities.newBlob(tail).getBytes());
  const res = UrlFetchApp.fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true', {
      method: 'post',
      contentType: 'multipart/related; boundary=' + boundary,
      payload: Utilities.newBlob(bytes).getBytes(),
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      muteHttpExceptions: true
    });
  if (res.getResponseCode() >= 300) {
    throw new Error('Drive could not read that file (' + res.getResponseCode() + '). ' +
      'Make sure it is one of the .xlsx backups from the nightly email, not a PDF or a screenshot.');
  }
  return JSON.parse(res.getContentText()).id;
}

/* Every quote row in a spreadsheet, keyed by quote number. Works on the live
 * sheet and on a converted backup alike -- same shape, same column order. */
function readQuoteRows_(ss) {
  const out = {};
  ss.getSheets().forEach(function (sh) {
    if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
    const last = sh.getLastRow();
    if (last < 2) return;
    const vals = sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
    vals.forEach(function (row, i) {
      const qn = String(row[COL.QN - 1] || '').trim();
      if (!qn) return;
      out[qn] = { tab: sh.getName(), row: row, rowNum: i + 2 };
    });
  });
  return out;
}

function backupSummaryFor_(liveRows, backRows) {
  const missing = [], differ = [], same = [], newer = [];
  Object.keys(backRows).forEach(function (qn) {
    const b = backRows[qn], l = liveRows[qn];
    if (!l) { missing.push({ quoteNo: qn, tab: b.tab, total: Number(b.row[COL.TOTAL - 1] || 0) }); return; }
    const bp = String(b.row[COL.PAYLOAD - 1] || ''), lp = String(l.row[COL.PAYLOAD - 1] || '');
    if (bp === lp && b.tab === l.tab) { same.push(qn); return; }
    differ.push({
      quoteNo: qn, tab: b.tab, liveTab: l.tab,
      backupTotal: Number(b.row[COL.TOTAL - 1] || 0),
      liveTotal: Number(l.row[COL.TOTAL - 1] || 0)
    });
  });
  Object.keys(liveRows).forEach(function (qn) {
    if (!backRows[qn]) newer.push({ quoteNo: qn, tab: liveRows[qn].tab, total: Number(liveRows[qn].row[COL.TOTAL - 1] || 0) });
  });
  return { missing: missing, differ: differ, same: same, newer: newer };
}

function adminBackupPreview(token, fileName, base64Data) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  if (!base64Data) return { ok: 0, error: 'No file received.' };
  let fileId;
  try {
    const blob = Utilities.newBlob(Utilities.base64Decode(base64Data),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      String(fileName || 'backup.xlsx'));
    fileId = uploadAsSheet_(blob, BACKUP_TMP_PREFIX_ + new Date().toISOString());
  } catch (err) {
    return { ok: 0, error: String(err.message || err) };
  }
  try {
    const backSs = SpreadsheetApp.openById(fileId);
    const backRows = readQuoteRows_(backSs);
    if (!Object.keys(backRows).length) {
      DriveApp.getFileById(fileId).setTrashed(true);
      return { ok: 0, error: 'That file has no quote tabs in it. Is it one of the nightly backup attachments?' };
    }
    const liveRows = readQuoteRows_(SpreadsheetApp.getActiveSpreadsheet());
    const sum = backupSummaryFor_(liveRows, backRows);
    auditLog_(who.name, 'Backup inspected: ' + fileName + ' — ' + Object.keys(backRows).length +
      ' quote(s); ' + sum.missing.length + ' missing live, ' + sum.differ.length + ' differing');
    return {
      ok: 1, fileId: fileId, fileName: String(fileName || ''),
      backupCount: Object.keys(backRows).length,
      liveCount: Object.keys(liveRows).length,
      missing: sum.missing, differ: sum.differ, newer: sum.newer, sameCount: sum.same.length
    };
  } catch (err) {
    try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) {}
    return { ok: 0, error: 'Could not read that backup: ' + String(err.message || err) };
  }
}

/* Save the CURRENT sheet to Drive before touching anything, so the restore can
 * itself be undone. Same export the nightly backup uses. */
function snapshotBeforeRestore_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const url = 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx';
  const blob = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } })
    .getBlob().setName(ss.getName() + ' — before restore ' +
      Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH-mm') + '.xlsx');
  return getFolder_().createFile(blob);
}

function adminBackupRestore(token, fileId, mode, quoteNos) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  if (!fileId) return { ok: 0, error: 'Upload the backup again — the reference expired.' };

  /* One restore at a time (claimLease_). A second one while this runs is
     refused outright. The live sheet is read only AFTER the claim, so the
     restore that is let in compares against what any earlier one actually
     wrote — the September pair both read before either had written. */
  const lease = claimLease_('restore', RESTORE_LEASE_MS_);
  if (!lease) {
    return { ok: 0, busy: 1, error: 'A restore is already running. Wait for it to finish — then upload the ' +
      'backup again to see what, if anything, is still missing.' };
  }
  try {
    return backupRestoreCore_(who, fileId, mode, quoteNos);
  } finally {
    releaseLease_('restore', lease);
  }
}

/* Long enough for the slowest restore to finish, short enough that one killed
   by the six-minute ceiling stops blocking the next within minutes. */
const RESTORE_LEASE_MS_ = 7 * 60 * 1000;

function backupRestoreCore_(who, fileId, mode, quoteNos) {
  let backSs;
  try { backSs = SpreadsheetApp.openById(fileId); }
  catch (err) { return { ok: 0, error: 'Upload the backup again — the reference expired.' }; }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const backRows = readQuoteRows_(backSs);
  const liveRows = readQuoteRows_(ss);
  const sum = backupSummaryFor_(liveRows, backRows);

  let wanted;
  if (mode === 'all') {
    wanted = sum.missing.map(function (m) { return m.quoteNo; })
      .concat(sum.differ.map(function (m) { return m.quoteNo; }));
  } else if (mode === 'selected') {
    wanted = (quoteNos || []).map(function (q) { return String(q).trim().toUpperCase(); })
      .filter(function (q) { return backRows[q]; });
  } else {
    wanted = sum.missing.map(function (m) { return m.quoteNo; });
  }
  if (!wanted.length) return { ok: 0, error: 'Nothing to restore for that choice.' };

  const snap = snapshotBeforeRestore_();

  let restored = 0;
  wanted.forEach(function (qn) {
    const b = backRows[qn];
    if (!b) return;
    /* Clear any live copy wherever it sits, then write the backup's row onto
       the tab the backup had it on. Quotes absent from the backup are never
       touched. */
    ss.getSheets().forEach(function (sh) {
      if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
      let r = findQuoteRow_(sh, qn);
      while (r > 0) { sh.deleteRow(r); r = findQuoteRow_(sh, qn); }
    });
    let dest = ss.getSheetByName(b.tab);
    if (!dest) {
      dest = ss.insertSheet(b.tab);
      dest.appendRow(HEADERS);
      dest.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
      dest.setFrozenRows(1);
    }
    const rowNum = dest.getLastRow() + 1;
    dest.getRange(rowNum, 1, 1, HEADERS.length).setValues([b.row]);
    dest.getRange(rowNum, COL.TOTAL, 1, 2).setNumberFormat('$#,##0.00');
    dest.getRange(rowNum, COL.PAID, 1, 1).setNumberFormat('$#,##0.00');
    dest.getRange(rowNum, COL.BAL, 1, 1).setNumberFormat('$#,##0.00');
    dest.getRange(rowNum, COL.ITEMS).setWrap(true);
    restored++;
  });

  try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) {}
  auditLog_(who.name, 'RESTORED ' + restored + ' quote(s) from backup (mode: ' + mode +
    '). Pre-restore snapshot: ' + snap.getUrl());
  return {
    ok: 1,
    msg: 'Restored ' + restored + ' quote(s). Nothing else was touched, and a snapshot of the sheet ' +
         'as it was a moment ago is saved in Drive.',
    restored: restored,
    snapshotUrl: snap.getUrl()
  };
}

/* ===========================================================================
   DELETING A QUOTE — admins only, and archived rather than destroyed
   ---------------------------------------------------------------------------
   Customers sometimes build the same quote twice (a phone that lost signal
   mid-save, a second go at the same boat), and the season starts with a few
   deliberate test rows. Those have to be able to leave the sheet: a duplicate
   is a second haul-out row, a second reminder email and a second line in every
   count, and there was no way to remove one without opening the spreadsheet on
   a desktop and hand-editing a row — which is exactly what `docs/ref/
   DATA-AND-MONEY.md` says never to do, because the payload, the PDF and the
   money columns go out of step with each other.

   Four rules, each of them the answer to something that could go wrong here:

   - **Admins only.** `who.admin` rather than a list of names, because the
     roster IS the record of who Quest trusts with an irreversible action, and
     a name in the code stops being true the day somebody changes jobs. Today
     that resolves to exactly Chris and Jeff.
   - **Nothing is destroyed.** Every copy of the row is copied onto the
     `Deleted Quotes` tab first, payload column and all, so an undo is a
     copy-and-paste of columns A-W back onto the storage tab. The archive's
     header row deliberately does NOT read 'Quote #' in column 3, which is how
     all seventeen "is this a quote tab" sweeps — the 9am reminder among them —
     skip straight past it. Get that wrong and deleting a quote would put the
     customer back on the reminder run.
   - **The number is never handed out again.** `takenQuoteNos_` reads the
     archive too. A reissued number would mean the Activity Log, the archive
     and a live row all disagreeing about whose quote it is, and `savePdf_`
     replacing one customer's PDF with another's (`docs/ref/DATA-AND-MONEY.md`
     — quote numbers cannot collide).
   - **The quote number has to be typed, and a reason given.** This is the one
     control in the console that removes a row, and it is one tap away from a
     card that is otherwise all safe actions. Money or a signed contract on the
     quote needs a second, explicit confirmation on top — those are the two
     quotes nobody deletes by accident and means to.

   It emails nobody, and it never touches the photo folder or the signed
   contract in Drive: those are evidence, they are linked from the archived
   row, and an empty folder costs nothing. The quote's PDF IS trashed, because
   a PDF in the season folder for a quote that no longer exists is the one
   thing that could be handed to a customer by mistake. Drive's bin holds it
   for 30 days either way. */
const DELETED_TAB = 'Deleted Quotes';
const DELETED_META_ = ['Deleted', 'Deleted by', 'Why', 'From tab'];
const DELETE_WHY_MAX_ = 200;

/* The live headers with ONE word changed, then the four metadata columns.
   Keeping the original 23 in their original order is what makes an undo a
   paste rather than a reconstruction; renaming column 3 is what keeps every
   sheet sweep out of here. */
function deletedHeaders_() {
  const h = HEADERS.slice();
  h[COL.QN - 1] = 'Quote # (deleted)';
  return h.concat(DELETED_META_);
}

function deletedSheet_(ss) {
  let sh = ss.getSheetByName(DELETED_TAB);
  if (sh) return sh;
  sh = ss.insertSheet(DELETED_TAB);
  const h = deletedHeaders_();
  sh.appendRow(h);
  sh.getRange(1, 1, 1, h.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  return sh;
}

function adminDeleteQuote(token, qn, confirmText, why, force) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only — deleting a quote is Chris or Jeff.' };

  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  const want = String(d.quoteNo || qn).trim().toUpperCase();

  /* Typed, not ticked. A checkbox next to a loaded quote is a mis-tap away
     from deleting whatever happens to be on screen. */
  if (String(confirmText || '').trim().toUpperCase() !== want) {
    return { ok: 0, error: 'Type the quote number exactly — ' + want + ' — to confirm.' };
  }
  const reason = String(why || '').trim().replace(/\s+/g, ' ').slice(0, DELETE_WHY_MAX_);
  if (reason.length < 3) {
    return { ok: 0, error: 'Say why in a few words — once the row is gone this is the only record of the reason.' };
  }

  const payCount = ((d.payments || []).length);
  const hasContract = !!d.contractUrl;
  if ((payCount || hasContract) && !Number(force)) {
    const bits = [];
    if (payCount) bits.push(payCount + ' payment' + (payCount > 1 ? 's' : '') + ' totalling ' + usd_(paymentsTotal_(d)));
    if (hasContract) bits.push('a signed contract on file');
    return { ok: 0, needsForce: 1,
      what: bits.join(' and '),
      error: 'This quote has ' + bits.join(' and ') + '. Tick the box to say you mean to delete it anyway.' };
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  /* Every copy, not just the one findQuoteCtx_ landed on. A quote that moved
     storage tab mid-save can sit on two of them (doPost sweeps the stale ones
     on the next save) — deleting the copy staff were looking at and leaving
     the other is how a "deleted" quote comes back on the haul-out list. */
  const copies = [];
  ss.getSheets().forEach(function (sh) {
    if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
    let r = findQuoteRow_(sh, want);
    while (r > 0) { copies.push({ sheet: sh, row: r }); r = findQuoteRowFrom_(sh, want, r + 1); }
  });
  if (!copies.length) return { ok: 0, error: 'Quote not found.' };

  /* Archive BEFORE deleting, every copy of the row, so a failure halfway
     through leaves a duplicate row rather than a missing one. */
  const arch = deletedSheet_(ss);
  const stamp = new Date();
  const width = HEADERS.length;
  const tabs = [];
  copies.forEach(function (c) {
    const row = c.sheet.getRange(c.row, 1, 1, width).getValues()[0];
    arch.appendRow(row.concat([stamp, who.name, reason, c.sheet.getName()]));
    if (tabs.indexOf(c.sheet.getName()) < 0) tabs.push(c.sheet.getName());
  });

  /* Bottom-up, so deleting one row cannot move another out from under its own
     row number. Rows on different tabs are independent, so one descending sort
     across all of them is enough. */
  copies.slice().sort(function (a, b) { return b.row - a.row; })
    .forEach(function (c) { c.sheet.deleteRow(c.row); });

  trashQuotePdfs_(want);
  /* The cached (tab,row) index would now point at whatever moved up into that
     row. It is verified before it is trusted, so a stale entry only costs a
     miss — dropping it anyway keeps the next lookup honest and cheap. */
  try { CacheService.getScriptCache().remove(qrowKey_(want)); } catch (e) {}
  /* The storage view's cache is NOT dropped here on purpose: consoleServe_
     does it for every function that is not on the read-only allow-list, and
     that one place is what stops a write added later from forgetting. */

  auditLog_(who.name, 'DELETED quote ' + want + ' — ' +
    [d.firstName, d.lastName].filter(Boolean).join(' ') + ', ' + (d.unit || 'unit') + ', ' +
    usd_(d.total || 0) + ', ' + payCount + ' payment(s)' + (hasContract ? ', signed contract on file' : '') +
    ' — from ' + tabs.join(' + ') + '. Reason: ' + reason +
    '. Row archived on "' + DELETED_TAB + '"; PDF trashed.');

  let archiveUrl = '';
  try { archiveUrl = ss.getUrl() + '#gid=' + arch.getSheetId(); } catch (e) {}
  return { ok: 1, removed: copies.length, archiveUrl: archiveUrl,
    msg: want + ' deleted from ' + tabs.join(' + ') + '. The whole row is on the "' + DELETED_TAB +
         '" tab — paste columns A–W back onto its storage tab to undo. The PDF is in Drive\'s bin; ' +
         'photos and any signed contract are untouched.' };
}

function adminAddStaff(token, name, perms, isAdmin) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  const clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (!clean) return { ok: 0, error: 'Enter a name.' };
  if (clean.length > 40) return { ok: 0, error: 'That name is too long.' };
  const roster = getStaff_();
  /* Case-insensitive, because "chris" and "Chris" would be two roster entries
     that look like one person on screen. */
  const clash = Object.keys(roster).find(function (n) {
    return n.toLowerCase() === clean.toLowerCase();
  });
  if (clash) return { ok: 0, error: '"' + clash + '" is already on the roster.' };

  const p = perms || {};
  const pin = freshPin_(roster);
  roster[clean] = {
    pin: pin,
    admin: !!isAdmin,
    perms: { pay: p.pay ? 1 : 0, adjust: p.adjust ? 1 : 0, email: p.email ? 1 : 0,
             photos: p.photos ? 1 : 0, keys: p.keys ? 1 : 0, measure: p.measure ? 1 : 0 }
  };
  saveStaff_(roster);
  auditLog_(who.name, 'Added staff account "' + clean + '"' + (isAdmin ? ' (admin)' : '') +
    ' with ' + (Object.keys(roster[clean].perms).filter(function (k) { return roster[clean].perms[k]; }).join(', ') || 'no permissions'));
  return { ok: 1, name: clean, pin: pin };
}

function adminRemoveStaff(token, name) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  const roster = getStaff_();
  if (!roster[name]) return { ok: 0, error: 'No such person.' };
  /* Removing yourself would end your own session mid-action, and removing the
     last admin would leave the roster unmanageable from the console -- there
     is no way back from either without editing Script Properties by hand. */
  if (name === who.name) return { ok: 0, error: 'You can\'t remove your own account — ask the other admin.' };
  if (roster[name].admin && adminCount_(roster, name) === 0) {
    return { ok: 0, error: 'That is the last admin account. Make someone else an admin first.' };
  }
  delete roster[name];
  saveStaff_(roster);
  const killed = revokeSessions_(name);
  auditLog_(who.name, 'Removed staff account "' + name + '"' + (killed ? ' (' + killed + ' session(s) ended)' : ''));
  return { ok: 1, msg: '"' + name + '" removed.' + (killed ? ' Signed them out of ' + killed + ' device(s).' : '') };
}

function adminResetPin(token, name) {
  const who = requireAuth_(token, 'view');
  if (!who.admin) return { ok: 0, error: 'Admins only.' };
  const roster = getStaff_();
  if (!roster[name]) return { ok: 0, error: 'No such person.' };
  const pin = freshPin_(roster);
  roster[name].pin = pin;
  saveStaff_(roster);
  auditLog_(who.name, 'PIN reset for ' + name);
  return { ok: 1, pin: pin };
}

/* THE NEXT LATE CHARGE, IN DOLLARS (Chris, Nov 2026: "note the penalty fee
   for paying late in the exact dollar amount not just the flat percentage so
   that people understand the cost without debate").
   Which charge comes next depends on the date, exactly as the invoice terms
   say (RULES + the quote's season stamp):
     through the pay-by day           -> the latePct one-off on the balance
     after it, before lateChargeStart -> the monthly charge, starting then
     from lateChargeStart             -> the monthly charge, each month it stays open
   monthly = monthlyPct of the balance, never less than monthlyMin.
   `forceLate` keeps the one-off figure for callers that have already decided
   the pay-by date has not passed (the balance box). Returns the sentence with
   the figures in bold, and how to avoid it. */
function latePenalty_(d, balance, now, forceLate) {
  const sn = (d && d.season) || {};
  const t = now ? new Date(now).getTime() : Date.now();
  const bal = Math.max(0, Number(balance) || 0);
  const r2 = function (x) { return Math.round(x * 100) / 100; };
  const pct = Number(RULES.latePct) || 10;
  const mp = Number(RULES.monthlyPct) || 2, mmin = Number(RULES.monthlyMin) || 5;
  const payByShort = esc_(sn.payByShort || SEASON.payByShort);
  const pb = new Date(String(sn.payBy || SEASON.payByDate));
  const payEnd = isNaN(pb.getTime()) ? null : new Date(pb.getFullYear(), pb.getMonth(), pb.getDate() + 1).getTime();
  if (forceLate || payEnd === null || t < payEnd) {
    const fee = r2(bal * pct / 100);
    return { kind: 'late', amt: fee, total: r2(bal + fee),
      text: 'After ' + payByShort + ', a ' + pct + '% late fee adds <b>' + usd_(fee) + '</b> — <b>' + usd_(bal + fee) + '</b> in total.',
      avoid: 'Paying before then avoids it entirely' };
  }
  const monthly = r2(Math.max(bal * mp / 100, mmin));
  const lsTxt = String(sn.lateStart || SEASON.lateChargeStart || '');
  const ls = new Date(lsTxt);
  if (!isNaN(ls.getTime()) && t < ls.getTime()) {
    return { kind: 'monthly', amt: monthly,
      text: 'Starting ' + esc_(lsTxt) + ', a ' + mp + '% monthly service charge adds <b>' + usd_(monthly) + '</b> a month until it\'s paid.',
      avoid: 'Paying before then avoids it entirely' };
  }
  return { kind: 'monthly', amt: monthly,
    text: 'A ' + mp + '% monthly service charge adds <b>' + usd_(monthly) + '</b> for every month the balance stays open.',
    avoid: 'Paying now stops it' };
}

/* ============ LIFECYCLE: photos + seasonal notices ============ */
/* What an open balance on a notice actually asks for. A bare "Open balance"
   on a "we have your boat" email read as a payment demand to customers whose
   balance is not due until the pay-by date. So the box splits it:
     - the part of the deposit not yet paid  -> due now (holds the spot)
     - everything else                        -> due by the pay-by date
     - no storage bought                      -> due when the work is done
   and, when only the dated balance is left, a short "heads-up — due by"
   line. Once the pay-by date has passed the balance row says it was due then,
   and the line goes. */
/* The dated "Balance due …" label for a quote (balanceDueLabel, the engine's
   one wording), escaped for an email or the PDF. */
/* Whether the pay-by day is over -- the same test balanceDueLabel uses for
   "was due". After it, an email asks for the balance, never a deposit. */
function payByPassed_(payByLong, now) {
  const pb = new Date(String(payByLong || SEASON.payByDate));
  const t = now ? new Date(now).getTime() : Date.now();
  return !isNaN(pb.getTime()) && t >= new Date(pb.getFullYear(), pb.getMonth(), pb.getDate() + 1).getTime();
}

/* Staff marked this quote a late sign-up: past the pay-by date its balance
   reads "due now", never "was due". Lives in the manual journal so the
   customer's own re-save cannot clear it. */
function lateSignupOf_(d) { return !!(d && d.manual && d.manual.lateSignup); }

function balanceDueLabel_(d) {
  const sn = (d && d.season) || {};
  return esc_(balanceDueLabel({ lateSignup: lateSignupOf_(d),
    noStorage: noStorageOf_(d),
    dueToday: Number(d && d.total || 0) > 0 && Number(d && d.deposit || 0) >= Number(d && d.total || 0),
    payBy: sn.payBy || '', payByShort: sn.payByShort || '' }));
}

function noticeDueRows_(d, paid, balance, gentle, oneRow) {
  const noStorage = noStorageOf_(d);
  const payByShort = esc_((d.season && d.season.payByShort) || SEASON.payByShort);
  const payByLong = (d.season && d.season.payBy) || SEASON.payByDate;
  const cutoff = new Date(payByLong);
  // Due through the whole of the pay-by day, Central.
  const pastDue = !isNaN(cutoff.getTime()) && Date.now() > cutoff.getTime() + 36 * 3600 * 1000;
  /* A late sign-up past the date: all of it is owed, but it is not overdue. */
  const dueNow = pastDue && lateSignupOf_(d);
  if (noStorage) {
    return { rows: moneyRow_('Balance due when the work is completed', usd_(balance), true), note: '' };
  }
  /* GENTLE — the "We have your unit" email (Chris, Nov 2026). It is good news
     sent the day a unit comes out, often right around the pay-by date, and a
     "due now" row or a late-fee figure under it reads as "pay us now" — a
     threat. But it is not just for their records either: the balance IS due
     and needs addressing. So: one dated row, then a plain, warm sentence in
     ordinary body text that says it is due, how to take care of it, and that
     more time is a reply away. No late charge: the late fee warning is the
     email that talks about fees. */
  if (gentle) {
    let finOn = false;
    try { finOn = !!financeOfferUrl_(d); } catch (e) {}
    const how = 'online in about a minute' + (finOn ? ', or spread it out with Synchrony,' : '') + ' using the buttons below';
    const amt = '<b>' + usd_(balance) + '</b>';
    return {
      strong: true,
      rows: moneyRow_('Remaining balance — due ' + (dueNow ? 'now' : payByShort), usd_(balance), true),
      note: dueNow
        ? 'Your remaining balance of ' + amt + ' is due now. You can take care of it ' + how + '. ' +
          'If you need a little more time, just reply or call and let us know when works for you.'
        : pastDue
        ? 'Your remaining balance of ' + amt + ' was due on <b>' + payByShort + '</b>. If it\'s already on its way, thank you! ' +
          'If not, please take care of it as soon as you\'re able — ' + how + '. If you need a little more time, just reply ' +
          'or call and let us know when you\'ll be able to, and we\'ll work it out with you.'
        : 'Your remaining balance of ' + amt + ' is due by <b>' + payByShort + '</b>. You can take care of it ' + how + '. ' +
          'If you need a little more time, just reply or call and let us know when works for you.' };
  }
  /* ONE ROW, the whole balance, when the deposit/balance split stops making
     sense (Chris, Nov 2026, on a real late fee warning: "Deposit due now
     $500.00 / Remaining balance due by Nov 15 $63.20" under a body asking for
     $563.20 read as "he only needs to pay $63.20 by 11/15"):
       - the late fee warning (oneRow) asks for the whole balance by the date,
         so its box must show that same figure, not a split that seems to
         contradict it;
       - once the pay-by date has passed, all of it is owed — there is no
         "deposit now, rest later" left to describe. */
  if (oneRow || pastDue) {
    return { rows: moneyRow_(balanceDueLabel_(d), usd_(balance), true), note: '' };
  }
  const dep = Math.min(Number(d.deposit || 0), Number(d.total || 0));
  const depOwed = Math.min(balance, Math.max(0, dep - paid));
  const rest = balance - depOwed;
  let rows = '';
  if (depOwed > 0.005) rows += moneyRow_(rest > 0.005 ? 'Deposit due now' : 'Due now', usd_(depOwed), true);
  if (rest > 0.005) {
    rows += moneyRow_(pastDue ? 'Balance (was due ' + payByShort + ')'
      : (depOwed > 0.005 ? 'Remaining balance' : 'Balance') + ' due by ' + payByShort,
      usd_(rest), depOwed <= 0.005);
  }
  /* Chris, Nov 2026: says WHEN (the old "Nothing is due today — pay any time
     up to …" invited waiting) — but as a heads-up, not "Settle up now", which
     drew negative reactions from storage customers. */
  const note = (depOwed <= 0.005 && !pastDue)
    ? 'A quick heads-up: the remaining balance is due by ' + payByShort + '. ' + latePenalty_(d, balance, null, true).text : '';
  return { rows: rows, note: note };
}

/* opts.noDueNote: the email's own text already carries the due-by
   line and the late charge (the late fee warning) — saying it twice reads as
   a form letter. */
function noticeHtml_(d, introHtml, extraButtonsHtml, includeMoney, opts) {
  const paid = paymentsTotal_(d);
  const balance = Number(d.total || 0) - paid;
  const logoTag = LOGO_URL
    ? '<img src="cid:questlogo" alt="Quest Watersports" width="104" height="56" style="width:104px;height:56px;display:block;border:0">'
    : '<div style="font-family:Arial Black,Arial;font-size:24px;color:#14293E;letter-spacing:1px">QUEST WATERSPORTS</div>';
  let money = '';
  if (includeMoney && balance < -0.005) {
    money = '<div style="background:#FDFCF7;border:1px solid #C7D5E0;border-radius:8px;padding:14px 18px;margin:16px 0">' +
      '<table width="100%" cellpadding="0" cellspacing="0">' +
      '<tr><td style="padding:4px 0;font-weight:bold;color:#1E6B3A">Credit on your account — we\'ll settle up with you</td>' +
      '<td align="right" style="padding:4px 0;font-weight:bold;color:#1E6B3A">' + usd_(-balance) + '</td></tr></table></div>';
  } else if (includeMoney && balance > 0.005) {
    const due = noticeDueRows_(d, paid, balance, !!(opts && opts.gentle), !!(opts && opts.oneRow));
    money = '<div style="background:#FDFCF7;border:1px solid #C7D5E0;border-radius:8px;padding:14px 18px;margin:16px 0">' +
      '<table width="100%" cellpadding="0" cellspacing="0">' + due.rows + '</table>' +
      (due.note && !(opts && opts.noDueNote)
        ? '<div style="' + (due.strong ? 'font-size:15px;color:#1D2B38;line-height:1.55;margin-top:8px' : 'font-size:13px;color:#5C7185;line-height:1.5;margin-top:6px') + '">' + due.note + '</div>' : '') +
      '<div style="margin-top:8px">' + buttonHtml_(PAYMENT_URL, 'Pay online', '#C08A22') +
      /* Wherever a payment option shows, Synchrony shows beside it (Chris,
         Nov 2026). financeOfferUrl_ decides; an error just leaves it off. */
      (function () { try { return financeButtonHtml_(financeOfferUrl_(d)); } catch (e) { return ''; } })() +
      '</div></div>';
  }
  /* A figure quoted at provisional rates is an estimate wherever it appears,
     including on an operational notice that happens to print one. Short form
     only -- these emails are about a haul-out or a balance, not about pricing
     -- and gone entirely once PRICING.provisional flips. */
  if (money) {
    const pn = pricingNotice();
    if (pn) money += '<p style="font-size:12px;color:#6B5A2A;line-height:1.5;margin:-8px 0 0">' + esc_(pn.short) + '</p>';
  }
  const html =
  '<div style="background:#EBF1F6;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">' +
    '<div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #C7D5E0">' +
      '<div style="padding:22px 28px;border-bottom:4px solid #C08A22">' + logoTag + '</div>' +
      '<div style="padding:26px 28px">' +
        '<p style="font-size:16px;color:#1D2B38;margin:0 0 6px">Hi ' + esc_(d.firstName || 'there') + ',</p>' +
        '<div style="font-size:15px;color:#1D2B38;line-height:1.55;margin:0 0 14px">' + introHtml + '</div>' +
        '<div style="font-family:Courier New,monospace;font-size:13px;color:#5C7185;margin-bottom:10px">' + docTerm_(d).toUpperCase() + '# ' + esc_(d.quoteNo) + ' &nbsp;·&nbsp; ' + esc_(d.unit) + (d.ymm ? ' &nbsp;·&nbsp; ' + esc_(d.ymm) : '') + '</div>' +
        (extraButtonsHtml || '') + money +
        '<p style="font-size:13px;color:#5C7185;line-height:1.5;margin:12px 0 0">Questions? Call us at (815) 433-2200.</p>' +
      '</div>' +
      '<div style="background:#14293E;color:#B9CDDD;padding:14px 28px;font-size:12px">Quest Watersports · 1800 N 2871st Rd, Ottawa, IL 61350 · (815) 433-2200</div>' +
    '</div>' +
  '</div>';
  return html;
}

function sendCustomerNotice_(d, subject, introHtml, extraButtonsHtml, includeMoney) {
  const html = noticeHtml_(d, introHtml, extraButtonsHtml, includeMoney);
  const opts = { htmlBody: html, name: 'Quest Watersports', replyTo: REPLY_TO };
  const logo = getLogoBlob_();
  if (logo) opts.inlineImages = { questlogo: logo };
  if (FROM_ALIAS) opts.from = FROM_ALIAS;
  GmailApp.sendEmail(d.email, subject, subject, opts);
}

/* MAY THIS QUOTE GET THE LAST CALL FOR STORAGE?
   ---------------------------------------------------------------------------
   '' when yes, otherwise the reason in words staff can act on. Shared by the
   builder, unbuildableMsg_, the bulk picker and the console, like the firm
   quote's bar. "Haven't received a deposit or contract" is the storage view's
   own definition: a deposit is any money in (paid > 0), a contract is a
   signed agreement on file. `now` is for the guard; callers omit it. */
function lastCallBlocker_(d, now) {
  if (!d) return 'No quote data.';
  if (isStartedQuote_(d)) return 'This is an unfinished quote — there is nothing to settle yet.';
  if (!(Number(d.total || 0) > 0.005)) return 'This quote has no priced total.';
  if (!quoteLinkFor_(d)) return 'No last name on this quote, so there is no link to send them to.';
  if (paymentsTotal_(d) > 0.005 && d.contractUrl) {
    return 'Deposit and signed agreement are both on file — nothing to chase.';
  }
  if (lastCallPastDeadline_(d, now)) {
    return 'The ' + ((d.season && d.season.payBy) || SEASON.payByDate) + ' deadline has passed — ' +
      'this email says it is still coming. Use the late fee warning instead.';
  }
  return '';
}

/* True once the whole pay-by day has gone by (script time, Central). A date
   that will not parse reads as "not passed": the worst case is a reminder
   about a deadline, never a missed one. */
function lastCallPastDeadline_(d, now) {
  const t = new Date(String((d && d.season && d.season.payBy) || SEASON.payByDate));
  if (isNaN(t.getTime())) return false;
  const end = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1);
  return (now ? new Date(now) : new Date()).getTime() >= end.getTime();
}

/* MAY THIS QUOTE BE CALLED FIRM?
   ---------------------------------------------------------------------------
   '' when yes, otherwise the reason in words staff can act on. The firm-quote
   email promises a customer their price will not move, so every condition
   here is one under which that promise would be false:

   - the rates themselves are still estimates (PRICING.provisional);
   - the quote was priced, or last dated, before the rates became final — its
     season stamp says so. The re-price is what re-stamps a quote and rebuilds
     its PDF, so the answer is always "re-price it first";
   - pricing it fresh at today's rates would give a different total — a rate
     edited after the re-price ran, or a quote the re-price had to skip. The
     attached PDF would then disagree with the promise in the email;
   - there is nothing to be firm about (a lead, no total) or no link to offer
     the customer as "Option 1" (no last name on the row).

   Pure apart from reading the payload: it prices a COPY, like repriceScan_,
   and never touches the sheet. Shared by the builder, the bulk picker and the
   console's button, so all of them agree about every quote. */
function firmQuoteBlocker_(d) {
  if (!d) return 'No quote data.';
  if (PRICING.provisional) {
    return 'Rates are still marked as estimates. This email unlocks once the new rates are in ' +
      'pricing-engine.js and PRICING.provisional is switched off.';
  }
  if (isStartedQuote_(d)) return 'This is an unfinished quote — there is no price to call firm.';
  if (!(Number(d.total || 0) > 0.005)) return 'This quote has no priced total.';
  if (!quoteLinkFor_(d)) return 'No last name on this quote, so there is no link to send them to.';
  if (priceIsFirm_(d.quoteNo, PRICING.ratesLabel)) {
    return 'This quote already has an agreed firm price (' + FIRM_QUOTE_NO + ') — nothing to send.';
  }
  if (priceStampStale_(d)) {
    return 'Priced before the ' + PRICING.ratesLabel + ' rates were final — run "Re-price at current ' +
      'rates" on it first (that also rebuilds the PDF this email attaches).';
  }
  if (!d.state) return 'Saved before selections were stored — re-price this one by hand first.';
  let copy;
  try {
    copy = JSON.parse(JSON.stringify(d));
    const cross = rebuildLinesFromState_(copy);
    if (!cross.rebuilt) return 'Could not price it at today\'s rates (' + (cross.reason || 'unknown') + ').';
    applyManualOps_(copy);
  } catch (e) {
    return 'Could not price it at today\'s rates (' + (e.message || e) + ').';
  }
  if (Math.abs(Number(copy.total || 0) - Number(d.total || 0)) > 0.005) {
    return 'At today\'s rates this quote comes to ' + usd_(copy.total) + ', not the ' + usd_(d.total) +
      ' on file — re-price it first so the attached PDF matches.';
  }
  return '';
}

/* Was this quote priced (and dated) under the rates live right now? Read off
   the season stamp every save, import and re-price writes. A stamp from before
   the stamp carried `pricingProvisional` reads as stale, which is the safe
   answer: the fix — a re-price — is always available and harmless. */
function priceStampStale_(d) {
  const s = (d && d.season) || {};
  const norm = function (v) { return String(v || '').replace(/[\u2012-\u2015\u2212]/g, '-').trim(); };
  if (s.pricingProvisional !== false) return true;
  if (norm(s.ratesLabel) !== norm(PRICING.ratesLabel)) return true;
  return norm(s.label) !== norm(SEASON.seasonLabel);
}

/* One builder used by BOTH preview and send, so what you preview is what goes out */
function buildEmailFor_(d, kind, extra, photos) {
  /* Lead follow-up: someone started a quote and walked away. Deliberately
     short and low-pressure -- they have no pricing yet, so there is nothing to
     summarise and nothing to attach. The link carries quote number and last
     name so the page restores their quote without them typing anything, and
     the number is spelled out as well for anyone whose client mangles links. */
  if (kind === 'finishquote') {
    const resume = quoteLinkFor_(d);
    /* No greeting here: noticeHtml_ already opens with "Hi <first name>," for
       every kind, and a second one reads like a mail merge gone wrong. */
    const intro = 'It' +
      ' looks like you started a winter services quote with us and didn\'t get a chance to finish. ' +
      'No problem at all — everything you entered is saved, so you can pick up right where you left off.' +
      '<br><br>' +
      '<b>If anything was confusing, or you\'d rather not do it online, just call us at ' +
      '(815) 433-2200 or stop by the shop at 1800 N 2871st Rd.</b> We\'re glad to walk through ' +
      'it with you and build the quote together — measurements especially are often easier to sort ' +
      'out over the phone than on a form.' +
      '<br><br>' +
      'Otherwise, the button below picks your quote right back up where you left it.';
    const btn = '<div style="margin:6px 0 10px">' + buttonHtml_(resume, 'Finish my quote', '#14293E') + '</div>' +
      '<div style="font-size:13px;color:#5C7185;margin-bottom:4px">Your quote number is <b>' +
      esc_(d.quoteNo || '') + '</b> — you can also enter it with your last name on the quote page ' +
      'if the button doesn\'t work for you.</div>';
    return { subject: 'Your winter quote is saved — finish it any time · ' + (d.quoteNo || ''),
      html: noticeHtml_(d, intro, btn, false), status: 'Lead follow-up sent' };
  }
  /* Sent after staff re-measure a unit or move it between storage locations.
     Leads with what changed and what it costs, because that is the only thing
     the customer actually needs from this email. Attaches the rebuilt
     quote/invoice via attachPdf below. */
  if (kind === 'dims') {
    const cur = effectiveState_(d) || {};
    const orig = d.state || {};
    const term = docTerm_(d).toLowerCase();
    const paid = paymentsTotal_(d);
    const bal = Number(d.total || 0) - paid;
    const wasDims = dimsString(orig), nowDims = dimsString(cur);
    const meas = (d.manual && d.manual.measured) || {};
    const movedTo = meas.storage ? storageLabel_(meas.storage) : '';

    /* Say what actually happened. Telling someone we measured their boat when
       all we did was move it between buildings is the kind of small wrongness
       that costs you the customer's trust in the rest of the email. */
    const measuredDims = ['loa', 'beam', 'lwt', 'skiLen', 'skiWid', 'hasTrailer']
      .some(function (k) { return meas[k] !== undefined; });
    const motorsFixed = meas.engines !== undefined || meas.dtTrans !== undefined;
    const unitTxt = esc_(d.unit || 'unit');
    let intro;
    if (motorsFixed && !measuredDims && !movedTo) {
      /* A corrected motor count is not a measurement and not a move. Saying we
         measured their boat when we counted its engines is the kind of small
         wrongness that costs trust in the rest of the email. */
      intro = 'We\'ve corrected the engine details on your ' + unitTxt + ' and updated your ' + term +
        ' to match. Winterizing is priced per motor, so the figures below reflect what is actually on ' +
        'the boat.';
    } else if (measuredDims && movedTo) {
      intro = 'We measured your ' + unitTxt + ' here at the shop and moved it to <b>' + esc_(movedTo) +
        '</b>, and updated your ' + term + ' to match. Winter pricing depends on both size and where ' +
        'a unit is stored, so the figures below reflect those changes.';
    } else if (measuredDims) {
      intro = 'We measured your ' + unitTxt + ' here at the shop and updated your ' + term +
        ' to match. Winter pricing is based on size, so the figures below reflect the measurements we took.';
    } else if (movedTo) {
      intro = 'We\'ve moved your ' + unitTxt + ' to <b>' + esc_(movedTo) + '</b> and updated your ' +
        term + ' to match. Winter pricing depends on where a unit is stored, so the figures below ' +
        'reflect the change.';
    } else {
      intro = 'We\'ve updated your ' + term + '. The figures below are current.';
    }
    if (d.manual && d.manual.measuredNote) {
      intro += '<br><br><b>' + esc_(d.manual.measuredNote) + '</b>';
    }
    intro += '<br><br>If anything here looks off to you, call us at (815) 433-2200 — we\'d rather ' +
      (measuredDims ? 're-check a measurement' : 'sort it out now') +
      ' than have you wondering about it.';

    const row = function (k, v) {
      return '<tr><td style="padding:3px 12px 3px 0;font-size:14px;color:#5C7185">' + k +
        '</td><td style="padding:3px 0;font-size:14px;color:#1D2B38"><b>' + v + '</b></td></tr>';
    };
    const box = '<div style="background:#FDFCF7;border:1px solid #C7D5E0;border-radius:8px;padding:14px 16px;margin:4px 0 10px">' +
      '<table cellpadding="0" cellspacing="0">' +
      (motorsFixed ? row('Engines', esc_(engineSummary_(effectiveState_(d) || {}))) : '') +
      (measuredDims && wasDims && nowDims && wasDims !== nowDims
        ? row('Previously', esc_(wasDims)) + row('Now measured', esc_(nowDims))
        : (nowDims ? row('Measurements', esc_(nowDims)) : '')) +
      (movedTo ? row('Storage', esc_(movedTo)) : '') +
      row('Updated ' + term + ' total', usd_(d.total)) +
      (paid > 0 ? row('Payments received', '\u2212' + usd_(paid)) : '') +
      (paid > 0
        ? (bal < -0.005
            ? row('Credit due to you', usd_(-bal))
            : row(balanceDueLabel_(d), usd_(Math.max(0, bal))))
        : '') +
      '</table></div>';

    return {
      subject: 'We\'ve updated your winter ' + term +
        (measuredDims ? ' after measuring'
          : movedTo ? ' \u2014 storage change'
          : motorsFixed ? ' \u2014 engine details' : '') +
        ' \u00b7 ' + (d.quoteNo || ''),
      html: noticeHtml_(d, intro, box, true),
      status: 'Dimensions updated — customer notified',
      attachPdf: true
    };
  }
  /* "Our rates are final — here is your firm quote."
     ---------------------------------------------------------------------------
     The email for the day the rate card lands. It tells the customer the
     attached quote is now firm — outside a re-measure or a change of
     selections for a boat or jet ski; a golf cart or e-bike is one flat
     storage price, so its email leaves that paragraph out — and gives them exactly two ways forward: change something on
     the quote page (their own link, already filled in), or accept it as it is
     by signing and paying the deposit.

     It refuses to build rather than call a price firm that is not:
     firmQuoteBlocker_ is the whole bar, shared by preview, send, the bulk
     picker and the console button, so all four agree about every quote. */
  if (kind === 'firmquote') {
    if (firmQuoteBlocker_(d)) return null;
    const term = docTerm_(d).toLowerCase();
    const land = isLandUnit_(d);
    const unitTxt = esc_(String(d.unit || 'unit').toLowerCase());
    const rates = esc_(PRICING.ratesLabel);
    const paid = paymentsTotal_(d);
    const total = Number(d.total || 0);
    const bal = total - paid;
    const noStorage = noStorageOf_(d);
    const signed = !!d.contractUrl;
    const signLink = signed ? '' : (signUrlFor_(d) || '');
    const quoteUrl = quoteLinkFor_(d);
    const payBy = esc_((d.season && d.season.payBy) || SEASON.payByDate);
    const paidInFull = paid > 0.005 && bal <= 0.005;

    let intro = 'Our <b>' + rates + '</b> winter rates are now final, and your ' + term +
      ' has been updated to them. <b>The attached ' + term + ' is your firm price for the season.</b>' +
      (land
        // Golf carts and e-bikes are one flat storage price: nothing can move
        // it, so there is nothing to say about what would.
        ? ''
        : '<br><br>The only things that would change it are the details themselves: if we measure your ' +
          unitTxt + ' when it arrives and the size differs from what is on the ' +
          term + ', or if you add, remove or change services. Either way you\'ll see the new total ' +
          'before you are asked to pay it.');
    if (paid > 0.005) {
      intro += '<br><br>We already have your payment of <b>' + usd_(paid) + '</b> on this ' + term +
        ' — thank you.' + (paidInFull ? ' That covers it in full.' : ' Your balance at the final rates is below.');
    }

    const rowsHtml =
      moneyRow_('Firm ' + term + ' total', usd_(total), true) +
      (paid > 0.005
        ? moneyRow_('Payments received', '\u2212' + usd_(paid), false) +
          (bal < -0.005 ? moneyRow_('Credit due to you', usd_(-bal), true)
            : moneyRow_(balanceDueLabel_(d), usd_(Math.max(0, bal)), true))
        : (noStorage ? ''
          : payByPassed_((d.season && d.season.payBy) || '') ? moneyRow_(balanceDueLabel_(d), usd_(total), true)
          : moneyRow_(lockinCopy().depositEmail, usd_(d.deposit), false)));
    const box = '<div style="background:#FDFCF7;border:1px solid #C7D5E0;border-radius:8px;padding:14px 18px;margin:4px 0 16px">' +
      '<table width="100%" cellpadding="0" cellspacing="0">' + rowsHtml + '</table></div>';

    const choice = function (n, title, body, btns) {
      return '<div style="border:1px solid #C7D5E0;border-radius:8px;padding:14px 16px;margin:0 0 12px">' +
        '<div style="font-size:15px;font-weight:bold;color:#14293E;margin-bottom:4px">' + (n ? n + ' ' : '') + title + '</div>' +
        '<div style="font-size:13.5px;color:#1D2B38;line-height:1.5;margin-bottom:10px">' + body + '</div>' +
        btns + '</div>';
    };
    /* A golf cart or e-bike has nothing to change, so it gets no Option 1 and
       the one remaining box is not numbered or worded as a choice. */
    const opt1 = land ? '' : choice('Option 1 —', 'Want to change something?',
      'Open your ' + term + ' online — everything you chose is already filled in. Change whatever you like and ' +
      'save it: your new total shows straight away, and we\'re notified of the change.',
      buttonHtml_(quoteUrl, 'Review or change my ' + term, '#4A81A6'));
    const opt2N = land ? '' : 'Option 2 —';
    const opt2T = land ? 'Next steps' : 'Happy with it as it is?';
    let opt2;
    if (paidInFull && signed) {
      opt2 = choice(opt2N, opt2T,
        (land ? 'You\'re' : 'Then you\'re') +
        ' all set — we have your signed agreement and your payment. Nothing more to do.', '');
    } else {
      const steps = [];
      if (signLink) steps.push('sign your winter services agreement');
      if (!paidInFull) steps.push(paid > 0.005 || noStorage ? 'pay online' : 'pay your deposit');
      const body = (signed ? 'We already have your signed agreement on file. ' : '') +
        (steps.length
          ? (land ? 'To confirm it, ' : 'Accept the attached ' + term + ' exactly as it is: ') + steps.join(', then ') +
            '. Please put quote # <b>' + esc_(d.quoteNo || '') + '</b> in the payment memo.'
          : 'Give us a call on (815) 433-2200 and we\'ll get your agreement to you.');
      const btns = (signLink ? buttonHtml_(signLink, 'Review &amp; sign my agreement', '#14293E') + signConfirmHtml_() : '') +
        (paidInFull ? '' : buttonHtml_(PAYMENT_URL,
          (paid > 0.005 || noStorage) ? 'Pay online' : 'Pay my deposit online', '#C08A22') +
          financeButtonHtml_(financeOfferUrl_(d)));
      opt2 = choice(opt2N, opt2T, body, btns);
    }

    return {
      subject: 'Your firm ' + PRICING.ratesLabel + ' winter ' + term + ' \u00b7 ' + (d.quoteNo || ''),
      html: noticeHtml_(d, intro, box + opt1 + opt2, false),
      status: 'Firm quote sent',
      attachPdf: true
    };
  }
  /* "We still need your signature." The chase for a quote with no signed
     agreement on file -- most often one that has already paid a deposit, which
     is the pairing the console tags in red on the storage view.

     Staff-clicked, one quote at a time, and deliberately NOT in BULK_KINDS_ or
     on either automatic trigger: whether somebody has been chased enough is a
     judgement call, and a mailshot to everybody without a contract would reach
     the customers who signed on paper at the counter.

     The link is rebuilt here like every other sign link (see the "review &
     sign" rules in docs/ref/EMAILS.md), so a slip staff typed into the console
     weeks after the quote was saved is what reaches Adobe. */
  /* "HERE ARE YOUR QUOTES" — the staff-priced requests waiting on the
     customer, each with its price, and one button to the page where they
     Accept, Decline or ask us to call (service-quotes.html). The answers are
     NOT links in the email: a mail scanner that follows every link would
     otherwise accept a quote on the customer's behalf. Nothing waiting, no
     email. Sets no status (like the sign chase) — Email History records it. */
  if (kind === 'offers') {
    if (isStartedQuote_(d)) return null;
    const link = offersLinkFor_(d);
    const open = offersOf(d.manual).filter(offerOpen);
    if (!open.length || !link) return null;
    const unitTxt = esc_(d.unit || 'unit');
    const rows = open.map(function (pr) {
      return '<tr><td style="padding:8px 0;border-bottom:1px solid #E2E9EF">' + esc_(pr.label) +
        (offerStatus(pr) === 'call' ? '<br><span style="font-size:12.5px;color:#5C7185">You asked us to call you about this one — we will, or answer it below any time.</span>' : '') +
        '</td><td align="right" style="padding:8px 0;border-bottom:1px solid #E2E9EF;font-weight:bold;white-space:nowrap">' +
        usd_(pr.amt) + '</td></tr>';
    }).join('');
    const intro = 'You asked us to price ' + (open.length === 1 ? 'a service' : 'some services') +
      ' for your ' + unitTxt + ', and ' + (open.length === 1 ? 'here is the quote' : 'here are the quotes') + '.' +
      '<div style="background:#FDFCF7;border:1px solid #C7D5E0;border-radius:8px;padding:10px 18px;margin:16px 0">' +
      '<table width="100%" cellpadding="0" cellspacing="0">' + rows + '</table></div>' +
      '<b>Nothing is added to your ' + docTerm_(d).toLowerCase() + ' until you say yes.</b> For each one you can ' +
      '<b>Accept</b>, <b>Decline</b>, or tell us to <b>call you</b> if you have questions — the button below ' +
      'opens your quotes with everything filled in.';
    const btn = '<div style="margin:6px 0 10px">' + buttonHtml_(link, 'Review my quotes', '#C08A22') + '</div>' +
      '<div style="font-size:13px;color:#5C7185;margin-bottom:4px">Rather talk it through? Call us at (815) 433-2200 — ' +
      'your quote number is <b>' + esc_(d.quoteNo || '') + '</b>.</div>';
    return { subject: (open.length === 1 ? 'Here\'s your quote' : 'Here are your quotes') + ' — Quest Watersports · ' + (d.quoteNo || ''),
      html: noticeHtml_(d, intro, btn, false), status: '' };
  }
  if (kind === 'signreminder') {
    const signLink = signUrlFor_(d);
    /* No web form configured means no link, and an "almost there, just sign"
       with nothing to click is worse than no email at all. Every caller of
       signUrlFor_ treats '' as "no signing step"; this one refuses to build. */
    if (!signLink) return null;
    /* A lead has no selections, no price and nothing to agree to. doPost
       already refuses to send a lead row a customer copy; this is the same
       boundary on the staff-clicked path. */
    if (isStartedQuote_(d)) return null;
    const term = docTerm_(d).toLowerCase();
    const land = isLandUnit_(d);
    const paid = paymentsTotal_(d);
    const st = effectiveState_(d) || d.state || {};
    const haveSlip = !!String((st.slipNo !== undefined ? st.slipNo : d.slipNo) || '').trim();
    const unitTxt = esc_(d.unit || 'unit');
    const collect = land ? 'collect your ' + unitTxt : 'haul your ' + unitTxt + ' out';

    let intro = paid > 0.005
      ? 'Thanks — we have your payment of <b>' + usd_(paid) + '</b> on this ' + term +
        ', and your ' + unitTxt + ' is on our list for the winter. One thing is still ' +
        'outstanding: we don\'t have your signed winter services agreement yet.'
      : 'A quick nudge on your winter ' + term + ': we don\'t have your signed winter ' +
        'services agreement yet.';
    intro += '<br><br>We need it on file before we ' + collect +
      ', so it\'s worth getting out of the way now rather than on the day. ' +
      'It takes about a minute — the button below opens the agreement with your ' +
      'quote number already filled in, so there is nothing to look up.';
    if (!land && !haveSlip) {
      /* Slip_Number is left editable on the Adobe side precisely so the one
         person who definitely knows it can type it — see
         docs/adobe-webform-field-map.md. Asked for only when we don't have it. */
      intro += '<br><br>If your ' + unitTxt.toLowerCase() + ' is in a slip, add the slip ' +
        'number on the form while you\'re there — it saves us a phone call.';
    }
    intro += '<br><br>Already signed it, or signed a paper copy with us at the shop? ' +
      'Nothing to do — give us a call on (815) 433-2200 and we\'ll match it up.';

    const btn = '<div style="margin:6px 0 10px">' +
      buttonHtml_(signLink, 'Review &amp; sign', '#C08A22') + '</div>' + signConfirmHtml_();

    return {
      subject: 'One thing left — your Quest winter services agreement · ' + (d.quoteNo || ''),
      html: noticeHtml_(d, intro, btn, true),
      /* Deliberately no status. Every other notice kind stamps the status
         column, but this one says nothing about where the quote is in the
         money or placement status — overwriting "Deposit received" with "Sign reminder
         sent" would take that off the console pill and off the storage sheets.
         The send is recorded in Email History either way, which is what staff
         read to answer "have we chased this one?". */
      status: ''
    };
  }
  if (kind === 'stored') {
    const land = isLandUnit_(d);
    const intro = 'Good news — your ' + esc_(d.unit) + ' is safely with us for the winter. We photograph every unit as it arrives so you have a record of its condition' + (photos ? ' — you can view your photos any time using the button below.' : '.') + ' We\'ll see you in the spring, and we\'ll be in touch before ' + (land ? 'your ' + esc_(d.unit).toLowerCase() + '\'s return.' : 'relaunch.');
    const btn = photos ? '<div style="margin:6px 0 2px">' + buttonHtml_(photos, 'View arrival photos', '#14293E') + '</div>' : '';
    return { subject: 'We have your ' + d.unit + ' — Quest Watersports',
      html: noticeHtml_(d, intro, btn, true, { gentle: true }), status: 'Stored — customer notified' };
  }
  /* END-OF-SEASON NOTE. The autumn counterpart to the spring alert: a gentle
     nudge that the season is closing, a last opening to add detailing or other
     winter work, and the haul-out timing question.

     It only offers a detail quote to someone who has NOT already asked for one.
     Being sold something you already requested reads as nobody having looked at
     your file -- which is exactly the impression a service business cannot
     afford. hasDetailing_ checks the priced lines, the outstanding requests and
     the staff-priced journal, so all three count as "already asked". */
  if (kind === 'fall') {
    const land = isLandUnit_(d);
    const unitTxt = esc_(d.unit || 'unit');
    const outPhrase = land ? 'picked up for the winter' : 'out of the water';
    const base = surveyBase_(d);

    let intro = 'It always comes around quicker than it should — the season is winding down. ' +
      'There is usually a little good weather left, so there is no rush, but when you are ready ' +
      'we will take it from there and look after your ' + unitTxt + ' over the winter.';

    if (!hasDetailing_(d)) {
      /* Only shown when they have not already asked. */
      const awkwardLater = land
        ? 'and for the jobs that are easier done before it goes away for the winter'
        : 'and for the jobs that are awkward once a boat is wrapped or up on stands';
      intro += '<br><br><b>Anything you would like done while we have it?</b> Autumn is the easy ' +
        'time for detailing, ' + awkwardLater + '. If you would like a price for detailing or any ' +
        'other work, just reply to this email or call us on (815) 433-2200 and we will add it to ' +
        'your ' + docTerm_(d).toLowerCase() + '.';
    } else {
      intro += '<br><br>We already have your detailing request on file, so that is in hand. If ' +
        'there is anything else you would like done while we have it, reply to this email or call ' +
        'us on (815) 433-2200.';
    }

    const askQ = land
      ? '<b>When would you like us to collect it?</b>'
      : '<b>When would you like to be ' + outPhrase + '?</b>';
    intro += '<br><br>' + askQ + ' Tap whichever fits below — it helps us plan, and ' +
      'you can change it later by calling us.';

    let buttons = '';
    if (base) {
      buttons = '<div style="margin:6px 0 10px">' +
        buttonHtml_(base + '&done=now', land ? 'I\'m ready now' : 'I\'m ready to come out now', '#14293E') +
        buttonHtml_(base + '&done=date', 'I have a date in mind', '#4A81A6') +
        buttonHtml_(base + '&done=call', 'I\'ll call to arrange it', '#C08A22') +
        '</div>' +
        '<div style="font-size:13px;color:#5C7185;margin-bottom:4px">' +
        (land ? 'Collections' : 'Haul-outs') + ' scheduled after ' +
        esc_((d.season && d.season.payByShort) || 'the cutoff date') +
        ' are subject to a late retrieval surcharge.</div>';
    }

    return {
      subject: 'The season is winding down — let\'s plan your ' +
        (land ? 'pick-up' : 'haul-out') + ' · ' + (d.quoteNo || ''),
      html: noticeHtml_(d, intro, buttons, true),
      status: 'End-of-season note sent'
    };
  }
  if (kind === 'spring') {
    const land = isLandUnit_(d);
    const base = WEB_APP_URL;
    const mk = function (pref, label, bg) {
      const u = base + '?action=launchpref&quote=' + encodeURIComponent(d.quoteNo) + '&ln=' + encodeURIComponent(d.lastName || '') + '&pref=' + pref;
      return buttonHtml_(u, label, bg);
    };
    const backPhrase = land ? 'heads back out' : 'goes back in the water';
    const whenQ = land ? 'When would you like it back?' : 'When would you like to launch?';
    const intro = 'It\'s almost spring — ' + (land ? 'time to plan your ' + esc_(d.unit) + '\'s return!' : 'relaunch season is coming up!') + ' Two quick things:<br><br>' +
      '<b>1. Any last-minute work?</b> If there\'s anything you want done before your ' + esc_(d.unit) + ' ' + backPhrase + ' — service, detail, accessories — reply to this email or call us now, while it\'s still easy to get to.<br><br>' +
      '<b>2. ' + whenQ + '</b> Tap one below. We can\'t commit to exact dates — weather and the occasional mechanical surprise on units ahead of you can shift the schedule — but your preference sets where you land in the line, and we\'ll email you when you\'re up next.';
    const buttons = '<div style="margin:6px 0 10px">' + mk('early', 'As early as possible', '#14293E') + mk('any', 'Any time works', '#4A81A6') + mk('late', 'As late as possible', '#C08A22') + '</div>';
    return { subject: 'It\'s almost spring — let\'s plan your ' + (land ? esc_(d.unit).toLowerCase() + '\'s return' : 'relaunch') + ' · ' + d.quoteNo,
      html: noticeHtml_(d, intro, buttons, true), status: 'Spring alert sent' };
  }
  /* The autumn counterpart of "you're up next". Same purpose — we are about to
     touch your unit, speak now — but pointing the other way: we are taking the
     boat OUT, not putting it in. Sharing one kind and flipping the verbs was
     tempting and would have been wrong: the last-minute request that matters in
     spring ("anything before it goes in?") is not the one that matters in
     autumn ("anything to do while we have it?"). */
  if (kind === 'upnextfall') {
    const land = isLandUnit_(d);
    const whenTxt = String(extra || 'in the next few days');
    const verb = land
      ? 'collect your ' + esc_(d.unit)
      : 'haul out your ' + esc_(d.unit);
    /* What we do and don't already know. If a crew turns up without a key
       location or a slip number, the trip is wasted — so this is the one email
       where asking for it is worth the space. */
    const stF = effectiveState_(d) || d.state || d || {};
    const keyLoc = String((stF.keyLoc !== undefined ? stF.keyLoc : d.keyLoc) || '').trim();
    const slipNo = String((stF.slipNo !== undefined ? stF.slipNo : d.slipNo) || '').trim();
    const trailerLoc = String((stF.trailerLoc !== undefined ? stF.trailerLoc : d.trailerLoc) || '').trim();
    const need = missingHaulInfo_(d);

    /* Keys are a boat / jet ski / golf cart thing — an e-bike has none, and
       telling somebody to leave keys for one reads as a form letter. */
    const prep = isBike_(d)
      ? 'Worth doing before then: take off anything you want to keep over the winter, ' +
        'and let us know if the battery needs collecting with it.'
      : 'Worth doing before then: take anything off you want to keep over the winter.';
    const intro = 'You\'re up next — we expect to ' + verb + ' <b>' + esc_(whenTxt) + '</b>. ' +
      'Weather or a surprise on a unit ahead of you can shift things slightly; we\'ll let you ' +
      'know if anything changes.<br><br>' +
      prep + ' If there is any work you would like ' +
      'done while we have it, now is the easiest time to add it — just call us on ' +
      '(815) 433-2200.';

    let ask = '';
    if (need.length) {
      const items = [];
      if (need.indexOf('keys') > -1) {
        items.push('<b>Where will the keys be?</b> On the ' + esc_(String(d.unit || 'unit')).toLowerCase() +
          ', at the front desk, with a neighbour — anywhere we can find them without you being there.');
      }
      if (need.indexOf('slip') > -1) {
        items.push('<b>Which slip is it in?</b> So the crew goes straight to it — or if it ' +
          'is not in the water, tell us where to find it.');
      }
      ask =
        '<div style="background:#FDFCF7;border:1px solid #C08A22;border-radius:8px;padding:16px 18px;margin:4px 0 8px">' +
        '<div style="font-size:15px;font-weight:bold;color:#14293E;margin-bottom:6px">' +
        (items.length > 1 ? 'Two things we still need from you' : 'One thing we still need from you') +
        '</div>' +
        '<div style="font-size:13.5px;color:#14293E;line-height:1.55">' +
        items.map(function (x) { return '&bull; ' + x; }).join('<br>') + '</div>' +
        '<div style="font-size:13px;color:#5C7185;margin-top:10px">Just reply to this email or call us ' +
        'on (815) 433-2200. Without ' + (items.length > 1 ? 'them' : 'it') +
        ' we may not be able to ' + (land ? 'collect' : 'haul') +
        ' on the day.</div></div>';
    } else {
      /* We think we know. Say it back, because a key location six months old is
         the kind of thing that quietly stops being true. */
      const have = [];
      if (keyLoc) have.push('your keys as <b>' + esc_(keyLoc) + '</b>');
      if (slipNo) have.push('your slip as <b>' + esc_(slipNo) + '</b>');
      /* Never asked for (missingHaulInfo_ leaves it optional), but said back
         when the customer or staff recorded one — a trailer that moved over
         the winter is the same kind of quietly-stale fact as the keys. */
      if (trailerLoc) have.push('your trailer location as <b>' + esc_(trailerLoc) + '</b>');
      if (have.length) {
        ask = '<div style="font-size:13px;color:#5C7185;margin:4px 0 8px">We have ' +
          (have.length > 1 ? have.slice(0, -1).join(', ') + ' and ' + have[have.length - 1] : have[0]) +
          '. If that has changed, reply and let us know.</div>';
      }
    }
    return {
      subject: 'You\'re up next — ' + (land ? 'pick-up ' : 'haul-out ') + whenTxt + ' · ' + d.quoteNo,
      html: noticeHtml_(d, intro, ask, true),
      status: 'Up next (haul-out) — customer notified'
    };
  }
  if (kind === 'upnext') {
    const land = isLandUnit_(d);
    const whenTxt = String(extra || 'in the next few days');
    const verb = land ? 'bring your ' + esc_(d.unit) + ' back' : 'launch your ' + esc_(d.unit);
    const intro = 'You\'re up next! We expect to ' + verb + ' <b>' + esc_(whenTxt) + '</b>. As always, weather or a surprise on a unit ahead of you can shift things slightly — we\'ll let you know if anything changes. If you have any last-minute requests, now is the moment to call.';
    return { subject: 'You\'re up next — ' + (land ? 'return delivery ' : 'relaunch ') + whenTxt + ' · ' + d.quoteNo,
      html: noticeHtml_(d, intro, '', true), status: 'Up next — customer notified' };
  }
  if (kind === 'splash') {
    const bike = isBike_(d), land = isLandUnit_(d);
    const headline = bike ? 'Your e-bike is ready to ride!' : land ? 'Your ' + esc_(d.unit).toLowerCase() + ' is back home!' : 'You\'re back in the water!';
    const bodyLead = bike ? 'Your e-bike is tuned up, charged, and back with you' : land ? 'Your ' + esc_(d.unit) + ' is back at Heritage Harbor and ready to go' : 'Your ' + esc_(d.unit) + ' is back in the water';
    const photoWord = land ? 'return photos' : 'relaunch photos';
    const intro = bodyLead + (photos ? ' — ' + photoWord + ' are at the button below.' : '.') + (land ? ' Thanks for wintering with Quest. Have a great summer!' : ' Thanks for wintering with Quest. Have a great summer, and we\'ll see you on the water!');
    const btn = photos ? '<div style="margin:6px 0 2px">' + buttonHtml_(photos, 'View ' + photoWord, '#14293E') + '</div>' : '';
    return { subject: headline + ' · ' + d.quoteNo, html: noticeHtml_(d, intro, btn, true), status: 'Relaunched — customer notified' };
  }
  /* LAST CALL FOR STORAGE (`lastcall`) — Chris, Nov 2026: "a last check in
     with customers I haven't received a deposit or contract from that lets
     them know that the November 15th date is coming and our $225 late pull
     out requested fee and the 10% late invoice fee get added on soon".

     It carries their quote as a PDF and the three ways to settle it: change
     the quote (their own link), sign (rebuilt by signUrlFor_, dropped once a
     contract is on file) and pay (dropped once paid in full). lastCallBlocker_
     is the whole bar — shared by the builder, the preview, the send and the
     bulk picker, so they cannot disagree about a quote. The fee, the
     percentage and the date all come from the quote's own season stamp and
     the engine, never typed here, so next season's rollover moves them too.

     Sets no status, for the sign chase's reason: a quote that has paid its
     deposit but not signed must keep "Deposit received" on the console pill
     and the storage sheets. Email History records the send. */
  if (kind === 'lastcall') {
    if (lastCallBlocker_(d)) return null;
    const term = docTerm_(d).toLowerCase();
    const land = isLandUnit_(d);
    const unitTxt = esc_(String(d.unit || 'unit').toLowerCase());
    const paid = paymentsTotal_(d);
    const total = Number(d.total || 0);
    const bal = total - paid;
    const signed = !!d.contractUrl;
    const hasDep = paid > 0.005;
    const signLink = signed ? '' : (signUrlFor_(d) || '');
    const quoteUrl = quoteLinkFor_(d);
    const sn = d.season || {};
    const payBy = esc_(sn.payBy || SEASON.payByDate);
    const payByShort = esc_(sn.payByShort || SEASON.payByShort);
    const fee = usd_(Number(sn.lateRetrievalFee) || PRICES.lateRetrieval);
    const pct = Number(RULES.latePct) || 10;
    const feeNum = Number(sn.lateRetrievalFee) || PRICES.lateRetrieval;
    const noStorage = noStorageOf_(d);

    /* WHEN THE LATE RETRIEVAL FEE APPLIES — Chris, Nov 2026: only when the
       customer's own timing puts it after the date: they sign up after it, or
       ask us to bring the unit in after it. A boat still in the water after
       the date because we have not reached it yet owes nothing extra, and the
       email says so, so nobody already on the list reads this as a threat.
       Waiting past the date to sign up also means paying in full up front:
       the balance plus the late percentage, then the fee on top. */
    const missing = !hasDep && !signed ? 'your deposit or your signed winter services agreement'
      : !hasDep ? 'your deposit' : 'your signed winter services agreement';
    let intro = 'This is our last check-in before the <b>' + payBy + '</b> winter storage deadline. ' +
      'We still haven\'t received ' + missing + ' for your ' + unitTxt + '.';
    if (hasDep) intro += ' (We do have your payment of <b>' + usd_(paid) + '</b> — thank you.)';
    if (signed) intro += ' (We do have your signed agreement — thank you.)';
    /* Chris, Nov 2026: "if all we're waiting on is a contract, I'm not going
       to charge someone a penalty." A customer whose money is in is signed up
       as far as fees go: no late retrieval fee for a late signature, and no
       "signing up after costs more". What still holds is the ordinary invoice
       term every customer has — a balance unpaid after the date goes up by the
       late percentage — so that comparison stays, and only when a balance is
       actually owed. */
    const contractOnly = hasDep && !signed;
    if (contractOnly) {
      /* Chris: don't mention a fee for the contract at all — no leniency
         announced, just what we need and by when. */
      intro += '<br><br>We do need it signed before we can ' + (land ? 'pick up your ' : 'pull your ') + unitTxt +
        ', so please take care of it before ' + payByShort + '.' +
        (bal > 0.005 ? ' As on every invoice, a balance still unpaid after ' + payByShort + ' goes up by ' + pct + '%.' : '') +
        ' Your ' + term + ' is attached, and each button below takes about a minute.';
    } else intro += '<br><br><b>Signing up after ' + payByShort + ' costs more.</b> ' +
      (bal > 0.005
        ? 'Payment in full is due at sign-up, with a ' + pct + '% late fee added to the balance and a ' +
          fee + ' late retrieval fee on top of that.'
        : 'A ' + fee + ' late retrieval fee is added.') +
      ' The same fee applies if you ask us to ' + (land ? 'pick up your ' + unitTxt : 'pull your ' + unitTxt) +
      ' after ' + payByShort + '.' +
      '<br><br>If you\'re signed up in time, there\'s no fee — even if ' +
      (land ? 'we don\'t get to your ' + unitTxt + ' until after ' + payByShort
            : 'your ' + unitTxt + ' is still in the water after ' + payByShort + ' because we haven\'t reached it yet') +
      '. Your ' + term + ' is attached, and each button below takes about a minute.';

    /* Now vs later, in dollars — the clearest way to say it. */
    const lateBal = bal > 0.005 ? bal * (1 + pct / 100) : 0;
    const lateAll = lateBal + feeNum;
    const sub = function (t) {
      return '<tr><td colspan="2" style="padding:10px 0 2px;font-size:13px;font-weight:bold;color:#14293E;' +
        'text-transform:uppercase;letter-spacing:.4px">' + t + '</td></tr>';
    };
    let rowsHtml = moneyRow_('Your ' + term + ' total', usd_(total), false) +
      (hasDep ? moneyRow_('Payments received', '−' + usd_(paid), false) : '') +
      sub('Sign up by ' + payByShort) +
      (bal > 0.005
        ? moneyRow_(hasDep || noStorage ? 'Balance' : 'Balance (start with the ' + usd_(d.deposit) + ' deposit)', usd_(bal), true)
        : moneyRow_('Nothing more to pay', usd_(0), true)) +
      sub('Sign up after ' + payByShort + (bal > 0.005 ? ' — paid in full at sign-up' : '')) +
      (bal > 0.005
        ? moneyRow_('Balance + ' + pct + '% late fee', usd_(lateBal), false) : '') +
      moneyRow_('Late retrieval fee', usd_(feeNum), false) +
      moneyRow_('Total after ' + payByShort, usd_(lateAll), true);
    let saving = lateAll - Math.max(0, bal);
    if (contractOnly) {
      /* No fee, no "sign up after": just the balance by the date and after it. */
      rowsHtml = moneyRow_('Your ' + term + ' total', usd_(total), false) +
        moneyRow_('Payments received', '\u2212' + usd_(paid), false) +
        moneyRow_('Balance if paid by ' + payByShort, usd_(bal), true) +
        moneyRow_('Balance after ' + payByShort + ' (+' + pct + '%)', usd_(lateBal), false);
      saving = lateBal - bal;
    }
    const showBox = !contractOnly || bal > 0.005;
    const box = !showBox ? '' : '<div style="background:#FDFCF7;border:1px solid #C7D5E0;border-radius:8px;padding:14px 18px;margin:4px 0 16px">' +
      '<table width="100%" cellpadding="0" cellspacing="0">' + rowsHtml + '</table>' +
      '<div style="background:#FDF3E0;border-radius:6px;padding:10px 12px;margin-top:10px;font-size:14.5px;color:#5A431A">' +
      (contractOnly ? 'Paying the balance by ' : 'Settling up by ') + payByShort + ' saves you <b>' + usd_(saving) + '</b>.</div></div>';

    const step = function (title, body, btn) {
      return '<div style="border:1px solid #C7D5E0;border-radius:8px;padding:14px 16px;margin:0 0 12px">' +
        '<div style="font-size:15px;font-weight:bold;color:#14293E;margin-bottom:4px">' + title + '</div>' +
        '<div style="font-size:13.5px;color:#1D2B38;line-height:1.5;margin-bottom:10px">' + body + '</div>' +
        btn + '</div>';
    };
    let steps = step('Need to change anything?',
      'Open your ' + term + ' online — everything you chose is already filled in. Adjust it and save, ' +
      'and your new total shows straight away.',
      buttonHtml_(quoteUrl, 'Review or adjust my ' + term, '#4A81A6'));
    if (!signed) {
      steps += signLink
        ? step('Sign your winter services agreement',
            'The agreement opens with your quote number already filled in.',
            buttonHtml_(signLink, 'Review &amp; sign my agreement', '#14293E') + signConfirmHtml_())
        : step('Sign your winter services agreement',
            'Call us on (815) 433-2200 and we\'ll get your agreement to you.', '');
    }
    if (bal > 0.005) {
      steps += step(hasDep || noStorage ? 'Pay your balance' : 'Pay your deposit',
        'Please put quote # <b>' + esc_(d.quoteNo || '') + '</b> in the payment memo.',
        buttonHtml_(PAYMENT_URL, hasDep || noStorage ? 'Pay online' : 'Pay my deposit online', '#C08A22'));
      /* Synchrony: off with FINANCING.applyUrl, like signing is off with the
         web form unset. The figures are on the page, worked out on what they
         owe the day they open it — not frozen into an email. */
      const finUrl = financeLinkFor_(d);
      if (finUrl) {
        const opts = financeOptions(bal);
        const lo = opts.reduce(function (a, o) { return Math.min(a, o.months); }, 99);
        const hi = opts.reduce(function (a, o) { return Math.max(a, o.months); }, 0);
        steps += step('Prefer monthly payments?',
          'Apply and pay with Synchrony — plans from ' + lo + ' to ' + hi + ' months. Pick a plan to see ' +
          'your exact total, then apply in a couple of minutes.',
          buttonHtml_(finUrl, 'Pay over time with Synchrony', '#14293E'));
      }
    }
    steps += '<div style="font-size:13px;color:#5C7185;line-height:1.5;margin-bottom:4px">' +
      'Already taken care of it, or signed a paper copy with us at the shop? Thank you — give us a call ' +
      'and we\'ll match it up. Not storing with us this winter? Just reply and let us know, and we\'ll ' +
      'stop the reminders.</div>';

    return {
      subject: 'Last call: settle your winter storage by ' + (sn.payByShort || SEASON.payByShort) +
        ' · ' + (d.quoteNo || ''),
      html: noticeHtml_(d, intro, box + steps, false),
      status: '',
      attachPdf: true
    };
  }
  /* SYNCHRONY FOLLOW-UP (`finfollow`) — Chris, Nov 2026: someone clicked
     Apply for Synchrony and never came back to authorize. Staff check the
     Business Center (Name & Phone lookup — we cannot see Synchrony's side),
     then send ONE of two versions from the quote, `extra` saying which:
       'approved' — "your account is approved, one step left": a button
                    straight to the authorize step with their plan picked;
       'notyet'   — "still want to pay over time?": the finance link, or pay another
                    way. Never says they were declined: staff may not know, and
                    it is not ours to say.
     Plan, fee and total are priced on what is owed NOW. Sets no status (the
     sign chase's reason); Email History records it. finFollowBlocker_ is the
     whole bar, shared with the preview, the send and the console. */
  if (kind === 'finfollow') {
    if (finFollowBlocker_(d)) return null;
    const f = d.finance;
    const term = docTerm_(d).toLowerCase();
    const q = financeQuote(financeBalance_(d), f.key);
    const approved = extra === 'approved';
    const plan = q.months + '-month ' + String(q.plan).toLowerCase();
    const link = financeLinkFor_(d) + '&plan=' + encodeURIComponent(q.key) + (approved ? '&go=auth' : '');
    const box = '<div style="background:#FDFCF7;border:1px solid #C7D5E0;border-radius:8px;padding:14px 18px;margin:4px 0 16px">' +
      '<table width="100%" cellpadding="0" cellspacing="0">' +
      moneyRow_('Plan', esc_(q.months + ' months — ' + q.plan), false) +
      moneyRow_('Balance', usd_(q.base), false) +
      moneyRow_(esc_(FINANCING.feeLabel), usd_(q.fee), false) +
      moneyRow_('Total on Synchrony', usd_(q.total), true) +
      (q.withInterest
        ? moneyRow_('Fixed monthly payment (incl. interest)', usd_(q.monthly), false)
        : moneyRow_('Even monthly payments', usd_(q.monthly) + ' × ' + q.months + (q.interest ? ' + interest' : ''), false)) +
      '</table></div>';
    let intro, btns, subject;
    if (approved) {
      intro = 'Good news — your Synchrony account is approved. <b>There\'s one step left:</b> authorize the charge ' +
        'so we can run it on your account. Your ' + plan + ' plan is already picked; it takes about a minute.';
      btns = '<div style="margin:6px 0 10px">' + buttonHtml_(link, 'Finish with Synchrony', '#C08A22') + '</div>' +
        '<div style="font-size:13px;color:#5C7185;line-height:1.5">Want a different plan? You can change it on the same page ' +
        'before you authorize.</div>';
      subject = 'One step left — authorize your Synchrony plan · ' + (d.quoteNo || '');
    } else {
      intro = 'You started a Synchrony application for your winter ' + term + '. If you didn\'t get the chance to ' +
        'finish, you can pick up where you left off — or, if you\'d rather pay another way, that\'s easy too.';
      btns = '<div style="margin:6px 0 10px">' + buttonHtml_(link, 'Pay over time with Synchrony', '#14293E') +
        buttonHtml_(PAYMENT_URL, 'Pay online', '#C08A22') + '</div>' +
        (quoteLinkFor_(d) ? '<div style="font-size:13px;color:#5C7185;line-height:1.5">Need to change anything first? ' +
          '<a href="' + quoteLinkFor_(d) + '" style="color:#4A81A6">Review or adjust your ' + term + '</a>.</div>' : '');
      subject = 'Still want to pay over time with Synchrony? · ' + (d.quoteNo || '');
    }
    return { subject: subject, html: noticeHtml_(d, intro, box + btns, false), status: '' };
  }
  if (kind === 'latewarn') {
    const paid = paymentsTotal_(d);
    const bal = Number(d.total || 0) - paid;
    if (bal <= 0.005) return null;
    /* Chris, Nov 2026, after customers reacted badly to the earlier wording:
       storing customers are few this year and every one matters, so this is a
       thank-you and a reminder, never a threat. It still has to do its job:
       nobody pays in April saying they had no idea. So it (1) says the date
       has been in front of them before, without blaming anyone, and (2) gives
       three equally fine ways forward — pay, finance with Synchrony (only
       when it is offered), or just tell us when. The late charge is still
       there in dollars (latePenalty_), kept small and last, framed as
       "so it's never a surprise". "Settle up now" stays in the subject only.

       AFTER the pay-by date (Chris, Nov 2026) it says what was due and that
       settling now OR reaching out with when they can lets us waive the 10%
       — but that with no payment and no word, the 10% and then the 2% monthly
       charge will have to be applied. Calling is a way to agree a short
       timeline, not a way out of paying: "flexible within reason if they
       communicate with us". If staff have already added the late fee
       (adminLateFee — an Adjustments line naming "late"), nothing is promised
       about it; the same offer is made about the monthly charge instead. */
    const pen = latePenalty_(d, bal);
    const payByShort = esc_((d.season && d.season.payByShort) || SEASON.payByShort);
    const pb = new Date(String((d.season && d.season.payBy) || SEASON.payByDate));
    const pastDue = !isNaN(pb.getTime()) && Date.now() >= new Date(pb.getFullYear(), pb.getMonth(), pb.getDate() + 1).getTime();
    let finOn = false;
    try { finOn = !!financeOfferUrl_(d); } catch (e) {}
    const P = '<p style="margin:0 0 12px">';
    const LI = '<li style="margin:0 0 6px">';
    const term = docTerm_(d).toLowerCase();
    const thanks = P + 'Thank you for storing with Quest this winter — we really appreciate your business.</p>';  // not "sticking with us": many are first-time customers (Chris, Nov 2026)
    const seen = 'That date is on your quote and we mention it when deposits are taken, but with everything going on this time of year ' +
      'it\'s easy for it to slip by';
    const options = function (timeLi) {
      return '<ul style="margin:0 0 12px;padding-left:20px">' +
        LI + '<b>Pay online</b> — the button below takes about a minute.</li>' +
        (finOn ? LI + '<b>Finance it with Synchrony</b> — your ' + term + ' is settled right away, and you get the flexibility of paying it off over time.</li>' : '') +
        LI + timeLi + '</li></ul>';
    };
    const bye = '<p style="margin:0">If a payment is already on its way, thank you — please disregard this note.</p>';
    let intro;
    if (!pastDue) {
      intro = thanks +
        P + 'This is just a <b>friendly reminder</b> that your winter ' + term + ' has a remaining balance of <b>' + usd_(bal) + '</b>, ' +
          'due by <b>' + payByShort + '</b>. ' + seen + ' — so we wanted to make sure it reached you.</p>' +
        P + 'Whatever works best for you is fine with us:</p>' +
        options('<b>Need a little time?</b> Just reply to this email or call us at (815) 433-2200 and let us know when you expect to take care of it. That\'s all we need — we\'re happy to work with you.') +
        '<p style="margin:0 0 12px;font-size:13px;color:#5C7185;line-height:1.5">So it\'s never a surprise: ' + pen.text + ' ' +
          pen.avoid + (finOn ? ', and so does financing.' : '.') + '</p>' + bye;
    } else {
      const r2 = function (x) { return Math.round(x * 100) / 100; };
      const pct = Number(RULES.latePct) || 10;
      const mp = Number(RULES.monthlyPct) || 2, mmin = Number(RULES.monthlyMin) || 5;
      const feeOn = ((d.manual && d.manual.adjustments) || []).some(function (x) {
        return x && Number(x.amt) > 0 && /late/i.test(String(x.label || '')) && !/retriev/i.test(String(x.label || ''));
      });
      const fee = feeOn ? 0 : r2(bal * pct / 100);
      const monthly = r2(Math.max((bal + fee) * mp / 100, mmin));
      const lsTxt = String((d.season && d.season.lateStart) || SEASON.lateChargeStart || '');
      const ls = new Date(lsTxt);
      const monthlyWhen = (!isNaN(ls.getTime()) && Date.now() < ls.getTime())
        ? 'a ' + mp + '% monthly service charge of <b>' + usd_(monthly) + '</b> a month starting ' + esc_(lsTxt)
        : 'a ' + mp + '% monthly service charge of <b>' + usd_(monthly) + '</b> for each month it stays open';
      const timeLi = '<b>Need a little time?</b> Reply to this email or call us at (815) 433-2200 and let us know when you\'ll be able to take care of it — we\'ll work out a short timeline with you.';
      intro = thanks +
        P + 'This is a <b>friendly reminder</b> that the remaining balance of <b>' + usd_(bal) + '</b> on your winter ' + term +
          ' was due on <b>' + payByShort + '</b>' + (feeOn ? ', and the ' + pct + '% late fee has been added per the storage terms' : '') + '. ' +
          seen + ', so we wanted to reach out ' + (feeOn ? 'before anything more is added.' : 'before any late charges are added.') + '</p>' +
        P + (feeOn
          ? '<b>If you settle up now, or reach out and let us know when you\'ll be able to, we can hold off on the monthly service charge.</b> Any of these works:'
          : '<b>If you settle up now, or reach out and let us know when you\'ll be able to, we can waive the ' + pct + '% late fee.</b> Any of these works:') + '</p>' +
        options(timeLi) +
        P + 'We\'re glad to be flexible when we hear from you. If we don\'t receive a payment or hear from you, though, we\'ll have to apply the storage terms: ' +
          (feeOn ? monthlyWhen + '.' : 'the ' + pct + '% late fee of <b>' + usd_(fee) + '</b>, and then ' + monthlyWhen + '.') + '</p>' + bye;
    }
    /* Synchrony rides in the balance box beside Pay online (noticeHtml_). */
    return { subject: 'Settle up now: open balance on your Quest winter ' + docTerm_(d).toLowerCase() + ' · ' + d.quoteNo,
      html: noticeHtml_(d, intro, '', true, { noDueNote: true, oneRow: true }), status: 'Late fee warning sent' };
  }
  return null;
}

function adminEmailPreview(token, qn, kind, extra, staff) {
  requireAuth_(token, 'email');
  const sx = staffExtras_(staff);
  if (sx.badCc.length) return { ok: 0, error: badCcMsg_(sx) };
  const ctx = findQuoteCtx_(qn);
  if (!ctx) return { ok: 0, error: 'Quote not found.' };
  const d = ctx.d;
  if (!d.email) return { ok: 0, error: 'No customer email on this quote.' };
  const photos = String(ctx.sh.getRange(ctx.rowNum, COL.PHOTOS).getValue() || '');
  if (kind === 'updated' || kind === 'invoice') {
    /* The same builder sendCustomerEmail_ uses, so the preview is what sends.
       (It used to be a second hand-built copy, which once carried `html` twice
       and dropped the staff note.) */
    const em = customerEmailFor_(d, '', kind === 'updated', null, kind === 'invoice');
    return { ok: 1, to: d.email, cc: sx.cc, html: withStaffNote_(em.html, sx.note), subject: em.subject };
  }
  const built = buildEmailFor_(d, kind, extra, photos);
  if (!built) return { ok: 0, error: unbuildableMsg_(kind, d) };
  return { ok: 1, to: d.email, cc: sx.cc, subject: built.subject, html: withStaffNote_(built.html, sx.note) };
}

/* What staff added in the preview window: a CC to the office and a note of
   their own. Both arrive as the 5th argument of adminEmailPreview and
   adminSendEmail, and both go through here, so the preview and the send
   apply them identically -- the preview stays byte-identical to what sends.
   The CC is a checkbox, never an address typed in the console: it can only
   ever add NOTIFY_EMAIL (service@). */
function staffExtras_(staff) {
  const o = (staff && typeof staff === 'object') ? staff : {};
  /* Typed CC addresses (Chris, Nov 2026: "I want to be able to manually add
     CC email addresses"). Comma, semicolon or space separated; each must look
     like one address — no names, no angle brackets, nothing that could smuggle
     a second header. At most CC_TYPED_MAX_, duplicates and service@ folded.
     An address that does not pass is returned in `badCc` and the preview and
     the send both refuse, so a typo is fixed rather than silently dropped. */
  const list = o.cc ? [NOTIFY_EMAIL] : [];
  const badCc = [];
  String(o.ccTo || '').split(/[\s,;]+/).forEach(function (a) {
    a = a.trim();
    if (!a) return;
    if (!/^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(a) || a.length > 254) { badCc.push(a); return; }
    if (list.some(function (x) { return x.toLowerCase() === a.toLowerCase(); })) return;
    list.push(a);
  });
  if (list.length > CC_TYPED_MAX_ + (o.cc ? 1 : 0)) badCc.push('more than ' + CC_TYPED_MAX_ + ' CC addresses');
  return {
    cc: list.join(','),
    badCc: badCc,
    note: String(o.note || '').replace(/\r\n?/g, '\n').trim().slice(0, 4000)
  };
}
const CC_TYPED_MAX_ = 5;
function badCcMsg_(sx) {
  return 'Check the CC box — not a usable email address: ' + sx.badCc.slice(0, 3).join(', ') + '.';
}

/* The staff note sits right under "Hi <name>," -- a personal line reads as
   one there, ahead of the system's own wording. Both email shells
   (customerEmailHtml_ and noticeHtml_) open with that greeting; anything
   that does not falls back to the top of the body. Escaped, so a note can
   never inject markup into a customer email. */
function withStaffNote_(html, note) {
  const n = String(note || '').trim();
  if (!n) return html;
  const block = '<div style="background:#EBF1F6;border-left:4px solid #4A81A6;border-radius:6px;' +
    'padding:12px 14px;margin:10px 0 16px;font-size:15px;color:#1D2B38;line-height:1.5">' +
    esc_(n).replace(/\n/g, '<br>') + '</div>';
  const greet = /(<p style="font-size:16px;color:#1D2B38;margin:0 0 6px">Hi [^<]*<\/p>)/;
  if (greet.test(html)) return html.replace(greet, function (m) { return m + block; });
  const body = '<div style="padding:26px 28px">';
  if (html.indexOf(body) >= 0) return html.replace(body, function (m) { return m + block; });
  return block + html;
}

function photoFolder() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const ff = ensurePhotoFolders_(ctx);
  ctx.ui.alert('Photo folder for ' + ctx.quoteNo + ' (Winter & Spring subfolders inside):\n' + ff.url +
    '\n\nTip: staff can also upload straight from their phones via the staff console.');
}

function requirePhotos_(ctx) {
  const url = String(ctx.sh.getRange(ctx.rowNum, COL.PHOTOS).getValue() || '');
  if (!url) ctx.ui.alert('Tip: no photo folder on this quote yet — run "Create / open photo folder" first if you want a photo link included.');
  return url;
}

/* Menu <-> console parity: the console shows a copyable customer link on every
   quote, so the sheet offers the same thing. Read-only — it builds the link
   from the row and shows it, writes nothing and sends nothing. Desktop only,
   like every menu item (see the mobile-Sheets constraint), which is also the
   only place the dialog text can be selected and copied. */
function showQuoteLink() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const url = quoteLinkFor_(ctx.d);
  if (!url) { ctx.ui.alert('This row has no last name on it, so a customer link cannot be built.'); return; }
  ctx.ui.alert('Customer link — ' + ctx.d.quoteNo,
    'Select the link below and copy it. It opens their ' + docTerm_(ctx.d).toLowerCase() +
    ' already filled in — no quote number or last name to type.\n\n' + url,
    ctx.ui.ButtonSet.OK);
}

function sendStoredEmail() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const d = ctx.d;
  if (!d.email) { ctx.ui.alert('No customer email on this quote.'); return; }
  const photos = requirePhotos_(ctx);
  const conf = ctx.ui.alert('Send "We have your ' + d.unit + '" to ' + d.email + '?',
    photos ? 'Includes the condition-photo link.' : 'No photo link will be included.', ctx.ui.ButtonSet.YES_NO);
  if (conf !== ctx.ui.Button.YES) return;
  const intro = 'Good news — your ' + esc_(d.unit) + ' is safely with us for the winter. ' +
    'We photograph every unit as it arrives so you have a record of its condition' +
    (photos ? ' — you can view your photos any time using the button below.' : '.') +
    ' We\'ll see you in the spring, and we\'ll be in touch before relaunch.';
  const buttons = photos ? '<div style="margin:6px 0 2px">' + buttonHtml_(photos, 'View arrival photos', '#14293E') + '</div>' : '';
  sendCustomerNotice_(d, 'We have your ' + d.unit + ' — Quest Watersports', intro, buttons, true);
  ctx.sh.getRange(ctx.rowNum, COL.STATUS).setValue('Stored — customer notified');
  followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, 'stored', 'Sheet menu'));
  ctx.ui.alert('Sent to ' + d.email + '.');
}

/* Every menu email goes out through buildEmailFor_, the same builder the console
   previews and sends from. A menu item that hand-builds its own body is how the
   two consoles drift, and drift here means a customer gets wording nobody has
   looked at since it was written. */
function menuSendKind_(ctx, kind, extra) {
  const d = ctx.d;
  if (!d.email) { ctx.ui.alert('No customer email on this quote.'); return false; }
  const photos = String(ctx.sh.getRange(ctx.rowNum, COL.PHOTOS).getValue() || '');
  const built = buildEmailFor_(d, kind, extra || '', photos);
  if (!built) { ctx.ui.alert('That email could not be built for this quote.'); return false; }
  const opts = { htmlBody: built.html, name: 'Quest Watersports', replyTo: REPLY_TO };
  const logo = getLogoBlob_();
  if (logo) opts.inlineImages = { questlogo: logo };
  if (built.attachPdf) { const pdf = getPdfBlob_(d.quoteNo, d); if (pdf) opts.attachments = [pdf]; }
  if (FROM_ALIAS) opts.from = FROM_ALIAS;
  GmailApp.sendEmail(d.email, built.subject, built.subject, opts);
  if (built.status) ctx.sh.getRange(ctx.rowNum, COL.STATUS).setValue(built.status);
  followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, kind, 'Sheet menu'));
  return true;
}

function sendSpringAlert() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  if (!ctx.d.email) { ctx.ui.alert('No customer email on this quote.'); return; }
  const conf = ctx.ui.alert('Send the "It\'s almost spring" relaunch alert to ' + ctx.d.email + '?', '', ctx.ui.ButtonSet.YES_NO);
  if (conf !== ctx.ui.Button.YES) return;
  if (menuSendKind_(ctx, 'spring', '')) ctx.ui.alert('Sent.');
}

function sendFallNote() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  if (!ctx.d.email) { ctx.ui.alert('No customer email on this quote.'); return; }
  const conf = ctx.ui.alert('Send the end-of-season note to ' + ctx.d.email + '?',
    'Season winding down, a last chance to add detailing or winter work, and the haul-out timing question.',
    ctx.ui.ButtonSet.YES_NO);
  if (conf !== ctx.ui.Button.YES) return;
  if (menuSendKind_(ctx, 'fall', '')) ctx.ui.alert('Sent.');
}

/* Both send-to-all menu items are thin wrappers now: the recipient list and the
   sending live in bulkSendKind_, shared with the console. */
function menuBulkSend_(kind, blurb) {
  const ui = SpreadsheetApp.getUi();
  const cfg = BULK_KINDS_[kind];
  const t = bulkTargets_(kind);
  if (!t.targets.length) { ui.alert('No quotes with email addresses found.'); return; }
  const conf = ui.alert('Send the ' + cfg.label.toLowerCase() + ' to ' + t.targets.length + ' customer(s)?',
    blurb + ' This cannot be un-sent.', ui.ButtonSet.YES_NO);
  if (conf !== ui.Button.YES) return;
  const r = bulkSendKind_(kind, 'Sheet menu', null);   // the menu has no picker: everyone
  ui.alert(cfg.label + ' sent to ' + r.sent + ' of ' + r.total + '.');
}

function sendSpringAlertAll() {
  menuBulkSend_('spring', 'One branded email each, with launch-window buttons.');
}

function sendFallNoteAll() {
  menuBulkSend_('fall', 'One branded email each, with the haul-out timing buttons.');
}

/* Which way the unit is moving decides the whole email, so it is asked before
   the date rather than guessed from the month — a boat hauled out in March
   after a repair is still a haul-out. */
function sendUpNextEmail() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const d = ctx.d;
  if (!d.email) { ctx.ui.alert('No customer email on this quote.'); return; }
  const land = isLandUnit_(d);
  const dir = ctx.ui.alert('Which way is this one going?',
    'YES = we are ' + (land ? 'collecting it for the winter' : 'hauling it out') + '.\n' +
    'NO = we are ' + (land ? 'bringing it back' : 'launching it') + '.',
    ctx.ui.ButtonSet.YES_NO_CANCEL);
  if (dir === ctx.ui.Button.CANCEL) return;
  const kind = dir === ctx.ui.Button.YES ? 'upnextfall' : 'upnext';
  const q = kind === 'upnextfall'
    ? (land ? 'When are we collecting it?' : 'When is the haul-out?')
    : (land ? 'When is the return delivery?' : 'When is the launch?');
  const when = ctx.ui.prompt(q, 'e.g. "tomorrow", "Thursday", "in the next 2–3 days"', ctx.ui.ButtonSet.OK_CANCEL);
  if (when.getSelectedButton() !== ctx.ui.Button.OK) return;
  const whenTxt = String(when.getResponseText()).trim() || 'in the next few days';
  if (menuSendKind_(ctx, kind, whenTxt)) ctx.ui.alert('Sent to ' + d.email + '.');
}

function sendSplashEmail() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const d = ctx.d;
  if (!d.email) { ctx.ui.alert('No customer email on this quote.'); return; }
  const photos = requirePhotos_(ctx);
  const conf = ctx.ui.alert('Send "You\'re back in the water" to ' + d.email + '?',
    photos ? 'Includes the photo link.' : 'No photo link will be included.', ctx.ui.ButtonSet.YES_NO);
  if (conf !== ctx.ui.Button.YES) return;
  const bike = isBike_(d), land = isLandUnit_(d);
  const headline = bike ? 'Your e-bike is ready to ride!'
                 : land ? 'Your ' + esc_(d.unit).toLowerCase() + ' is back home!'
                 : 'You\'re back in the water!';
  const bodyLead = bike ? 'Your e-bike is tuned up, charged, and back with you'
                 : land ? 'Your ' + esc_(d.unit) + ' is back at Heritage Harbor and ready to go'
                 : 'Your ' + esc_(d.unit) + ' is back in the water';
  const photoWord = land ? 'return photos' : 'relaunch photos';
  const sendoff = land ? ' Thanks for wintering with Quest. Have a great summer!'
                       : ' Thanks for wintering with Quest. Have a great summer, and we\'ll see you on the water!';
  const intro = bodyLead + (photos ? ' — ' + photoWord + ' are at the button below.' : '.') + sendoff;
  const buttons = photos ? '<div style="margin:6px 0 2px">' + buttonHtml_(photos, 'View ' + photoWord, '#14293E') + '</div>' : '';
  sendCustomerNotice_(d, headline + ' · ' + d.quoteNo, intro, buttons, true);
  ctx.sh.getRange(ctx.rowNum, COL.STATUS).setValue('Relaunched — customer notified');
  followRow_(ctx, recordEmail_(ctx.sh, ctx.rowNum, d, 'splash', 'Sheet menu'));
  ctx.ui.alert('Sent to ' + d.email + '.');
}

/* Menu: record a collected deposit/payment; offers an emailed receipt with
 * remaining-balance or paid-in-full language */
function recordPayment() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const ui = ctx.ui, d = ctx.d;
  const already = paymentsTotal_(d);
  const signedBal = Number(d.total || 0) - already;
  const owedTxt = signedBal < -0.005
    ? 'CREDIT DUE TO CUSTOMER ' + usd_(-signedBal) + ' (enter a negative amount to record the refund)'
    : usd_(Math.max(0, signedBal));
  const amtResp = ui.prompt('Record payment — quote ' + ctx.quoteNo,
    'Amount collected.\nCurrent balance: ' + owedTxt + (already ? ' (already paid: ' + usd_(already) + ')' : ''),
    ui.ButtonSet.OK_CANCEL);
  if (amtResp.getSelectedButton() !== ui.Button.OK) return;
  const amt = Number(String(amtResp.getResponseText()).replace(/[$,\s]/g, ''));
  if (!isFinite(amt) || amt <= 0) { ui.alert('Enter a positive amount, e.g. 500 or 1422.09'); return; }
  const mResp = ui.prompt('Record payment — quote ' + ctx.quoteNo,
    'How was it paid? (e.g. Cash, Check #1042, Debit, Credit card, Zelle, ACH)', ui.ButtonSet.OK_CANCEL);
  if (mResp.getSelectedButton() !== ui.Button.OK) return;
  const method = String(mResp.getResponseText()).trim() || 'Payment';

  d.payments = d.payments || [];
  d.payments.push({ amt: amt, method: method, date: new Date().toLocaleDateString(),
                    at: new Date().toISOString(), by: 'Sheet menu' });
  const paid = paymentsTotal_(d);
  const bal = Number(d.total || 0) - paid;
  d.status = bal < -0.005 ? 'CREDIT DUE ' + usd_(-bal) : bal <= 0.005 ? 'Paid in full' : 'Payment received — balance ' + usd_(bal);
  d.ts = new Date().toISOString();

  const pdfUrl = savePdf_(d);
  let sh = ctx.sh, rowNum = ctx.rowNum;
  sh.getRange(rowNum, COL.STATUS).setValue(d.status);
  sh.getRange(rowNum, COL.PDF).setValue(pdfUrl);
  sh.getRange(rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  writeMoneyCols_(sh, rowNum, d);
  invalidateStorageView_();   // not a console call, so nothing else drops the cached lists

  let sentMsg = 'No receipt sent';
  if (d.email) {
    const conf = ui.alert('Email receipt to ' + d.email + '?',
      usd_(amt) + ' by ' + method + (bal < -0.005 ? ' — CREDIT DUE ' + usd_(-bal) : bal <= 0.005 ? ' — PAID IN FULL' : ' — remaining balance ' + usd_(bal)),
      ui.ButtonSet.YES_NO);
    if (conf === ui.Button.YES) {
      sendCustomerEmail_(d, '', false, { amt: amt, method: method });
      { const at = recordEmail_(sh, rowNum, d, 'receipt', 'Sheet menu'); if (at && at.sh) { sh = at.sh; rowNum = at.rowNum; } }
      sentMsg = 'Receipt emailed to ' + d.email;
    }
  } else sentMsg = 'No customer email on file — hand them the updated PDF';
  sendNotification_(d, sh.getName(), true, pdfUrl);
  ui.alert('Payment recorded: ' + usd_(amt) + ' by ' + method +
    '\nPaid to date: ' + usd_(paid) + ' · Balance: ' + (bal < -0.005 ? 'CREDIT DUE ' + usd_(-bal) : bal <= 0.005 ? 'PAID IN FULL' : usd_(bal)) +
    '\n' + sentMsg + '.');
}

/* Menu: warn about an upcoming late fee (typically run from the 1st-of-month report) */
function sendLateFeeWarning() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const d = ctx.d;
  if (!d.email) { ctx.ui.alert('No customer email on this quote.'); return; }
  const paid = paymentsTotal_(d);
  const bal = Number(d.total || 0) - paid;
  if (bal <= 0.005) { ctx.ui.alert('No unpaid balance on ' + ctx.quoteNo + '.'); return; }
  const conf = ctx.ui.alert('Send the late-fee warning to ' + d.email + '?', 'Open balance: ' + usd_(bal), ctx.ui.ButtonSet.YES_NO);
  if (conf !== ctx.ui.Button.YES) return;
  /* Same email the console sends (menuSendKind_ -> buildEmailFor_). This menu
     item used to hand-build its own "the next one will be applied on the
     15th" body, which the console's wording had long since moved past. */
  if (!menuSendKind_(ctx, 'latewarn', '')) return;
  ctx.ui.alert('Sent to ' + d.email + '.');
}

/* Menu: add the late fee to an unpaid balance; suggests the standard % */
function addLateFee() {
  const ctx = getSelectedQuoteRow_();
  if (!ctx) return;
  const ui = ctx.ui, d = ctx.d;
  const paid = paymentsTotal_(d);
  const bal = Math.max(0, Number(d.total || 0) - paid);
  if (bal <= 0) { ui.alert('Quote ' + ctx.quoteNo + ' is paid in full — no balance to apply a late fee to.'); return; }
  const suggested = Math.round(bal * ADJ_LATE_PCT) / 100;
  const amtResp = ui.prompt('Add late fee — quote ' + ctx.quoteNo,
    'Late fee amount.\nSuggested: ' + usd_(suggested) + ' (' + ADJ_LATE_PCT + '% of the ' + usd_(bal) + ' unpaid balance).',
    ui.ButtonSet.OK_CANCEL);
  if (amtResp.getSelectedButton() !== ui.Button.OK) return;
  const amt = Number(String(amtResp.getResponseText()).replace(/[$,\s]/g, ''));
  if (!isFinite(amt) || amt <= 0) { ui.alert('Enter a positive amount, e.g. ' + suggested); return; }
  const payBy = (d.season && d.season.payByShort) || 'the due date';
  const defLabel = 'Late payment fee — balance unpaid after ' + payBy;
  const lblResp = ui.prompt('Fee wording — quote ' + ctx.quoteNo,
    'How should this fee read on the invoice?\nLeave blank for: "' + defLabel + '"\nExamples: "December service charge (2%)", "January service charge (2%)"',
    ui.ButtonSet.OK_CANCEL);
  if (lblResp.getSelectedButton() !== ui.Button.OK) return;

  d.lines = d.lines || [];
  const feeLabel = String(lblResp.getResponseText()).trim() || defLabel;
  d.lines.push({ sec: 'Adjustments', label: feeLabel, calc: '', amt: amt, desc: '' });
  ensureManual_(d).adjustments.push({ label: feeLabel, amt: amt });
  recomputeTotals_(d);
  d.status = 'Late fee added — balance ' + usd_(Math.max(0, Number(d.total) - paid));
  d.ts = new Date().toISOString();
  notePriceChange_(d, ctx.sh.getRange(ctx.rowNum, COL.TOTAL).getValue(), d.status + ' (sheet menu)');

  const pdfUrl = savePdf_(d);
  let sh = ctx.sh, rowNum = ctx.rowNum;
  sh.getRange(rowNum, COL.STATUS).setValue(d.status);
  sh.getRange(rowNum, COL.TOTAL).setValue(Number(d.total));
  sh.getRange(rowNum, COL.ITEMS).setValue(d.items).setWrap(true);
  sh.getRange(rowNum, COL.PDF).setValue(pdfUrl);
  sh.getRange(rowNum, COL.PAYLOAD).setValue(JSON.stringify(d));
  writeMoneyCols_(sh, rowNum, d);

  let sentMsg = 'No email sent';
  if (d.email) {
    const conf = ui.alert('Email updated quote with the late fee to ' + d.email + '?', '', ui.ButtonSet.YES_NO);
    if (conf === ui.Button.YES) {
      sendCustomerEmail_(d, 'Late payment fee applied — balance was unpaid after ' + payBy, true);
      { const at = recordEmail_(sh, rowNum, d, 'late fee applied', 'Sheet menu'); if (at && at.sh) { sh = at.sh; rowNum = at.rowNum; } }
      sentMsg = 'Updated quote emailed to ' + d.email;
    }
  }
  sendNotification_(d, sh.getName(), true, pdfUrl);
  ui.alert('Late fee added: ' + usd_(amt) + '\nNew total: ' + usd_(d.total) +
    ' · Balance: ' + usd_(Math.max(0, Number(d.total) - paid)) + '\n' + sentMsg + '.');
}

/* ================= CUSTOMER-FACING EMAIL ================= */
/* Bin every PDF for a quote number, wherever it was filed. */
function trashQuotePdfs_(quoteNo) {
  const qn = String(quoteNo || '');
  if (!qn) return;
  allSeasonFolderNames_().forEach(function (name) {
    try {
      const it = DriveApp.getFoldersByName(name);
      if (!it.hasNext()) return;                       // never create one just to empty it
      const old = it.next().searchFiles('title contains "' + qn + '"');
      while (old.hasNext()) old.next().setTrashed(true);
    } catch (e) { /* one unreachable folder must not stop the others */ }
  });
}

/* `d` is optional and only steers WHICH folder is tried first. Without it the
   search still finds the PDF, just after looking somewhere else — worth it,
   because the alternative is an email going out with no quote attached. */
function getPdfBlob_(quoteNo, d) {
  const qn = String(quoteNo || '');
  /* Built earlier in this same execution? Use it — see _freshPdf_. */
  if (qn && _freshPdf_ && _freshPdf_.qn === qn) return _freshPdf_.blob;
  if (!qn) return null;
  const names = [];
  if (d) names.push(seasonFolderName_(quoteRateSeason_(d)));
  allSeasonFolderNames_().forEach(function (n) { if (names.indexOf(n) < 0) names.push(n); });
  for (let i = 0; i < names.length; i++) {
    try {
      const it = DriveApp.getFoldersByName(names[i]);
      if (!it.hasNext()) continue;
      const f = it.next().searchFiles('title contains "' + qn + '"');
      if (f.hasNext()) return f.next().getBlob();
    } catch (e) { /* try the next folder */ }
  }
  return null;
}

let _logoBlob = null;
function getLogoBlob_() {
  if (!LOGO_URL) return null;
  if (_logoBlob) return _logoBlob;
  try { _logoBlob = UrlFetchApp.fetch(LOGO_URL).getBlob().setName('questlogo'); return _logoBlob; }
  catch (e) { return null; }
}

/* Run from the editor (function dropdown -> testLogo -> Run). Reports the
 * raw result of the logo fetch with no error handling in the way. */
function testLogo() {
  console.log('Fetching: ' + LOGO_URL);
  const resp = UrlFetchApp.fetch(LOGO_URL, { muteHttpExceptions: true, followRedirects: true });
  const code = resp.getResponseCode();
  console.log('HTTP status: ' + code);
  console.log('Content-Type: ' + resp.getHeaders()['Content-Type']);
  console.log('Bytes: ' + resp.getContent().length);
  if (code !== 200) {
    console.log('Body (first 300 chars): ' + resp.getContentText().substring(0, 300));
    throw new Error('Fetch returned HTTP ' + code + ' - see body above.');
  }
  console.log('Logo fetch OK.');
}

/* ---------- Email the staff guides to Chris ----------
   Run from the editor dropdown. The four PDFs live in the repo and are built
   from docs/build-guides.py, so this fetches whatever is currently on main
   rather than carrying a stale copy in the script. Goes to REPORT_EMAIL only,
   which is Chris — never a customer address, and there is no path from the
   console or a customer action that reaches it. */
const GUIDES_BASE_ = 'https://raw.githubusercontent.com/QuestWS/winter-quotes_26-27/main/docs/pdf/';
const GUIDE_FILES_ = [
  '1 - Complete System Overview.pdf',
  '2 - Using the Staff Console.pdf',
  '3 - Making a New Quote.pdf',
  '4 - Security, Redundancy and the Spreadsheet.pdf'
];

function emailGuides() {
  const atts = [], missing = [];
  GUIDE_FILES_.forEach(function (name) {
    const url = GUIDES_BASE_ + encodeURIComponent(name);
    const resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    if (resp.getResponseCode() !== 200) {
      console.log('MISSING ' + name + ' - HTTP ' + resp.getResponseCode());
      missing.push(name);
      return;
    }
    const blob = resp.getBlob().setName(name).setContentType('application/pdf');
    console.log('fetched ' + name + ' (' + blob.getBytes().length + ' bytes)');
    atts.push(blob);
  });
  /* Sending three of four without saying so would look like the set. */
  if (!atts.length) throw new Error('None of the guides could be fetched - nothing sent.');

  const when = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'MMMM d, yyyy');
  const list = GUIDE_FILES_.map(function (n) {
    return '<li>' + n.replace(/\.pdf$/, '') + (missing.indexOf(n) > -1 ? ' <b>(could not be fetched)</b>' : '') + '</li>';
  }).join('');
  GmailApp.sendEmail(REPORT_EMAIL, 'Quest winter services - staff guides, ' + when,
    'The current staff guides are attached.', {
      name: 'Quest Watersports',
      replyTo: REPLY_TO,
      htmlBody: '<div style="font-family:Arial,sans-serif;font-size:14px;color:#1D2B38">' +
        '<p>The current staff guides are attached, built from the repository as it stands today.</p>' +
        '<ul>' + list + '</ul>' +
        '<p style="color:#5C7185;font-size:13px">Internal - these describe staff tools and ' +
        'permissions, so they are not for customers.</p></div>',
      attachments: atts
    });
  console.log('Sent ' + atts.length + ' guide(s) to ' + REPORT_EMAIL +
    (missing.length ? ' - could not fetch: ' + missing.join(', ') : ''));
}

function logoDataUri_() {
  const b = getLogoBlob_();
  if (!b) return '';
  try { return 'data:image/png;base64,' + Utilities.base64Encode(b.getBytes()); }
  catch (e) { return ''; }
}

function moneyRow_(label, amt, bold) {
  return '<tr><td style="padding:4px 0;color:#5C7185;font-size:14px">' + label +
    '</td><td align="right" style="padding:4px 0;font-size:' + (bold ? '18px;font-weight:bold;color:#14293E' : '14px;color:#1D2B38') + '">' + amt + '</td></tr>';
}

/* The step after signing, for the emails that carry a sign button. Adobe only
   counts a signature once the signer clicks the link in its "Please confirm
   your signature" email, and its last screen reads like "done". Wording is
   SIGNING.confirm in the engine -- the page says the same thing. */
function signConfirmHtml_() {
  const c = SIGNING.confirm;
  return '<div style="background:#FDF3E0;border:1px solid #C08A22;border-left:5px solid #C08A22;border-radius:8px;' +
    'padding:12px 16px;margin:8px 0 14px;font-size:14px;line-height:1.5;color:#5A431A">' +
    '<b>' + esc_(c.headline) + '.</b> ' + esc_(c.body) + ' Look for <b>' + esc_(c.action) + '</b>.</div>';
}

function buttonHtml_(url, label, bg) {
  return '<a href="' + url + '" style="display:inline-block;background:' + bg +
    ';color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;' +
    'padding:12px 22px;border-radius:8px;margin:4px 6px 4px 0">' + label + '</a>';
}

function customerEmailHtml_(o) {
  // o: {firstName, quoteNo, unit, total, deposit, dueToday, noStorage, payBy, signUrl, quoteUrl, hasPdf, reminder}
  // width/height ATTRIBUTES are required: Outlook's renderer ignores CSS
  // max-height and displays the full-size image without them
  const logo = LOGO_URL
    ? '<img src="cid:questlogo" alt="Quest Watersports" width="104" height="56" style="width:104px;height:56px;display:block;border:0">'
    : '<div style="font-family:Arial Black,Arial;font-size:24px;color:#14293E;letter-spacing:1px">QUEST WATERSPORTS</div>';
  const intro = o.receipt
    ? 'We\'ve received your payment of <b>' + usd_(o.receipt.amt) + '</b>' + (o.receipt.method ? ' by ' + esc_(o.receipt.method) : '') + ' — thank you!' + (o.paidInFull ? ' Your winter services are <b>paid in full</b>. Your updated quote is attached for your records.' : ' Your updated balance is below, and your quote reflecting this payment is attached.')
    /* A plain send (the console's "Send invoice"): the current quote or
       invoice, with no claim that anything changed. Chris, Nov 2026 -- the
       "updated" wording told customers something had moved when nothing had. */
    : o.plainSend
    ? 'Here\'s your winter services ' + (o.paid > 0 ? 'invoice' : 'quote') + ' from Quest Watersports. The full itemized copy is attached as a PDF' +
      (o.paidInFull || o.creditDue ? ', with your account summary below.' : ', with what\'s due below. You can take care of it online using the buttons below — no extra trip needed.')
    : o.isUpdate
    ? 'We\'ve updated your winter services quote' + (o.updateNote ? ': <b>' + esc_(o.updateNote) + '</b>' : '') + '. Your revised quote is attached with the new totals below — the links to sign and pay are the same.'
    : o.reminder
    ? 'Just a friendly reminder — your winter services quote is still waiting for you. Everything below is ready whenever you are.'
    : 'Thanks for getting your winter services quote from Quest Watersports! Your full itemized quote is attached as a PDF. When you\'re ready, you can sign your agreement and pay online — no extra trip needed.';
  let money = '';
  const pastPayBy = payByPassed_(o.payByLong);
  if (o.noStorage) {
    money = moneyRow_('Total — due when the work is completed (Cash, Check, Debit, Zelle or ACH)', usd_(o.total), true);
  } else if (o.dueToday) {
    money = moneyRow_('Total due today — Cash, Check, Debit, Zelle or ACH', usd_(o.total), true);
  } else if (pastPayBy) {
    /* Past the pay-by date nothing is "a deposit" any more -- the whole
       balance was due then (Chris, Nov 2026: "don't let it ask for a deposit
       if sending after 11/15"). Total, then the dated balance row. */
    money = moneyRow_('Quote total (Cash, Check, Debit, Zelle or ACH)', usd_(o.total), true) +
            (o.paid > 0 ? '' : moneyRow_(esc_(balanceDueLabel({ payBy: o.payByLong || '', payByShort: o.payBy || '', lateSignup: !!o.lateSignup })), usd_(o.total), true));
  } else {
    money = moneyRow_('Quote total (Cash, Check, Debit, Zelle or ACH' + (o.payBy ? ' by ' + o.payBy : '') + ')', usd_(o.total), true) +
            (o.paid > 0 ? '' : moneyRow_(lockinCopy().depositEmail, usd_(o.deposit), false));
  }
  if (o.paid > 0) {
    money += moneyRow_('Payments received', '−' + usd_(o.paid), false);
    money += o.creditDue
      ? '<tr><td style="padding:6px 0;font-size:15px;font-weight:bold;color:#1E6B3A">CREDIT DUE TO YOU — we\'ll settle up</td><td align="right" style="padding:6px 0;font-size:18px;font-weight:bold;color:#1E6B3A">' + usd_(o.creditDue) + '</td></tr>'
      : o.paidInFull
      ? '<tr><td style="padding:6px 0;font-size:15px;font-weight:bold;color:#1E6B3A">PAID IN FULL — thank you!</td><td align="right" style="padding:6px 0;font-size:18px;font-weight:bold;color:#1E6B3A">$0.00</td></tr>'
      : moneyRow_(esc_(balanceDueLabel({ noStorage: o.noStorage, dueToday: o.dueToday,
          payBy: o.payByLong || '', payByShort: o.payBy || '', lateSignup: !!o.lateSignup })), usd_(o.balance), true);
  }
  let buttons = '';
  /* A signed contract already on file (o.signed, from d.contractUrl -- the same
     test the firm quote uses) means there is nothing left to sign: no sign
     button, and no "confirm your email" box telling them signing isn't done. */
  const signUrl = o.signed ? '' : o.signUrl;
  if (signUrl) buttons += buttonHtml_(signUrl, 'Review &amp; sign your agreement', '#14293E') + signConfirmHtml_();
  if (!o.paidInFull && !o.creditDue) buttons += buttonHtml_(PAYMENT_URL, (o.noStorage || o.dueToday || o.paid > 0 || pastPayBy) ? 'Pay online' : 'Pay your deposit online', '#C08A22');
  /* Synchrony, next to paying — callers pass financeOfferUrl_(d), which is ''
     whenever there is nothing to finance. */
  if (!o.paidInFull && !o.creditDue && o.financeUrl) buttons += financeButtonHtml_(o.financeUrl);
  /* Their own quote, already filled in — no quote number to find, no last name
     to type. Secondary to signing and paying on purpose: those are what this
     email is for, this is the way back in if something needs changing. Built
     by quoteLink_, the same link staff copy from the console. Word it with the
     same term the rest of the email uses, so an invoice is not called a quote
     in its own button. */
  if (o.quoteUrl) {
    buttons += buttonHtml_(o.quoteUrl,
      'View my ' + (Number(o.paid || 0) > 0 ? 'invoice' : 'quote') + ' online', '#4A81A6');
  }
  /* Season-done survey. Only for customers who have actually committed --
     a deposit or payment in full. Asking someone to book their haul-out
     before they have put money down is asking them to schedule work they
     have not agreed to buy, and it puts a date in our haul-out plan that nothing
     backs up. A refund that takes them back to zero drops the question again.
     Never on a receipt. */
  let survey = '';
  if (!o.receipt && o.quoteNo && o.surveyBase && Number(o.paid || 0) > 0) {
    const su = function (choice) { return o.surveyBase + '&done=' + choice; };
    survey =
      '<div style="background:#FDFCF7;border:1px solid #C7D5E0;border-radius:8px;padding:16px 18px;margin:4px 0 8px">' +
      '<div style="font-size:15px;font-weight:bold;color:#14293E;margin-bottom:4px">One quick question: when will you be done for the season?</div>' +
      '<div style="font-size:13px;color:#5C7185;margin-bottom:12px">' + surveyBlurb_(o) + '</div>' +
      '<div>' + buttonHtml_(su('now'), 'I\'m done now', '#14293E') +
      buttonHtml_(o.surveyBase + '&done=date', 'I\'ll be done on a set date', '#4A81A6') +
      buttonHtml_(su('call'), 'I\'ll call when I\'m done', '#C08A22') + '</div></div>';
  }
  buttons += survey ? '' : '';
  const steps = o.paidInFull
    ? '<b>You\'re all set.</b> Keep this email for your records — see you in the spring!'
    : o.signed
    ? '<b>1.</b> Review the attached quote &nbsp;·&nbsp; <b>2.</b> Pay online with quote # ' + o.quoteNo + ' in the memo &nbsp;·&nbsp; Your signed agreement is on file'
    : signUrl
    ? '<b>1.</b> Review the attached quote &nbsp;·&nbsp; <b>2.</b> Sign the agreement &nbsp;·&nbsp; <b>3.</b> Pay online with quote # ' + o.quoteNo + ' in the memo'
    : '<b>1.</b> Review the attached quote &nbsp;·&nbsp; <b>2.</b> Pay online with quote # ' + o.quoteNo + ' in the memo &nbsp;·&nbsp; We\'ll have your agreement ready to sign';
  return '' +
  '<div style="background:#EBF1F6;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">' +
    '<div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #C7D5E0">' +
      '<div style="padding:22px 28px;border-bottom:4px solid #C08A22">' + logo + '</div>' +
      '<div style="padding:26px 28px">' +
        '<p style="font-size:16px;color:#1D2B38;margin:0 0 6px">Hi ' + esc_(o.firstName || 'there') + ',</p>' +
        '<p style="font-size:15px;color:#1D2B38;line-height:1.5;margin:0 0 18px">' + intro + '</p>' +
        /* The estimate disclaimer, above the money box it applies to. Rides
           every customer email kind — quote, update, reminder and receipt —
           because while rates are provisional the total in any of them can
           still move. Gone from all of them when PRICING.provisional flips. */
        (function () {
          const n = pricingNotice();
          return n ? '<div style="background:#F4E8CF;border:1px solid #C08A22;border-left:5px solid #C08A22;' +
            'border-radius:8px;padding:14px 16px;margin:0 0 18px">' +
            '<div style="font-size:14px;font-weight:bold;color:#14293E;margin-bottom:4px">' + esc_(n.heading) + '</div>' +
            '<div style="font-size:13px;color:#6B5A2A;line-height:1.5">' + esc_(n.body) + '</div></div>' : '';
        })() +
        '<div style="background:#FDFCF7;border:1px solid #C7D5E0;border-radius:8px;padding:16px 18px;margin-bottom:18px">' +
          '<div style="font-family:Courier New,monospace;font-size:13px;color:#5C7185;margin-bottom:8px">QUOTE# ' + esc_(o.quoteNo) + ' &nbsp;·&nbsp; ' + esc_(o.unit) + '</div>' +
          '<table width="100%" cellpadding="0" cellspacing="0">' + money + '</table>' +
        '</div>' +
        '<div style="margin-bottom:16px">' + buttons + survey + '</div>' +
        '<p style="font-size:13px;color:#5C7185;line-height:1.5;margin:0 0 6px">' + steps + '</p>' +
        '<p style="font-size:13px;color:#5C7185;line-height:1.5;margin:0">Questions or changes? Call us at (815) 433-2200 — have your quote number handy and we can adjust anything.</p>' +
      '</div>' +
      '<div style="background:#14293E;color:#B9CDDD;padding:14px 28px;font-size:12px">Quest Watersports · 1800 N 2871st Rd, Ottawa, IL 61350 · (815) 433-2200</div>' +
    '</div>' +
  '</div>';
}

/* No survey once the unit is here. "When will you be done for the season?"
   is a haul-out question; a boat already pulled, dropped off, stored or
   picked up has had its haul-out, and asking anyway (on an updated invoice
   for a boat sitting in storage) reads as nobody having looked at the file.
   Nor once they have answered it (online or by phone, via the console's
   Season timing block): asking again implies the answer was lost. A change
   of plan is a phone call, and staff can still edit the answer.
   Every caller -- quote, update, invoice and the fall email -- already drops
   the survey on an empty base, so this is the one place it is decided. */
function seasonDoneAnswered_(d) {
  const c = String((d && d.seasonDone && d.seasonDone.choice) || '');
  return c === 'now' || c === 'date' || c === 'call';
}
function surveyBase_(d) {
  if (placementStateOf_(d) || seasonDoneAnswered_(d)) return '';
  return WEB_APP_URL + '?action=seasondone&quote=' + encodeURIComponent(d.quoteNo || '') +
    '&ln=' + encodeURIComponent(d.lastName || '');
}

/* ---------------------------------------------------------------------------
   THE "PICK UP YOUR QUOTE" LINK — built in exactly one place
   ---------------------------------------------------------------------------
   Quote number + last name is precisely what the quote page's loader already
   asks a customer to type (`autoLoadFromUrl_` fills both fields and presses
   the button for them), so a link carrying them opens that customer's own
   restored quote and nothing else. It reveals no more than the form does.

   Every producer goes through here — the console's copyable link, the lead
   follow-up email, and the quote/invoice email — so the link staff copy in the
   harbor and the link the customer got by email can never drift apart. Returns
   '' when either half is missing rather than a half-built URL that lands on an
   empty quote page; callers hide the button on ''. */
function quoteLink_(quoteNo, lastName) {
  const qn = String(quoteNo || '').trim(), ln = String(lastName || '').trim();
  if (!qn || !ln) return '';
  return QUOTE_PAGE_URL + '?quote=' + encodeURIComponent(qn) + '&ln=' + encodeURIComponent(ln);
}
function quoteLinkFor_(d) { return quoteLink_(d && d.quoteNo, d && d.lastName); }

/* ---------------------------------------------------------------------------
   THE "REVIEW & SIGN" LINK — built here, at send time, never read back
   ---------------------------------------------------------------------------
   Acrobat Sign pre-fills a web form field from the URL fragment, so the link
   we hand a customer carries their quote number and, when the unit is in one,
   their slip. `signUrlFor` in the shared engine builds the string; this
   wrapper supplies the two values from the quote.

   Why it is rebuilt rather than read out of the SIGN column: that column
   stores whatever the browser produced the day the quote was saved. The slip
   is not the customer's to know — staff fill it in from the console weeks
   later — and every quote saved before the web form URL existed stored an
   empty string. Rebuilding means a corrected slip reaches Adobe and last
   month's quotes get a working sign button the moment Chris pastes the URL
   into SIGNING.webFormUrl, with nothing to backfill.

   Reads the slip through effectiveState_ for the same reason the haul-out
   email does: a staff correction lives in the manual-ops journal, not in
   d.state, and the journal is the one that is right. Returns '' when there is
   no web form configured — callers hide the button on ''. */
function signUrlFor_(d) {
  if (!d) return '';
  const st = effectiveState_(d) || d.state || d || {};
  const slipNo = String((st.slipNo !== undefined ? st.slipNo : d.slipNo) || '').trim();
  return signUrlFor({ quoteNo: d.quoteNo, slipNo: slipNo });
}

/* ---------------------------------------------------------------------------
   THE SCAN-TO-SIGN LOOKUP ITSELF.  Reached only from doGet's `signlookup`
   branch, which documents what this is allowed to hand back and why.
--------------------------------------------------------------------------- */

/* A soft, global throttle on the public lookup. Apps Script web apps cannot
   see a client IP — free Gmail, no visitor identity (CLAUDE.md §7) — so there
   is nobody to rate-limit individually and this counts everyone together: a
   ceiling on how fast the whole endpoint can be walked, not a per-person quota.
   The number is set well above a service counter's real traffic, so the only
   thing that should ever trip it is a script enumerating quote numbers.

   Deliberately lock-free. Two calls in the same second can both read the same
   count and undercount by one; a LockService round trip on every lookup would
   cost more latency than the miscount costs us, and this is a speed bump, not
   a security control. If the cache is unavailable the lookup is ALLOWED: a
   throttle that fails closed would stop customers signing, which is the one
   outcome this whole page exists to prevent. */
const SIGN_LOOKUP_PER_MIN_ = 40;
function signLookupAllowed_() {
  try {
    const cache = CacheService.getScriptCache();
    const key = 'signlookup:' + Math.floor(Date.now() / 60000);
    const n = Number(cache.get(key) || 0) + 1;
    cache.put(key, String(n), 120);   // outlives its own minute, then expires
    return n <= SIGN_LOOKUP_PER_MIN_;
  } catch (e) {
    return true;
  }
}

/* The last name, reduced to what confirms identity and no further: an initial.
   The person holding their own printed quote sees their own initial and knows
   they typed the right number; somebody guessing numbers learns a letter.
   Returns '' for a blank name rather than a lone bullet, so the page can leave
   the name out of the confirmation entirely instead of showing a placeholder
   that looks like a bug. */
function maskLastName_(name) {
  const n = String(name || '').trim();
  return n ? n.charAt(0).toUpperCase() + '\u2022\u2022\u2022' : '';
}

/* Find a quote by number alone and answer with the narrow shape.
   Reads the payload cell for ONE row that has already been located — not for
   every row — so this stays a single-row read rather than the kind of walk
   that timed the storage view out (CLAUDE.md §7). The slip comes through
   effectiveState_ for the same reason signUrlFor_ does: most quotes have no
   slip at save time and the one staff typed into the console weeks later is
   the one that must reach Adobe. */
function signLookup_(quoteNo) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheets = ss.getSheets();
  /* A customer is standing at the counter waiting on this, so it rides
     quoteTabGrids_ — the first eleven columns of every quote tab in two
     Sheets-API trips, then one read for the matched row's payload — with the
     per-tab reads kept as the fallback. Same answer either way
     (tools/check-fast-reads.js compares them). */
  const grids = quoteTabGrids_(ss, sheets, [[1, COL.DIMS]]);
  for (let i = 0; i < sheets.length; i++) {
    const sh = sheets[i];
    if (isOffstageTab_(sh.getName())) continue;  // a lead is not a signer, and nor is an unsent import
    let rowNum = -1;
    let row = null;         // columns 1..DIMS at least; the fallback reads the whole row
    let payloadJson = '';
    if (grids) {
      if (!grids[i]) continue;
      const g = grids[i][0];
      for (let r = 1; r < g.length && rowNum <= 0; r++) {
        if (String(g[r][COL.QN - 1]) === String(quoteNo)) { rowNum = r + 1; row = g[r]; }
      }
      if (rowNum <= 0) continue;
      payloadJson = String(sh.getRange(rowNum, COL.PAYLOAD).getValue() || '');
    } else {
      if (sh.getRange(1, 3).getValue() !== 'Quote #') continue;
      rowNum = findQuoteRow_(sh, quoteNo);
      if (rowNum <= 0) continue;
      const full = sh.getRange(rowNum, 1, 1, HEADERS.length).getValues()[0];
      row = full;
      payloadJson = String(full[COL.PAYLOAD - 1] || '');
    }
    let slip = '';
    try {
      const d = JSON.parse(payloadJson || '{}');
      const st = effectiveState_(d) || d.state || {};
      slip = String(st.slipNo || '').trim();
    } catch (e) {}
    return {
      ok: 1,
      quoteNo: quoteNo,
      who: maskLastName_(row[COL.LAST - 1]),
      unit: String(row[COL.YMM - 1] || '').trim() || String(row[COL.UNIT - 1] || '').trim(),
      slip: slip
    };
  }
  return { ok: 0 };
}

function sendCustomerEmail_(d, updateNote, isUpdate, receipt, sx, plainSend) {
  try {
    const built = customerEmailFor_(d, updateNote, isUpdate, receipt, plainSend);
    const pdf = getPdfBlob_(d.quoteNo, d);
    /* sx: the console preview's CC box and staff note (staffExtras_). */
    const opts = { htmlBody: withStaffNote_(built.html, sx && sx.note), name: 'Quest Watersports', replyTo: REPLY_TO };
    if (sx && sx.cc) opts.cc = sx.cc;
    if (pdf) opts.attachments = [pdf];
    const logo = getLogoBlob_();
    if (logo) opts.inlineImages = { questlogo: logo };
    if (FROM_ALIAS) opts.from = FROM_ALIAS;
    GmailApp.sendEmail(d.email, built.subject, 'Your winter quote is attached. Quote# ' + (d.quoteNo || ''), opts);
  } catch (err) { console.error('Customer email failed: ' + err); }
}

/* The quote/invoice email's HTML and subject -- one builder, so the console
   preview and the send cannot drift apart. */
function customerEmailFor_(d, updateNote, isUpdate, receipt, plainSend) {
    const dueToday = Number(d.total || 0) > 0 && Number(d.deposit || 0) >= Number(d.total || 0);
    const noStorage = noStorageOf_(d);
    const paid = paymentsTotal_(d);
    const balance = Number(d.total || 0) - paid;
    const html = customerEmailHtml_({
      firstName: d.firstName, quoteNo: d.quoteNo, unit: d.unit,
      total: d.total, deposit: d.deposit, dueToday: dueToday, noStorage: noStorage,
      paid: paid, balance: balance, paidInFull: paid > 0 && Math.abs(balance) <= 0.005,
      creditDue: balance < -0.005 ? -balance : 0,
      payBy: (d.season && d.season.payByShort) || '', payByLong: (d.season && d.season.payBy) || '', signUrl: signUrlFor_(d) || d.adobeUrl || '',
      signed: !!d.contractUrl, quoteUrl: quoteLinkFor_(d), financeUrl: financeOfferUrl_(d),
      reminder: false, updateNote: updateNote || '', isUpdate: !plainSend && !!(isUpdate || updateNote),
      plainSend: !!plainSend && !receipt, lateSignup: lateSignupOf_(d),
      receipt: receipt || null, surveyBase: receipt ? '' : surveyBase_(d)
    });
    const term = docTerm_(d).toLowerCase();
    const subject = (receipt
      ? (paid > 0 && balance <= 0 ? 'Receipt — paid in full: Quest Watersports winter ' + term + ' ' : 'Receipt — payment received: Quest Watersports winter ' + term + ' ')
      : (!plainSend && (isUpdate || updateNote)) ? 'Updated: your Quest Watersports winter ' + term + ' — ' : 'Your Quest Watersports winter ' + term + ' — ') + (d.quoteNo || '');
    return { html: html, subject: subject };
}

/* ================= AUTO REMINDER =================
 * Run setupReminderTrigger() ONCE from the editor (select it in the function
 * dropdown, click Run) to create a daily 9am check. */
/* ONE-TIME: reorder existing tabs from the old layout (Timestamp first) to the
 * new layout (Last, First, Quote #, Balance first). Safe to run twice. */
function migrateColumnOrder() {
  const OLDIDX = { TS:0,STATUS:1,QN:2,UNIT:3,LAST:4,FIRST:5,PHONE:6,EMAIL:7,YMM:8,DIMS:9,
    TOTAL:10,DEP:11,PAY:12,ITEMS:13,RQ:14,NOTES:15,PDF:16,SIGN:17,REM:18,PAYLOAD:19,PAID:20,BAL:21 };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let migrated = 0;
  ss.getSheets().forEach(function (sh) {
    if (sh.getRange(1, 1).getValue() !== 'Timestamp') return; // not old layout
    const last = sh.getLastRow();
    const data = last > 1 ? sh.getRange(2, 1, last - 1, 22).getValues() : [];
    const out = data.map(function (r) {
      return [ r[OLDIDX.LAST], r[OLDIDX.FIRST], r[OLDIDX.QN], r[OLDIDX.BAL] || 0,
        r[OLDIDX.TS], r[OLDIDX.STATUS], r[OLDIDX.UNIT], r[OLDIDX.PHONE], r[OLDIDX.EMAIL],
        r[OLDIDX.YMM], r[OLDIDX.DIMS], r[OLDIDX.TOTAL], r[OLDIDX.DEP], r[OLDIDX.PAY],
        r[OLDIDX.ITEMS], r[OLDIDX.RQ], r[OLDIDX.NOTES], r[OLDIDX.PDF], r[OLDIDX.SIGN],
        r[OLDIDX.REM], r[OLDIDX.PAYLOAD], r[OLDIDX.PAID] || 0, '' ];
    });
    sh.clearContents();
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    if (out.length) {
      sh.getRange(2, 1, out.length, HEADERS.length).setValues(out);
      sh.getRange(2, COL.BAL, out.length, 1).setNumberFormat('$#,##0.00');
      sh.getRange(2, COL.TOTAL, out.length, 2).setNumberFormat('$#,##0.00');
      sh.getRange(2, COL.PAID, out.length, 1).setNumberFormat('$#,##0.00');
      sh.getRange(2, COL.ITEMS, out.length, 1).setWrap(true);
    }
    sh.setFrozenRows(1);
    migrated++;
  });
  console.log('Migrated ' + migrated + ' tab(s) to the new column order.');
}

function setupBackupTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(18).create();
}

function dailyBackup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const url = 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx';
  const blob = UrlFetchApp.fetch(url, {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }
  }).getBlob().setName(ss.getName() + ' — backup ' + new Date().toLocaleDateString().replace(/\//g, '-') + '.xlsx');
  const opts = { attachments: [blob], name: 'Quest Winter Quotes' };
  if (FROM_ALIAS) opts.from = FROM_ALIAS;
  GmailApp.sendEmail(BACKUP_EMAIL, 'Daily backup — ' + ss.getName() + ' — ' + new Date().toLocaleDateString(),
    'Attached: full spreadsheet backup including all tabs, statuses, payments, and stored quote data. Keep a few of these around — any one of them can rebuild the season.', opts);
}

function balanceReportCheck() {
  const now = new Date();
  const day = now.getDate(), month = now.getMonth() + 1;
  if (REPORT_MONTHS.indexOf(month) === -1) return;
  if (day !== 1 && day !== 15) return;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rows = [];
  ss.getSheets().forEach(function (sh) {
    if (sh.getRange(1, 3).getValue() !== 'Quote #') return;
    if (isOffstageTab_(sh.getName())) return;   // a draft owes nothing — see IMPORT_TAB
    const last = sh.getLastRow();
    if (last < 2) return;
    sh.getRange(2, 1, last - 1, HEADERS.length).getValues().forEach(function (r) {
      const bal = Number(r[COL.BAL - 1] || 0);
      const paid = Number(r[COL.PAID - 1] || 0);
      const total = Number(r[COL.TOTAL - 1] || 0);
      if (total <= 0 || bal <= 0) return;
      /* Not storing this season: they owe nothing for a season they are
         skipping, and must not turn up on the late-fee list. A row whose
         payload will not parse stays IN — over-reporting is the safe side. */
      try { if (notStoringActive_(JSON.parse(r[COL.PAYLOAD - 1] || '{}'))) return; } catch (e) {}
      rows.push({ last: r[COL.LAST-1], first: r[COL.FIRST-1], qn: r[COL.QN-1], unit: r[COL.UNIT-1],
                  phone: r[COL.PHONE-1], email: r[COL.EMAIL-1], total: total, paid: paid, bal: bal,
                  status: r[COL.STATUS-1] });
    });
  });
  if (!rows.length) return;
  rows.sort(function (a, b) { return b.bal - a.bal; });
  const isFeeDay = day === 15;
  const lines = rows.map(function (x) {
    return x.last + ', ' + x.first + ' · ' + x.qn + ' · ' + x.unit +
      ' · Balance ' + usd_(x.bal) + ' (paid ' + usd_(x.paid) + ' of ' + usd_(x.total) + ')' +
      ' · ' + (fmtPhone(x.phone) || 'no phone') + ' · ' + (x.email || 'no email') + ' · ' + x.status;
  });
  const totalOut = rows.reduce(function (a, x) { return a + x.bal; }, 0);
  const subject = (isFeeDay ? 'LATE FEE DAY — ' : 'Heads up — ') + rows.length +
    ' unpaid balance' + (rows.length > 1 ? 's' : '') + ' · ' + usd_(totalOut) + ' outstanding';
  const body = (isFeeDay
    ? 'It\'s the 15th — these balances are due for their fee. Use "Add late fee…" in the Quest Quotes menu for each (2%/month, min $5, per your terms).'
    : 'It\'s the 1st — these balances will hit fee day on the 15th. A call or a reminder email now may save the awkward conversation later.') +
    '\n\n' + lines.join('\n') + '\n\nTotal outstanding: ' + usd_(totalOut) +
    '\n\nSpreadsheet: ' + ss.getUrl();
  const opts = { name: 'Quest Winter Quotes' };
  if (FROM_ALIAS) opts.from = FROM_ALIAS;
  GmailApp.sendEmail(REPORT_EMAIL, subject, body, opts);
}

/* ONE-TIME SETUP: creates/refreshes all three schedules — daily reminder check
 * (9am), daily backup (6pm), and the 1st/15th balance report (7am check). */
/* All times are in the SCRIPT'S timezone, which is America/Chicago — verified
   against the sheet, whose local Timestamp column runs UTC-5 in August (CDT).
   DST is handled by Apps Script, so these stay correct year round.

   Apps Script time triggers are approximate: "12:15" means Google will fire it
   somewhere inside roughly a quarter-hour window around then, not on the dot.
   That is fine for a lunchtime nudge and cannot be tightened from here. */
function setupAllTriggers() {
  const wanted = {
    dailyReminderCheck: { hour: 9 },
    dailyBackup:        { hour: 18 },
    balanceReportCheck: { hour: 7 },
    /* The net under the transcription webhook: a delivery Google dropped, or a
       queue run that never happened, would otherwise leave a note reading
       "transcribing" for ever. */
    sweepTranscripts:   { hour: 5 },
    // Lunch break: people have a moment to actually deal with it.
    leadFollowUpCheck:  { hour: 12, minute: 15 },
    /* Which Gmail drafts staff sent today. End of the working day, Chris's
       call — see DRAFTS INSTEAD OF SENDS. Sends nothing itself. */
    draftSweepCheck:    { hour: 18, minute: 30 }
  };
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (wanted[t.getHandlerFunction()] !== undefined) ScriptApp.deleteTrigger(t);
  });
  Object.keys(wanted).forEach(function (fn) {
    const w = wanted[fn];
    let b = ScriptApp.newTrigger(fn).timeBased().everyDays(1).atHour(w.hour);
    if (w.minute !== undefined) b = b.nearMinute(w.minute);
    b.create();
  });
}

function setupReminderTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyReminderCheck') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyReminderCheck').timeBased().everyDays(1).atHour(9).create();
}

function dailyReminderCheck() {
  if (!REMINDER_ENABLED) return;
  if (autoEmailsPaused_()) { console.log('Automatic emails are paused — no 10-day reminders sent.'); return; }
  /* The ten days restart when a pause is lifted, so an updated quote is not
     chased by a reminder about itself. See autoPauseCooldown_. */
  const cooling = autoPauseCooldown_(REMINDER_AFTER_DAYS * 24 * 60 * 60 * 1000);
  if (cooling) { console.log('No 10-day reminders: ' + cooling); return; }
  const cutoff = Date.now() - REMINDER_AFTER_DAYS * 24 * 60 * 60 * 1000;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.getSheets().forEach(function (sh) {
    if (sh.getRange(1, 3).getValue() !== 'Quote #') return; // not a quote tab
    if (isOffstageTab_(sh.getName())) return; // leads and imports are never emailed — see STARTED_TAB / IMPORT_TAB
    const last = sh.getLastRow();
    if (last < 2) return;
    const data = sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
    data.forEach(function (r, i) {
      const ts = r[COL.TS-1], status = String(r[COL.STATUS-1] || ''), quoteNo = r[COL.QN-1], unit = r[COL.UNIT-1],
            first = r[COL.FIRST-1], last = r[COL.LAST-1], email = r[COL.EMAIL-1], total = r[COL.TOTAL-1], deposit = r[COL.DEP-1],
            signUrl = r[COL.SIGN-1], reminder = r[COL.REM-1];
      let payByShort = '', noStorage = false, signLink = '', pdRow = null;
      /* The sign link is rebuilt from the payload rather than taken from the
         SIGN column: this email goes to people who saved a quote and never
         came back, which is exactly the set whose stored link predates the
         web form. See signUrlFor_. */
      try { const pd = JSON.parse(r[COL.PAYLOAD-1] || '{}'); pdRow = pd; payByShort = (pd.season && pd.season.payByShort) || ''; noStorage = noStorageOf_(pd); signLink = signUrlFor_(pd) || ''; } catch (e) {}
      /* An imported quote that a human has since emailed restarts its ten
         days from THAT send. Every other marker still means "done, say no
         more" — including the HOLD on an import nobody has contacted yet. */
      const sentAt = importSentAt_(reminder);
      if (reminder && sentAt === null) return;                // already reminded, or held
      if (sentAt !== null && sentAt > cutoff) return;         // contacted too recently
      if (!email) return;                                     // nowhere to send
      if (status.indexOf('Signed & paying') === 0) return;    // already moving forward
      if (status.indexOf('Adjusted after signing') === 0) return; // signed, then tweaked
      if (Number(r[COL.PAID-1] || 0) > 0) return;              // has paid something — no nagging
      if (notStoringActive_(pdRow)) return;                    // not storing this season — see notStoringActive_
      if (!(ts instanceof Date) || ts.getTime() > cutoff) return; // too recent
      try {
        const dueToday = Number(total) > 0 && Number(deposit) >= Number(total);
        /* An optional button must never be the reason a reminder does not go:
           anything wrong working it out just leaves it off. */
        let finUrl = '';
        try { finUrl = pdRow ? financeOfferUrl_(Object.assign({}, pdRow, { quoteNo: quoteNo, lastName: last })) : ''; }
        catch (e) { finUrl = ''; }
        const html = customerEmailHtml_({
          firstName: first, quoteNo: quoteNo, unit: unit,
          total: total, deposit: deposit, dueToday: dueToday, noStorage: noStorage,
          payBy: payByShort, signUrl: signLink || signUrl || '', signed: !!(pdRow && pdRow.contractUrl),
          /* The whole point of this email is "come back and finish" — it is the
             one that most needs the one-tap way back in. Built from the row's
             own last name, the same halves quoteLinkFor_ takes off a payload. */
          quoteUrl: quoteLink_(quoteNo, last), reminder: true,
          payByLong: (pdRow && pdRow.season && pdRow.season.payBy) || '', lateSignup: !!(pdRow && pdRow.manual && pdRow.manual.lateSignup),
          /* No payment yet (the sweep skips anyone who has paid), so the plan
             cannot be settled: the payload is enough to say whether to offer it. */
          financeUrl: finUrl
        });
        /* pdRow steers which season folder is searched first; an unreadable
           payload just means we look in the default order and still find it. */
        const pdf = getPdfBlob_(quoteNo, pdRow);
        const opts = { htmlBody: html, name: 'Quest Watersports', replyTo: REPLY_TO };
        if (pdf) opts.attachments = [pdf];
        const logo = getLogoBlob_();
        if (logo) opts.inlineImages = { questlogo: logo };
        if (FROM_ALIAS) opts.from = FROM_ALIAS;
        GmailApp.sendEmail(email, 'Your Quest Watersports winter quote is waiting — ' + quoteNo,
          'Your winter quote ' + quoteNo + ' is still available. Call (815) 433-2200 with questions.', opts);
        sh.getRange(i + 2, COL.REM).setValue('Reminder sent ' + new Date().toLocaleDateString());
        try { const dl = JSON.parse(sh.getRange(i + 2, COL.PAYLOAD).getValue() || '{}');
          if (dl.quoteNo) { dl.email = email; recordEmail_(sh, i + 2, dl, 'auto-reminder', 'System'); } } catch (e4) {}
        /* The Activity Log is where staff look to answer "did we contact this
           customer, and when?". An email nobody clicked send on still has to
           appear there, or the log quietly under-reports what we sent. */
        auditLog_('System (automatic)', 'Auto-reminder emailed for ' + quoteNo +
          ' (' + REMINDER_AFTER_DAYS + ' days, no signature or payment)');
      } catch (err) { console.error('Reminder failed for ' + quoteNo + ': ' + err); }
    });
  });
}

/* ---------------------------------------------------------------------------
   LEAD FOLLOW-UP — the "finish my quote" nudge.
   The SECOND automatic customer-facing email in this system (see CLAUDE.md
   section 5). It goes only to lead rows: someone who passed the contact gate
   and then walked away without saving, printing, emailing or paying. Once a
   quote does any of those, its row leaves the lead tab, so scanning that tab
   alone is what makes "walked away" true by construction.

   Sends once per lead, marked in the reminder column with a distinct prefix so
   it can be told apart from the real 10-day reminder and dropped when the row
   graduates (see doPost). The link carries quote number + last name so the
   page can restore the quote without the customer typing anything.
--------------------------------------------------------------------------- */
const LEAD_FOLLOWUP_ENABLED = true;
const LEAD_FOLLOWUP_AFTER_HOURS = 24;
const LEAD_FOLLOWUP_MARK = 'Lead follow-up sent ';
function isLeadFollowUpMark_(v) { return String(v || '').indexOf(LEAD_FOLLOWUP_MARK) === 0; }

function leadFollowUpCheck() {
  if (!LEAD_FOLLOWUP_ENABLED) return;
  if (autoEmailsPaused_()) { console.log('Automatic emails are paused — no lead follow-ups sent.'); return; }
  /* Same rule, its own window: every lead that went stale during the pause
     would otherwise be nudged at once on resume morning. */
  const coolingLead = autoPauseCooldown_(LEAD_FOLLOWUP_AFTER_HOURS * 60 * 60 * 1000);
  if (coolingLead) { console.log('No lead follow-ups: ' + coolingLead); return; }
  /* Before anything reads the lead tab: a quote the office already priced is
     not a lead, must not be told to "pick your quote back up", and moving it
     mid-loop would shift every row below it. See leaveLeadTab_. */
  try { releaseStrandedLeads(); } catch (e) { console.error('releaseStrandedLeads failed: ' + e); }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(STARTED_TAB);
  if (!sh) return;
  const last = sh.getLastRow();
  if (last < 2) return;
  const cutoff = Date.now() - LEAD_FOLLOWUP_AFTER_HOURS * 60 * 60 * 1000;
  const rows = sh.getRange(2, 1, last - 1, HEADERS.length).getValues();
  rows.forEach(function (r, i) {
    const rowNum = i + 2;
    const email = String(r[COL.EMAIL - 1] || '').trim();
    const ts = r[COL.TS - 1];
    if (!email) return;
    if (String(r[COL.REM - 1] || '')) return;                    // already nudged
    if (!(ts instanceof Date) || ts.getTime() > cutoff) return;   // not 24h yet
    const quoteNo = String(r[COL.QN - 1] || '');
    const lastName = String(r[COL.LAST - 1] || '');
    if (!quoteNo) return;
    try {
      let d = {};
      try { d = JSON.parse(r[COL.PAYLOAD - 1] || '{}'); } catch (e2) {}
      if (notStoringActive_(d)) return;                           // not storing this season
      if (leadReleaseTab_(STARTED_TAB, d)) return;                // priced by the office — not a lead (leaveLeadTab_)
      d.quoteNo = quoteNo; d.email = email;
      d.firstName = d.firstName || String(r[COL.FIRST - 1] || '');
      d.lastName = d.lastName || lastName;
      const built = buildEmailFor_(d, 'finishquote', '', null);
      const opts = { htmlBody: built.html, name: 'Quest Watersports', replyTo: REPLY_TO };
      const logo = getLogoBlob_();
      if (logo) opts.inlineImages = { questlogo: logo };
      if (FROM_ALIAS) opts.from = FROM_ALIAS;
      GmailApp.sendEmail(email, built.subject,
        'Pick your Quest Watersports winter quote back up: ' + quoteNo + '. Call (815) 433-2200 with questions.', opts);
      sh.getRange(rowNum, COL.REM).setValue(LEAD_FOLLOWUP_MARK + new Date().toLocaleDateString());
      recordEmail_(sh, rowNum, d, 'finish-quote', 'System');
      auditLog_('System (automatic)', 'Lead follow-up emailed for ' + quoteNo +
        ' (started a quote, did not finish)');
    } catch (err) { console.error('Lead follow-up failed for ' + quoteNo + ': ' + err); }
  });
}

function docTerm_(d) { return (d.payments && d.payments.length) ? 'Invoice' : 'Quote'; }
function isLandUnit_(d) {
  const u = String(d.unit || '').toLowerCase();
  return u.indexOf('golf') > -1 || u.indexOf('bike') > -1;
}
function isBike_(d) { return String(d.unit || '').toLowerCase().indexOf('bike') > -1; }

/* Is there a trailer for the crew to go and find?
   Asking that of a unit that cannot have one is not a harmless extra row: the
   Harbor Haul Out renders an unfilled value in its missing-information red, so the
   crew reads a settled fact as a gap somebody forgot to fill in. Chris
   reported exactly that from the harbor.

   LAND UNITS NEVER HAVE ONE. Golf carts are driven here and e-bikes are
   carried, and Chris was explicit about the carts after an earlier pass gave
   them the field on the theory that one might turn up towed. They don't.
   `trailerApplies` on the payload is the same fact, for the row that says
   whether a unit is on a trailer at all.

   For boats and jet skis the flag is the CUSTOMER'S OWN ANSWER — the quote
   page asks exactly those two (`#trailerFs`), and the wording they pick is
   "No trailer, boat is blocked on stands" — so it can be trusted.

   And a location somebody has already written down always wins, short of an
   e-bike. That is the safety valve: if a flag is wrong, or a stray value
   predates this rule, the field stays visible and clearable rather than
   orphaning a value nobody can see. */
function needsTrailerLoc_(d, st, trailerLoc) {
  if (isBike_(d)) return false;
  if (String(trailerLoc || '').trim()) return true;
  if (isLandUnit_(d)) return false;             // golf cart: never has one
  return !!(st && st.hasTrailer);               // boat / jet ski: they answered it
}

/* What the haul-out crew still doesn't know about this unit.
   Only ever asks for what actually applies:
   - Keys: every unit we drive or tow except an e-bike, which has none.
   - Slip: every water unit without one recorded.

   Owning a trailer does NOT mean the boat is on it. Plenty of Heritage Harbor
   customers store the trailer with us and keep the boat in a slip all season,
   so `hasTrailer` says nothing about where the boat actually is — and if we are
   emailing about a haul-out at all, it is in the water. Gating the question on
   the trailer flag hid it from exactly the customers most likely to have a
   slip. The wording covers the other case instead, by letting them tell us
   where it is if it isn't in one. */
function missingHaulInfo_(d) {
  const st = effectiveState_(d) || d.state || d || {};
  const need = [];
  const keyLoc = String((st.keyLoc !== undefined ? st.keyLoc : d.keyLoc) || '').trim();
  const slipNo = String((st.slipNo !== undefined ? st.slipNo : d.slipNo) || '').trim();
  if (!isBike_(d) && !keyLoc) need.push('keys');
  if (!isLandUnit_(d) && !slipNo) need.push('slip');
  return need;
}

/* Sub-heading under the season-done survey.
   Two things it has to get right:
   - WHAT TRIGGERS THE FEE. The surcharge is not a blanket "anything after
     Nov 15" charge. It applies when the customer asks us to retrieve the unit
     after the cutoff, or leaves setting up winter services until after it.
     Someone already in our queue before the date does not get charged because
     our schedule ran long.
   - UNIT WORDING (CLAUDE.md section 5). Golf carts and e-bikes are land units:
     they get picked up, never hauled out.
   The date comes from the quote's own season block, so it moves with the
   season instead of being frozen in a string. */
/* "2 × Inboard, full service" — for the notice email, so a customer can check
   the count at a glance instead of decoding line items. */
/* Has this customer already asked us about detailing?
 * Three places count, because a request can be in any of them:
 *   - a priced line on the quote (we quoted it),
 *   - the outstanding "quotes requested" list (they asked, we have not priced it),
 *   - the staff journal of priced requests (we priced it by hand).
 * Missing any one of these would mean offering a detail quote to somebody who
 * already has one on file. */
function hasDetailing_(d) {
  const looksLikeDetail = function (t) {
    return /detail|wash\s*&\s*wax|wipe-?down/i.test(String(t || ''));
  };
  if ((d.lines || []).some(function (l) { return looksLikeDetail(l.label); })) return true;
  if (looksLikeDetail(d.quotesRequested)) return true;
  const pr = (d.manual && d.manual.priced) || [];
  if (pr.some(function (p) { return looksLikeDetail(p.label) || looksLikeDetail(p.rqLabel); })) return true;
  return false;
}

function engineSummary_(st) {
  const eng = (st && st.engines) || {};
  const names = { inboard: 'Inboard', io: 'Inboard/Outboard', outboard: 'Outboard', jet: 'Jet Drive', pwc: 'Jet ski' };
  const parts = [];
  ['inboard', 'io', 'outboard', 'jet', 'pwc'].forEach(function (k) {
    const g = eng[k] || {};
    const q = Number(g.qty || 0);
    if (q > 0) parts.push(q + ' \u00d7 ' + names[k] + ', ' + (g.level === 'full' ? 'full service' : 'basic'));
  });
  if (Number(st && st.dtTrans) > 0) parts.push(st.dtTrans + ' \u00d7 transmission / V-drive');
  return parts.join(' \u00b7 ') || 'none';
}

function surveyBlurb_(o) {
  const land = isLandUnit_(o);
  const sched = land ? 'schedule your pickup' : 'schedule your haul-out';
  const by = String(o.payBy || '').trim();
  const when = by ? 'after ' + esc_(by) : 'after the cutoff date';
  const noun = land ? 'Pickups' : 'Haul-outs';
  return 'This helps us ' + sched + '. ' + noun + ' scheduled ' + when +
    ' are subject to a late retrieval surcharge.';
}

/* The lien/pickup sentence at the bottom of the quote/invoice — a different
   policy for a unit not stored with Quest (2 weeks from notice) than for one
   coming off a normal storage term (10 days from service completion). Shared
   across every terms paragraph in quoteHtml_ below so they can't drift apart. */
function pickupTermsSentence_(d, sn) {
  const noStorage = noStorageOf_(d);
  return noStorage
    ? 'Units not stored with Quest must be picked up within 2 weeks of being notified the work is complete. After that, a $25/day fee applies until the unit is removed from Quest\'s property, and any open invoice must be paid in full before it is released.'
    : 'Units not removed at end of storage term or within 10 days of service completion are subject to $25/day short-term storage. Storage runs ' + esc_(sn.storageStart || '') + ' – ' + esc_(sn.storageEnd || '') + ' and is subject to Quest\'s Storage Terms.';
}

function quoteHtml_(d) {
  const sn = d.season || {};
  const term = docTerm_(d);
  /* One sentence appended to the terms paragraphs that do NOT already carry
     pricesValidSentence() -- paid in full, and due today -- so every PDF says
     it in the fine print as well as in the box at the top, and none of them
     says it twice. Empty string once pricing is current. */
  const provisionalTerms = (function () { const n = pricingNotice(); return n ? ' ' + n.short : ''; })();
  const dueToday = Number(d.total || 0) > 0 && Number(d.deposit || 0) >= Number(d.total || 0);
  const lines = Array.isArray(d.lines) ? d.lines : [];
  let body = '', lastSec = '';
  lines.forEach(function (li) {
    if (li.sec !== lastSec) {
      body += '<tr><td colspan="2" class="sec">' + esc_(li.sec) + '</td></tr>';
      lastSec = li.sec;
    }
    body += '<tr><td>' + esc_(li.label) +
      (li.calc ? '<br><span class="calc">' + esc_(li.calc) + '</span>' : '') +
      (li.desc ? '<br><span class="calc" style="font-style:italic">' + esc_(li.desc) + '</span>' : '') +
      '</td><td class="amt">' + (li.amt ? usd_(li.amt) : (li.tbd ? 'TBD' : 'incl.')) + '</td></tr>';
  });
  const rq = (d.quotesRequested
    ? '<tr><td colspan="2" class="sec">Quotes requested (pricing to follow)</td></tr>' +
      '<tr><td colspan="2">' + esc_(d.quotesRequested) + '</td></tr>'
    : '') + offersPdfRows_(d);
  const notes = d.notes
    ? '<p class="notes"><b>Customer notes:</b> ' + esc_(d.notes) + '</p>' : '';

  return '<!DOCTYPE html><html><head><meta charset="UTF-8"><style>' +
    'body{font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#1D2B38;margin:28px}' +
    'h1{font-size:20px;margin:0;color:#14293E;text-transform:uppercase;letter-spacing:1px}' +
    '.sub{color:#5C7185;font-size:10px;margin:2px 0 0}' +
    '.meta{margin:14px 0;padding:10px 12px;background:#EBF1F6;border:1px solid #C7D5E0}' +
    '.meta td{padding:2px 14px 2px 0;font-size:11px;vertical-align:top}' +
    'table.items{width:100%;border-collapse:collapse;margin-top:8px}' +
    'table.items td{border-bottom:1px solid #E2E8EE;padding:5px 4px;font-size:11px}' +
    'td.sec{background:#14293E;color:#fff;text-transform:uppercase;font-size:9.5px;letter-spacing:1px;padding:4px 6px}' +
    'td.amt{text-align:right;white-space:nowrap;width:90px;font-weight:bold}' +
    '.calc{color:#8A8672;font-size:9px}' +
    'table.tot{margin-top:12px;width:100%;border-collapse:collapse}' +
    'table.tot td{padding:4px 6px;font-size:11.5px}' +
    'tr.dep td{background:#F4E8CF;border:1px solid #C08A22;font-weight:bold}' +
    'tr.grand td{border-top:2px solid #14293E;font-weight:bold;font-size:13px}' +
    'td.r{text-align:right;white-space:nowrap}' +
    '.pnotice{margin:10px 0 4px;padding:9px 11px;background:#F4E8CF;border:1px solid #C08A22;' +
      'border-left:4px solid #C08A22;color:#6B5A2A;font-size:10px;line-height:1.5}' +
    '.pnotice b{display:block;text-transform:uppercase;letter-spacing:.5px;color:#14293E;font-size:10.5px;margin-bottom:2px}' +
    '.terms{margin-top:16px;font-size:8.5px;color:#5C7185;line-height:1.5}' +
    '.notes{margin-top:10px;font-size:10.5px}' +
    '.status{display:inline-block;margin-top:6px;padding:2px 8px;background:#D8E6EF;color:#14293E;font-size:9.5px;font-weight:bold;text-transform:uppercase;letter-spacing:1px}' +
    '</style></head><body>' +
    (function(){ const u = logoDataUri_();
      return u ? '<img src="' + u + '" style="height:52px;width:auto;display:block;margin-bottom:4px" alt="Quest Watersports">'
               : '<h1>Quest Watersports</h1>'; })() +
    '<p class="sub">Winter Services ' + term + ' · ' + esc_(sn.label || '') +
      ' · 1800 N 2871st Rd, Ottawa, IL 61350 · (815) 433-2200</p>' +
    '<table class="meta"><tr>' +
      '<td><b>' + term + ' #</b><br>' + esc_(d.quoteNo) + '</td>' +
      '<td><b>Date</b><br>' + new Date(d.ts || Date.now()).toLocaleDateString('en-US') + '</td>' +
      '<td><b>Owner</b><br>' + esc_(d.owner) + '<br>' + esc_(fmtPhone(d.phone)) + '<br>' + esc_(d.email) + '</td>' +
      '<td><b>Unit</b><br>' + esc_(d.unit) + (d.ymm ? '<br>' + esc_(d.ymm) : '') +
        (d.dims ? '<br>' + esc_(d.dims) : '') +
        (d.keyLoc ? '<br>Keys: ' + esc_(d.keyLoc) : '') +
        (d.trailerLoc ? '<br>Trailer: ' + esc_(d.trailerLoc) : '') + '</td>' +
    '</tr></table>' +
    /* The estimate disclaimer, above the prices it applies to rather than in
       the fine print — a customer reading the PDF sees it before the totals.
       Built from the engine's pricingNotice(), so it is gone from every PDF
       the moment PRICING.provisional flips. */
    (function () {
      const n = pricingNotice();
      return n ? '<div class="pnotice"><b>' + esc_(n.heading) + '</b>' + esc_(n.body) + '</div>' : '';
    })() +
    '<table class="items">' + body + rq + '</table>' +
    '<table class="tot">' +
      (function () {
        const pays = d.payments || [];
        const paid = pays.reduce(function (a, p) { return a + Number(p.amt || 0); }, 0);
        const bal = Number(d.total || 0) - paid;
        // No payments yet: classic quote layout
        if (!pays.length) {
          return dueToday
            ? '<tr class="grand"><td>Total due today — Cash, Check, Debit, Zelle or ACH</td><td class="r">' + usd_(d.total) + '</td></tr>' +
              '<tr><td>Paying by credit card (+3% fee)</td><td class="r">' + usd_(d.totalCC) + '</td></tr>'
            : '<tr class="dep"><td>' + esc_(lockinCopy().depositRow) + '</td><td class="r">' + usd_(d.deposit) + '</td></tr>' +
              '<tr class="grand"><td>Total — Cash, Check, Debit, Zelle or ACH by ' + esc_(sn.payByShort || '') + '</td><td class="r">' + usd_(d.total) + '</td></tr>' +
              '<tr><td>Paying by credit card (+3% fee)</td><td class="r">' + usd_(d.totalCC) + '</td></tr>' +
              '<tr><td>If paid after ' + esc_(sn.payByShort || '') + ' (+10%) — cash / card</td><td class="r">' + usd_(d.totalLate) + ' / ' + usd_(d.totalLateCC) + '</td></tr>';
        }
        // Payments exist: account summary — total, ledger, balance
        let t = '<tr class="grand"><td>Quote total</td><td class="r">' + usd_(d.total) + '</td></tr>';
        pays.forEach(function (p) {
          t += '<tr><td>Payment received — ' + esc_(p.method || 'Payment') + (p.date ? ' · ' + esc_(p.date) : '') + '</td><td class="r">−' + usd_(p.amt) + '</td></tr>';
        });
        if (bal < -0.005) {
          t += '<tr class="grand"><td style="color:#1E6B3A">CREDIT DUE TO YOU — we\'ll settle up</td><td class="r" style="color:#1E6B3A">' + usd_(-bal) + '</td></tr>';
        } else if (bal <= 0.005) {
          t += '<tr class="grand"><td style="color:#1E6B3A">PAID IN FULL — thank you</td><td class="r" style="color:#1E6B3A">$0.00</td></tr>';
        } else {
          t += '<tr class="grand"><td>' + balanceDueLabel_(d) + ' — Cash, Check, Debit, Zelle or ACH</td><td class="r">' + usd_(bal) + '</td></tr>';
          t += '<tr><td>Balance by credit card (+3% fee)</td><td class="r">' + usd_(bal * (1 + ADJ_CC_PCT / 100)) + '</td></tr>';
          if (!dueToday) {
            t += '<tr><td>If unpaid after ' + esc_(sn.payByShort || '') + ' (+' + ADJ_LATE_PCT + '%) — cash / card</td><td class="r">' + usd_(bal * (1 + ADJ_LATE_PCT / 100)) + ' / ' + usd_(bal * (1 + ADJ_LATE_PCT / 100) * (1 + ADJ_CC_PCT / 100)) + '</td></tr>';
          }
        }
        return t;
      })() +
    '</table>' +
    notes +
    (function () {
      const pays = d.payments || [];
      const paid = pays.reduce(function (a, p) { return a + Number(p.amt || 0); }, 0);
      const paidInFull = paid > 0 && Number(d.total || 0) - paid <= 0.005;
      if (paidInFull) {
        return '<p class="terms">Totals include sales tax and related supply costs, per invoice(s). All quoted charges are calculated from Owner-provided information and are subject to Quest\'s review; Quest reserves the right to remeasure the unit and to make corrective charges or credits in the event of any measurement discrepancy, calculation error, or misapplied rate. This quote is paid in full — thank you. ' + pickupTermsSentence_(d, sn) + provisionalTerms + '</p>';
      }
      const noStorage = noStorageOf_(d);
      return dueToday
        ? '<p class="terms">Totals include sales tax and related supply costs, per invoice(s). All quoted charges are calculated from Owner-provided information and are subject to Quest\'s review; Quest reserves the right to remeasure the unit and to make corrective charges or credits in the event of any measurement discrepancy, calculation error, or misapplied rate. ' + (noStorage ? 'Payment is due when the work is completed' : 'Payment is due today') + '; no surcharge for cash, check, debit card, Zelle, or ACH, and credit card payments are subject to a 3% fee. ' + pickupTermsSentence_(d, sn) + provisionalTerms + '</p>'
        : '<p class="terms">Totals include sales tax and related supply costs, per invoice(s). All quoted charges are calculated from Owner-provided information and are subject to Quest\'s review; Quest reserves the right to remeasure the unit and to make corrective charges or credits in the event of any measurement discrepancy, calculation error, or misapplied rate. ' + esc_(pricesValidSentence(sn.payBy)) + ' Credit card payments are subject to a 3% fee. Balances unpaid after ' + esc_(sn.payByShort || '') + ' increase by ' + RULES.latePct + '%, and a ' + RULES.monthlyPct + '% monthly service charge (min. $' + RULES.monthlyMin + ') applies beginning ' + esc_(sn.lateStart || '') + '. ' + pickupTermsSentence_(d, sn) + '</p>';
    })() +
    '</body></html>';
}

/* ---------- Notification email ---------- */

function sendNotification_(d, tabName, wasUpdate, pdfUrl) {
  const signing = (d.status || '').indexOf('Signed') === 0;
  /* A price disagreement between the page and this script leads the subject.
     It means a human should look at the quote before anything goes out. */
  const subject = (d._driftNote ? 'PRICE DRIFT — ' : (signing ? 'SIGN & PAY — ' : 'New winter quote — ')) +
    (d.quoteNo || '') + ' · ' + (d.owner || 'Unknown') + ' · ' + (d.unit || '') +
    ' · $' + d.total;

  const lines = [
    'Status:      ' + d.status + (wasUpdate ? '  (updated existing quote)' : ''),
    (d._manualNote ? 'Manual:      ' + d._manualNote : null),
    (d._driftNote ? 'DRIFT:       ' + d._driftNote : null),
    (d._flags && d._flags.length
      ? 'Flags:       ' + d._flags.map(function (f) { return f.msg; }).join(' | ')
      : null),
    (function () {
      const h = hhoInfo_(d);
      if (!h.asked && h.status === 'pending') return null;
      return 'Slipholder:  ' + (h.slip ? 'slip ' + h.slip : 'no slip given') + ' — discount ' +
        (h.status === 'approved' ? 'approved' + (h.applied ? ' at $' + h.applied.toFixed(2) : '')
         : h.status === 'declined' ? 'removed by staff'
         : 'AWAITING APPROVAL in the console (tier suggests $' + h.tier.toFixed(2) + ' on ' + h.base + ' of services)');
    })(),
    'Quote #:     ' + d.quoteNo,
    'Storage tab: ' + tabName,
    'Quote PDF:   ' + (pdfUrl || '(PDF generation failed — see Apps Script executions log)'),
    '',
    'Owner:       ' + ((d.lastName || d.firstName) ? (d.lastName + ', ' + d.firstName) : d.owner),
    'Phone:       ' + fmtPhone(d.phone),
    'Email:       ' + d.email,
    'Unit:        ' + d.unit + (d.ymm ? '  (' + d.ymm + ')' : ''),
    'Dimensions:  ' + (d.dims || '—'),
    '',
    'Total:       $' + d.total,
    'Deposit:     $' + d.deposit,
    'Pay choice:  ' + (d.payMode || '—'),
    '',
    'Services:',
    '  ' + (d.items || '—').split(' | ').join('\n  '),
  ];
  if (d.quotesRequested) lines.push('', 'Quotes requested: ' + d.quotesRequested);
  if (d.notes) lines.push('', 'Customer notes: ' + d.notes);
  lines.push('', 'Spreadsheet: ' + SpreadsheetApp.getActiveSpreadsheet().getUrl());

  /* Filter once, for both paths. Optional rows are pushed as null; the
     MailApp fallback used to join them straight in, printing a literal
     "null" line whenever a quote had no manual note. */
  const body = lines.filter(function (x) { return x !== null; }).join('\n');
  if (FROM_ALIAS) {
    GmailApp.sendEmail(NOTIFY_EMAIL, subject, body,
      { from: FROM_ALIAS, name: 'Quest Winter Quotes' });
  } else {
    MailApp.sendEmail(NOTIFY_EMAIL, subject, body);
  }
}


/* ============ STAFF CONSOLE PAGE (mobile-first) ============ */
function adminPage_() {
  return '<!DOCTYPE html><html><head><style>' +
  ':root{--navy:#14293E;--frost:#4A81A6;--gold:#C08A22;--ice:#EBF1F6;--line:#C7D5E0;--muted:#5C7185}' +
  '*{box-sizing:border-box}body{margin:0;font-family:Arial,Helvetica,sans-serif;background:var(--ice);color:#1D2B38}' +
  '.wrap{max-width:520px;margin:0 auto;padding:14px}' +
  '.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:12px}' +
  'h1{font-size:19px;color:var(--navy);margin:4px 0 10px}h2{font-size:15px;color:var(--frost);margin:2px 0 8px}' +
  'input,select{width:100%;padding:12px;font-size:16px;border:1.5px solid var(--line);border-radius:9px;margin-bottom:8px}' +
  'button{width:100%;padding:13px;font-size:16px;font-weight:bold;border:0;border-radius:9px;background:var(--navy);color:#fff;margin-bottom:8px}' +
  'button.gold{background:var(--gold)}button.ghost{background:#fff;color:var(--navy);border:1.5px solid var(--navy)}' +
  'button:disabled{opacity:.5}.muted{color:var(--muted);font-size:13px}.ok{color:#1E6B3A;font-weight:bold}' +
  '.err{color:#A6541F;font-weight:bold}.row{display:flex;gap:8px}.row>*{flex:1}' +
  '.kv{display:flex;justify-content:space-between;padding:3px 0;font-size:14px}.kv b{color:var(--navy)}' +
  '.hdr{background:var(--navy);color:#fff;padding:14px 16px;font-weight:bold;letter-spacing:.04em}' +
  '.hdr small{color:#B9CDDD;font-weight:normal;display:block}' +
  '.perm{display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--ice)}' +
  '.hide{display:none}.lines{font-size:13px;color:#333;background:#FDFCF7;border:1px solid var(--line);border-radius:8px;padding:8px 10px;white-space:pre-wrap}' +
  '</style></head><body>' +
  '<div class="hdr">QUEST STAFF CONSOLE<small id="whoami">Winter services</small></div><div class="wrap">' +

  '<div class="card" id="loginCard"><h1>Log in</h1>' +
  '<input id="pin" type="password" inputmode="numeric" placeholder="Your PIN">' +
  '<button onclick="doLogin()">Log in</button><div id="loginMsg" class="muted"></div></div>' +

  '<div class="card hide" id="lookupCard"><h1>Find a quote</h1>' +
  '<input id="qn" placeholder="Quote # e.g. QW-26-####" autocapitalize="characters">' +
  '<button onclick="doLookup()">Look up</button><div id="lookupMsg" class="muted"></div></div>' +

  '<div class="hide" id="quoteArea">' +
    '<div class="card"><h2 id="qTitle"></h2><div id="qInfo"></div>' +
    '<details style="margin-top:6px"><summary class="muted">Line items</summary><div class="lines" id="qLines"></div></details></div>' +

    '<div class="card hide" id="payCard"><h2>Record payment</h2>' +
    '<div class="row"><input id="payAmt" inputmode="decimal" placeholder="Amount (neg = refund)"><input id="payMethod" placeholder="Cash / Check #1042 / Zelle"></div>' +
    '<label style="font-size:14px"><input type="checkbox" id="payReceipt" checked style="width:auto"> Email receipt to customer</label>' +
    '<button class="gold" onclick="doPay()">Record payment</button><div id="payMsg"></div></div>' +

    '<div class="card hide" id="adjCard"><h2>Adjustment</h2>' +
    '<div class="row"><input id="adjAmt" inputmode="decimal" placeholder="Amount (neg = discount)"><input id="adjDesc" placeholder="Wording on the invoice"></div>' +
    '<label style="font-size:14px"><input type="checkbox" id="adjEmail" style="width:auto"> Email updated copy now</label>' +
    '<button onclick="doAdjust()">Apply adjustment</button><div id="adjMsg"></div></div>' +

    '<div class="card hide" id="photoCard"><h2>Photos</h2>' +
    '<div class="muted" id="photoCounts"></div>' +
    '<div class="row"><select id="photoSeason"><option value="winter">Winter (arrival)</option><option value="spring">Spring (relaunch)</option></select></div>' +
    '<input id="photoFiles" type="file" accept="image/*" capture="environment" multiple>' +
    '<button onclick="doUpload()">Upload selected photos</button>' +
    '<button class="ghost" onclick="openPhotos()">Open photo folder</button><div id="photoMsg"></div></div>' +

    '<div class="card hide" id="emailCard"><h2>Customer emails</h2>' +
    '<button onclick="sendKind(\'stored\')">📦 We have your unit (w/ photos)</button>' +
    '<button onclick="sendKind(\'spring\')">🌱 Spring relaunch alert</button>' +
    '<div class="row"><input id="upnextWhen" placeholder="tomorrow / Thursday"><button style="flex:0 0 42%" onclick="sendUpNext()">🚤 Up next</button></div>' +
    '<button onclick="sendKind(\'splash\')">🌊 Back in the water / back home</button>' +
    '<button class="ghost" onclick="sendKind(\'updated\')">📧 Re-send current quote/invoice</button><div id="emailMsg"></div></div>' +
  '</div>' +

  '<div class="card hide" id="adminCard"><h2>Staff & permissions (admins)</h2><div id="staffList"></div></div>' +
  '<button class="ghost hide" id="adminBtn" onclick="loadStaff()">⚙️ Manage staff</button>' +
  '<button class="ghost hide" id="logoutBtn" onclick="logout()">Log out</button>' +
  '<p class="muted" style="text-align:center">Quest Watersports · every action is logged</p></div>' +

  '<script>' +
  'var T=localStorage.getItem("qwtok")||"",ME=JSON.parse(localStorage.getItem("qwme")||"null"),QN="";' +
  'function $(i){return document.getElementById(i)}' +
  'function show(i,on){$(i).classList[on?"remove":"add"]("hide")}' +
  'function boot(){if(T&&ME){show("loginCard",false);show("lookupCard",true);show("logoutBtn",true);' +
  '$("whoami").textContent="Logged in as "+ME.name;if(ME.admin)show("adminBtn",true);}}' +
  'function doLogin(){$("loginMsg").textContent="Checking…";google.script.run.withSuccessHandler(function(r){' +
  'if(!r.ok){$("loginMsg").textContent=r.error;$("loginMsg").className="err";return}' +
  'T=r.token;ME=r;localStorage.setItem("qwtok",T);localStorage.setItem("qwme",JSON.stringify(r));boot();' +
  '}).withFailureHandler(fail("loginMsg")).adminAuth($("pin").value)}' +
  'function logout(){localStorage.clear();location.reload()}' +
  'function fail(id){return function(e){$(id).textContent=e.message||e;$(id).className="err";' +
  'if(String(e.message||e).indexOf("expired")>-1){localStorage.clear();setTimeout(function(){location.reload()},1500)}}}' +
  'function doLookup(){QN=$("qn").value.trim().toUpperCase();$("lookupMsg").textContent="Looking up…";' +
  'google.script.run.withSuccessHandler(function(r){if(!r.ok){$("lookupMsg").textContent=r.error;$("lookupMsg").className="err";show("quoteArea",false);return}' +
  '$("lookupMsg").textContent="";renderQuote(r)}).withFailureHandler(fail("lookupMsg")).adminLookup(T,QN)}' +
  'function renderQuote(r){show("quoteArea",true);' +
  '$("qTitle").textContent=r.quoteNo+" — "+r.name;' +
  'var kv=function(k,v){return "<div class=kv><span>"+k+"</span><b>"+v+"</b></div>"};' +
  '$("qInfo").innerHTML=kv("Unit",r.unit+(r.ymm?" · "+r.ymm:""))+kv("Status",r.status)+kv("Total",r.total)+kv("Paid",r.paid)+kv("Balance",r.balance)+' +
  '(r.keyLoc?kv("Keys",r.keyLoc):"")+(r.hhoAddr?kv("HHO addr",r.hhoAddr):"")+(r.rq?kv("Quotes open",r.rq):"")+' +
  'kv("Email",r.hasEmail?r.email:"— none —")+(r.phone?kv("Phone",r.phone):"")+' +
  /* Same customer link the GitHub console offers, so the fallback console is
     not missing something staff have started relying on. Rendered as the URL
     itself, not the word "open": it exists to be copied and texted. */
  '(r.quoteUrl?kv("Customer link","<a href=\'"+r.quoteUrl+"\' target=_blank style=\'word-break:break-all;font-weight:normal\'>"+r.quoteUrl+"</a>"):"");' +
  '$("qLines").textContent=r.lines.join("\\n");' +
  'var P=ME.admin?{pay:1,adjust:1,email:1,photos:1}:(ME.perms||{});' +
  'show("payCard",!!P.pay);show("adjCard",!!P.adjust);show("emailCard",!!P.email&&r.hasEmail);show("photoCard",!!P.photos);' +
  'if(P.photos)refreshPhotos()}' +
  'function doPay(){$("payMsg").textContent="Working…";google.script.run.withSuccessHandler(done("payMsg"))' +
  '.withFailureHandler(fail("payMsg")).adminRecordPayment(T,QN,$("payAmt").value,$("payMethod").value,$("payReceipt").checked)}' +
  'function doAdjust(){$("adjMsg").textContent="Working…";google.script.run.withSuccessHandler(done("adjMsg"))' +
  '.withFailureHandler(fail("adjMsg")).adminAdjust(T,QN,$("adjAmt").value,$("adjDesc").value,$("adjEmail").checked)}' +
  'function done(id){return function(r){if(!r.ok){$(id).textContent=r.error;$(id).className="err";return}' +
  '$(id).textContent=r.msg||"Done.";$(id).className="ok";google.script.run.withSuccessHandler(renderQuote).adminLookup(T,QN)}}' +
  'function sendKind(k){$("emailMsg").textContent="Sending…";google.script.run.withSuccessHandler(done("emailMsg"))' +
  '.withFailureHandler(fail("emailMsg")).adminSendEmail(T,QN,k,"")}' +
  'function sendUpNext(){$("emailMsg").textContent="Sending…";google.script.run.withSuccessHandler(done("emailMsg"))' +
  '.withFailureHandler(fail("emailMsg")).adminSendEmail(T,QN,"upnext",$("upnextWhen").value)}' +
  'function refreshPhotos(){google.script.run.withSuccessHandler(function(r){if(r.ok){' +
  'window._purl=r.url;$("photoCounts").textContent="Winter: "+r.counts.winter+" photo(s) · Spring: "+r.counts.spring+" photo(s)"}}).adminPhotoInfo(T,QN)}' +
  'function openPhotos(){if(window._purl)window.open(window._purl,"_blank")}' +
  'function doUpload(){var files=$("photoFiles").files;if(!files.length){$("photoMsg").textContent="Pick photos first.";$("photoMsg").className="err";return}' +
  'var i=0,season=$("photoSeason").value;' +
  'function next(){if(i>=files.length){$("photoMsg").textContent="Uploaded "+files.length+" photo(s).";$("photoMsg").className="ok";$("photoFiles").value="";refreshPhotos();return}' +
  'var f=files[i];$("photoMsg").textContent="Uploading "+(i+1)+" of "+files.length+"…";$("photoMsg").className="muted";' +
  'var rd=new FileReader();rd.onload=function(){var b64=rd.result.split(",")[1];' +
  'google.script.run.withSuccessHandler(function(r){if(!r.ok){$("photoMsg").textContent=r.error;$("photoMsg").className="err";return}i++;next()})' +
  '.withFailureHandler(fail("photoMsg")).adminUploadPhoto(T,QN,season,f.name,b64,f.type)};rd.readAsDataURL(f)}next()}' +
  'function loadStaff(){show("adminCard",true);google.script.run.withSuccessHandler(function(r){if(!r.ok){alert(r.error);return}' +
  'var h="";r.staff.forEach(function(st){h+="<div style=\'margin:10px 0 4px;font-weight:bold;color:var(--navy)\'>"+st.name+(st.admin?" (admin)":"")+"</div>";' +
  '["pay","adjust","email","photos","admin"].forEach(function(p){var on=p==="admin"?st.admin:st.perms[p];' +
  'h+="<div class=perm><span>"+({pay:"Payments",adjust:"Adjustments",email:"Customer emails",photos:"Photos",admin:"Admin"})[p]+"</span>"+' +
  '"<button style=\'width:auto;padding:6px 14px;margin:0\' class=\'"+(on?"":"ghost")+"\' onclick=togglePerm(\'"+st.name+"\',\'"+p+"\',"+(on?0:1)+")>"+(on?"ON":"off")+"</button></div>"});' +
  'h+="<button class=ghost style=\'margin-top:6px\' onclick=resetPin(\'"+st.name+"\')>Reset "+st.name+"\'s PIN</button>"});' +
  '$("staffList").innerHTML=h}).adminListStaff(T)}' +
  'function togglePerm(n,p,v){google.script.run.withSuccessHandler(function(r){if(!r.ok){alert(r.error);return}loadStaff()}).adminSetPerm(T,n,p,v)}' +
  'function resetPin(n){if(!confirm("Reset "+n+"\'s PIN?"))return;' +
  'google.script.run.withSuccessHandler(function(r){if(!r.ok){alert(r.error);return}alert(n+"\'s new PIN: "+r.pin+"\\nWrite it down now — it is not shown again.")}).adminResetPin(T,n)}' +
  'boot();' +
  '</scr'+'ipt></body></html>';
}
