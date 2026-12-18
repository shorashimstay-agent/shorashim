// The ground-truth consumer map: which code states each fact of the owner's ground-truth folder, and
// pure functions that compare the folder's text with it. Business facts (hours, cancellation terms,
// participants, parking and the rest) are the owner's decisions, kept in the folder; this file says
// where the site, the backend and the agreement repeat them, so a difference is caught:
// - on every pull request, by shared/gt-map.test.mjs (the registry against the code and against the
//   committed exports in shared/fixtures/gt/);
// - every morning, by the backend (apps-script/src/GtCheck.js: the folder against the registry the
//   live site publishes as /gt-map.json, and against the backend's own deployed constants).
//
// A pull request that changes a fact's consumer (a phrase, a constant) updates GT_MAP in the same
// pull request, and `npm run gt-map` writes public/gt-map.json from it.
//
// Pure data and functions, no imports: deploy.py uploads it to Apps Script beside rules.js with
// `export ` removed, so every name here is a global there (hence the gt/GT_ prefix on all of them).
//
// A fact entry:
// - values: the numeric tokens its text must hold, as gtFactTokens reads them (times HH:MM, N%,
//   dates D.M.YYYY, unsigned integers), in any order. The folder's text must give exactly these.
// - consts: the rules.js constants behind a token: { path, token, plus? }; the constant (plus `plus`)
//   rendered as the token is (a token ending in % gets value + '%') must equal the token.
// - texts: [{ file, phrases }]: literal phrases that file must contain (CI only); every number in a
//   phrase must be one of the values. forbidden: [{ file, phrases }] that file must not contain.
// - consumers: who states the fact, for the report.
// - textOnly: the fact states its numbers in words; its values need no const or phrase behind them.
// - botOnly: only the WhatsApp bot states it (from the folder itself); nothing in this repo does.
// Every value token is backed by a const or a phrase unless the fact is textOnly or botOnly.

// The rules.js globals a const path may start from. The backend resolves nothing else.
export var GT_CONST_ROOTS = [
  'STAY_HOURS', 'MAX_DAY_PARTICIPANTS', 'CANCEL_FREE_DAYS', 'CANCEL_QUARTER_DAYS', 'CANCEL_HALF_DAYS', 'CANCEL_QUARTER_PERCENT',
  'STATUTORY_WINDOW_DAYS', 'STATUTORY_MIN_DAYS', 'STATUTORY_RATE', 'STATUTORY_CAP', 'HOLD_HOURS', 'MAX_NIGHTS',
];

var GT_TERMS = 'src/legal/content.ts';
var GT_BOOKING = 'src/data/booking.ts';
var GT_DATA = 'src/data/shorashimData.ts';
var GT_BRIDAL = 'src/components/BridalPage.tsx';
var GT_AGREEMENT = 'apps-script/agreement_template.py';
var GT_CONSOLE = 'admin/index.html';

export var GT_MAP = {
  facts: {
    'G-HRS-01': {
      values: ['15:00', '11:00'],
      consts: [{ path: 'STAY_HOURS.couple.in', token: '15:00' }, { path: 'STAY_HOURS.couple.out', token: '11:00' }],
      texts: [
        { file: GT_BOOKING, phrases: ['כניסה 15:00 · יציאה 11:00'] },
        { file: GT_TERMS, phrases: ["צ'ק-אין החל מהשעה 15:00, וצ'ק-אאוט עד השעה 11:00", 'Check-in from 15:00, check-out by 11:00'] },
        { file: GT_DATA, phrases: ["checkIn: '15:00'", "checkOut: '11:00'", 'הכניסה היא החל מהשעה 15:00, והיציאה היא עד השעה 11:00'] },
        { file: GT_CONSOLE, phrases: [" · 15:00</dd>", " · 11:00</dd>"] },
      ],
      consumers: ['site', 'faq', 'terms', 'console', 'bot'],
    },
    'G-HRS-02': {
      values: ['15:00', '12:00'],
      consts: [{ path: 'STAY_HOURS.wedding_night.in', token: '15:00' }, { path: 'STAY_HOURS.wedding_night.out', token: '12:00' }],
      // The suite is held from 15:00 on the wedding day even for a late arrival (D70): never "after the event, by arrangement".
      texts: [
        { file: GT_BOOKING, phrases: ['כניסה מ־${WEDDING_NIGHT_CHECK_IN} ביום החתונה (הסוויטה שמורה לכם מהשעה הזו גם אם תגיעו מאוחר יותר) · יציאה למחרת עד ${WEDDING_NIGHT_CHECK_OUT}'] },
        { file: 'src/components/BookingSection.tsx', phrases: ['כניסה מ־{WEDDING_NIGHT_CHECK_IN} ביום החתונה (הסוויטה שמורה לכם מהשעה הזו גם אם תגיעו מאוחר יותר) · יציאה למחרת עד {WEDDING_NIGHT_CHECK_OUT}'] },
        { file: GT_DATA, phrases: ['כניסה מ־${WEDDING_NIGHT_CHECK_IN} ביום החתונה, והסוויטה שמורה לכם גם אם תגיעו מאוחר יותר'] },
        { file: GT_TERMS, phrases: ['ליל כלולות: כניסה מ-${WEDDING_NIGHT_CHECK_IN} ביום החתונה (הסוויטה שמורה לכם מהשעה הזו גם אם תגיעו מאוחר יותר), יציאה למחרת עד ${WEDDING_NIGHT_CHECK_OUT}', 'Wedding night: check-in from ${WEDDING_NIGHT_CHECK_IN} on the wedding day (the suite is held for you from then, even if you arrive later), check-out by ${WEDDING_NIGHT_CHECK_OUT} the next day'] },
        { file: GT_CONSOLE, phrases: ["' מ-' + h.in + ' (הסוויטה שמורה לכם מהשעה הזו גם אם תגיעו מאוחר יותר) · יציאה '"] },
        { file: 'apps-script/src/Code.js', phrases: ["' מ-' + h.in + ' (הסוויטה שמורה לכם מהשעה הזו גם אם תגיעו מאוחר יותר)'"] },
      ],
      forbidden: [
        { file: GT_BOOKING, phrases: ['לאחר האירוע בתיאום', 'אחרי האירוע בתיאום', 'לאחר האירוע, בתיאום', 'אחרי האירוע, בתיאום', 'כניסה לאחר האירוע'] },
        { file: 'src/components/BookingSection.tsx', phrases: ['לאחר האירוע בתיאום', 'אחרי האירוע בתיאום', 'לאחר האירוע, בתיאום', 'אחרי האירוע, בתיאום', 'כניסה לאחר האירוע'] },
        { file: GT_DATA, phrases: ['לאחר האירוע בתיאום', 'אחרי האירוע בתיאום', 'לאחר האירוע, בתיאום', 'אחרי האירוע, בתיאום', 'כניסה לאחר האירוע'] },
        { file: GT_TERMS, phrases: [...['לאחר האירוע בתיאום', 'אחרי האירוע בתיאום', 'לאחר האירוע, בתיאום', 'אחרי האירוע, בתיאום', 'כניסה לאחר האירוע'], 'after the event by arrangement'] },
        { file: GT_CONSOLE, phrases: ['לאחר האירוע בתיאום', 'אחרי האירוע בתיאום', 'לאחר האירוע, בתיאום', 'אחרי האירוע, בתיאום', 'כניסה לאחר האירוע'] },
        { file: 'apps-script/src/Code.js', phrases: ['לאחר האירוע בתיאום', 'אחרי האירוע בתיאום', 'לאחר האירוע, בתיאום', 'אחרי האירוע, בתיאום', 'כניסה לאחר האירוע'] },
      ],
      consumers: ['site', 'terms', 'console', 'summary email', 'agreement', 'bot'],
    },
    'G-HRS-03': {
      values: ['08:00', '16:00'],
      consts: [{ path: 'STAY_HOURS.bride_day.in', token: '08:00' }, { path: 'STAY_HOURS.bride_day.out', token: '16:00' }],
      consumers: ['site', 'terms', 'agreement', 'bot'],
    },
    'G-HRS-04': {
      values: ['15:00', '16:00'],
      consts: [{ path: 'STAY_HOURS.bride_night_day.in', token: '15:00' }, { path: 'STAY_HOURS.bride_night_day.out', token: '16:00' }],
      consumers: ['site', 'terms', 'agreement', 'bot'],
    },
    'G-HRS-05': {
      values: ['08:00', '12:00'],
      consts: [{ path: 'STAY_HOURS.bride_day_wedding_night.in', token: '08:00' }, { path: 'STAY_HOURS.bride_day_wedding_night.out', token: '12:00' }],
      consumers: ['site', 'terms', 'agreement', 'bot'],
    },
    'G-HRS-06': {
      values: ['15:00', '12:00'],
      consts: [{ path: 'STAY_HOURS.bride_combined.in', token: '15:00' }, { path: 'STAY_HOURS.bride_combined.out', token: '12:00' }],
      consumers: ['site', 'terms', 'agreement', 'bot'],
    },
    'G-HRS-07': {
      values: ['15:00', '11:00', '12:00'],
      consts: [
        { path: 'STAY_HOURS.bride_friday.in', token: '15:00' }, { path: 'STAY_HOURS.bride_friday.out', token: '11:00' },
        { path: 'STAY_HOURS.bride_friday_wedding_night.in', token: '15:00' }, { path: 'STAY_HOURS.bride_friday_wedding_night.out', token: '12:00' },
      ],
      texts: [{ file: GT_TERMS, phrases: ['ואין מסלול של יום כלה בלבד'] }],
      consumers: ['site', 'terms', 'agreement', 'bot'],
    },
    'G-HRS-08': {
      values: [],
      texts: [{ file: GT_TERMS, phrases: ['חתונה ביום שישי או בערב חג'] }],
      consumers: ['site', 'terms', 'bot'],
    },
    'G-HRS-09': {
      values: ['5'],
      consts: [{ path: 'MAX_DAY_PARTICIPANTS', token: '5' }],
      texts: [{ file: GT_AGREEMENT, phrases: ['עד חמישה אנשים בו־זמנית'] }],
      consumers: ['site', 'terms', 'agreement', 'bot'],
    },
    'G-CXL-01': {
      values: ['30', '15', '29', '25%', '8', '14', '50%', '7', '100%'],
      consts: [
        { path: 'CANCEL_FREE_DAYS', token: '30' }, { path: 'CANCEL_FREE_DAYS', token: '29', plus: -1 },
        { path: 'CANCEL_QUARTER_DAYS', token: '15', plus: 1 }, { path: 'CANCEL_QUARTER_DAYS', token: '14' },
        { path: 'CANCEL_HALF_DAYS', token: '8', plus: 1 }, { path: 'CANCEL_HALF_DAYS', token: '7' },
        { path: 'CANCEL_QUARTER_PERCENT', token: '25%' },
      ],
      texts: [
        { file: GT_TERMS, phrases: ['ביטול 30 ימים או יותר לפני יום תחילת האירוח – ללא חיוב', 'בין 15 ל-29 ימים עד יום תחילת האירוח – 25%', 'בין 8 ל-14 ימים עד יום תחילת האירוח – 50%', 'ביטול 7 ימים או פחות לפני יום תחילת האירוח, או אי-הגעה – 100%'] },
        { file: GT_BOOKING, phrases: ['ביטול 30 ימים או יותר לפני יום תחילת האירוח: ללא חיוב', 'בין 15 ל־29 ימים: 25%', 'בין 8 ל־14 ימים: 50%', 'ביטול 7 ימים או פחות לפני יום תחילת האירוח, או אי־הגעה: 100%'] },
        { file: GT_AGREEMENT, phrases: ['30 ימים קלנדריים טרם מועד הכניסה: ללא חיוב', 'יותר מ־14 ופחות מ־30 ימים קלנדריים טרם מועד הכניסה: 25%', 'יותר מ־7 ועד 14 ימים קלנדריים: 50%', '7 ימים קלנדריים או פחות, או אי־הגעה: 100%'] },
        { file: GT_TERMS, phrases: ['Cancel 30 days or more before the day the stay begins – free of charge', 'Cancel with 15 to 29 days to go before the day the stay begins – 25%', 'Cancel with 8 to 14 days to go before the day the stay begins – 50%', 'Cancel 7 days or fewer before the day the stay begins, or not arriving – 100%'] },
        { file: GT_CONSOLE, phrases: ['נותרו 30 ימים או יותר', '25% ממחיר ההזמנה: נותרו 15 עד 29 ימים', '50% ממחיר ההזמנה: נותרו 8 עד 14 ימים', '100% ממחיר ההזמנה: נותרו 7 ימים או פחות'] },
      ],
      consumers: ['site', 'terms', 'console', 'agreement', 'bot'],
    },
    'G-CXL-02': {
      values: [],
      texts: [{ file: GT_TERMS, phrases: ['הימים נספרים כימים קלנדריים'] }, { file: GT_BOOKING, phrases: ['הימים נספרים כימים קלנדריים'] }],
      consumers: ['site', 'terms', 'console', 'bot'],
    },
    'G-CXL-03': {
      values: ['14', '7', '5%', '100'],
      consts: [
        { path: 'STATUTORY_WINDOW_DAYS', token: '14' }, { path: 'STATUTORY_MIN_DAYS', token: '7' },
        { path: 'STATUTORY_RATE', token: '5%' }, { path: 'STATUTORY_CAP', token: '100' },
      ],
      texts: [
        { file: GT_TERMS, phrases: ['אם תבטלו תוך 14 ימים מיום אישור ההזמנה, ובתנאי שנותרו לפחות 7 ימים שאינם ימי מנוחה', 'דמי הביטול יהיו 5% ממחיר ההזמנה או 100 ₪, הנמוך מביניהם'] },
        { file: GT_BOOKING, phrases: ['5% ממחיר ההזמנה או 100 ₪, הנמוך מביניהם'] },
        { file: GT_TERMS, phrases: ['if you cancel within 14 days of the booking confirmation, and at least 7 days that are not rest days remain', 'the fee is 5% of the booking price or ILS 100'] },
        { file: GT_CONSOLE, phrases: ['לפי החוק: 5% או 100 ₪, הנמוך מביניהם (בוטלה תוך 14 ימים מהאישור, ונותרו לפחות 7 ימים'] },
      ],
      consumers: ['site', 'terms', 'console', 'bot'],
    },
    'G-CXL-04': {
      values: ['14'],
      texts: [
        { file: GT_TERMS, phrases: ['בהודעה של לפחות 14 ימים לפני תחילת האירוח', 'once, without a change fee, with at least 14 days notice'] },
        { file: GT_BOOKING, phrases: ['שינוי מועד אחד ללא דמי שינוי בהודעה של לפחות 14 ימים'] },
        { file: GT_AGREEMENT, phrases: ['שינוי מועד אחד ללא דמי שינוי, לפחות 14 ימים קלנדריים מראש'] },
      ],
      consumers: ['site', 'terms', 'agreement', 'bot'],
    },
    'G-CXL-05': {
      values: [],
      texts: [{ file: GT_TERMS, phrases: ['תקבלו לבחירתכם החזר מלא או שינוי מועד'] }],
      consumers: ['site', 'terms', 'agreement', 'bot'],
    },
    'G-CXL-06': {
      values: ['14'],
      texts: [{ file: GT_TERMS, phrases: ['החזר כספי יבוצע תוך 14 ימים', 'עזיבה מוקדמת אינה מזכה בהחזר', 'Refunds are made within 14 days'] }],
      consumers: ['terms', 'bot'],
    },
    'G-HSE-01': {
      values: [],
      textOnly: true,
      texts: [{ file: GT_TERMS, phrases: ['האירוח מיועד למבוגרים בלבד', 'עד שלושה מבוגרים', 'Up to three adults'] }],
      consumers: ['site', 'terms', 'bot'],
    },
    'G-HSE-02': {
      values: [],
      texts: [{ file: GT_TERMS, phrases: ['האירוח הוא ללא בעלי חיים'] }, { file: GT_DATA, phrases: ['לא ניתן להביא חיות מחמד'] }],
      consumers: ['site', 'faq', 'terms', 'bot'],
    },
    'G-HSE-03': {
      values: ['71', '80'],
      texts: [{ file: GT_DATA, phrases: ['המייסדים 71', 'כ־80 מטרים'] }],
      consumers: ['site', 'faq', 'bot'],
    },
    'G-HSE-04': {
      values: [],
      texts: [{ file: GT_BRIDAL, phrases: ['הסוויטה במפלס הקרקע והעלייה לגג במדרגות'] }],
      consumers: ['site', 'accessibility', 'bot'],
    },
    'G-PRK-01': {
      values: [],
      texts: [
        { file: GT_TERMS, phrases: ['מקום חניה אחד להזמנה בתוך המשק', 'One parking space per booking on the farm'] },
        { file: GT_DATA, phrases: ['יש מקום חניה פרטי אחד להזמנה'] },
        { file: GT_BRIDAL, phrases: ['יש מקום חניה פרטי אחד בתוך המשק'] },
      ],
      // "חניה פרטית צמודה" (one private space) is true and stays (D61.8); only the misleading claims are refused.
      forbidden: [
        { file: GT_TERMS, phrases: ['מתאימה גם לרכב ההסעות', 'לרכבי המלווים'] },
        { file: GT_DATA, phrases: ['מתאימה גם לרכב ההסעות', 'לרכבי המלווים'] },
        { file: GT_BRIDAL, phrases: ['מתאימה גם לרכב ההסעות', 'לרכבי המלווים'] },
        { file: 'src/components/StaySection.tsx', phrases: ['מתאימה גם לרכב ההסעות', 'לרכבי המלווים'] },
        { file: 'src/components/AtAGlance.tsx', phrases: ['מתאימה גם לרכב ההסעות', 'לרכבי המלווים'] },
      ],
      consumers: ['site', 'faq', 'terms', 'bot'],
    },
    'G-HSE-05': { values: [], texts: [{ file: GT_DATA, phrases: ['מכונת קפה'] }], consumers: ['site', 'bot'] },
    'G-HSE-06': { values: [], texts: [{ file: GT_DATA, phrases: ['מצעי כותנה'] }], consumers: ['site', 'bot'] },
    'G-HSE-07': { values: [], texts: [{ file: GT_TERMS, phrases: ['העישון מותר בחצר ובמרפסת הגג בלבד'] }], consumers: ['terms', 'bot'] },
    'G-HSE-08': { values: [], texts: [{ file: GT_TERMS, phrases: ['במסגרת מסלולי הכלה ובתיאום מראש'] }], consumers: ['terms', 'bot'] },
    'G-HSE-09': { values: [], botOnly: true },
    'G-HSE-10': {
      values: [],
      texts: [{ file: GT_DATA, phrases: ['בימי שישי ושבת אפשר לבקש עזיבה מאוחרת יותר בתיאום מראש, בכפוף להגעת האורחים הבאים'] }],
      consumers: ['faq', 'bot'],
    },
    'G-HSE-11': { values: ['101'], botOnly: true },
    'G-PRC-01': { values: [], texts: [{ file: GT_BOOKING, phrases: ['המחיר הסופי נקבע באישור ההזמנה'] }], consumers: ['site', 'bot'] },
    'G-PRC-02': { values: [], texts: [{ file: GT_BOOKING, phrases: ['ללילה ה׳–ש׳'] }], consumers: ['site', 'bot'] },
    'G-PRC-03': { values: [], texts: [{ file: GT_BOOKING, phrases: ['אורח שלישי: תוספת'] }], consumers: ['site', 'bot'] },
    'G-PRC-04': { values: [], consumers: ['site', 'bot'] },
    'G-PRC-05': { values: [], consumers: ['site', 'bot'] },
    'G-PRC-07': { values: [], texts: [{ file: GT_TERMS, phrases: ['האתר אינו גובה תשלום ואינו מבקש פרטי כרטיס אשראי'] }], consumers: ['site', 'terms', 'bot'] },
    'G-BKG-01': {
      values: ['24'],
      consts: [{ path: 'HOLD_HOURS', token: '24' }],
      consumers: ['site', 'terms', 'bot'],
    },
    'G-BKG-02': {
      values: [],
      texts: [{ file: GT_TERMS, phrases: ['התאריך נשמר רק לאחר אישור מפורש שלנו ושלכם'] }],
      consumers: ['site', 'terms', 'bot'],
    },
    'G-BKG-03': { values: ['24'], consts: [{ path: 'HOLD_HOURS', token: '24' }], consumers: ['site', 'bot'] },
    'G-BKG-04': { values: [], texts: [{ file: GT_TERMS, phrases: ['סיכום הזמנה בדוא"ל וזימון ליומן'] }], consumers: ['site', 'terms', 'bot'] },
    'G-BKG-05': { values: ['14'], consts: [{ path: 'MAX_NIGHTS', token: '14' }], consumers: ['site', 'bot'] },
    'G-BKG-06': {
      values: ['051', '500', '6613'],
      texts: [{ file: GT_DATA, phrases: ["phoneFormatted: '051-500-6613'"] }],
      consumers: ['site', 'bot'],
    },
  },
  tables: {
    'package-hours': { compare: 'STAY_HOURS', consumers: ['rules.js STAY_HOURS', 'site', 'agreement', 'bot availability'] },
  },
};

/** 32-bit FNV-1a of a string, as 8 hex digits (the same function as rules.js's fnv1a, under its own name). */
export function gtHash(text) {
  var hash = 0x811c9dc5;
  text = String(text);
  for (var i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return ('0000000' + hash.toString(16)).slice(-8);
}

// The registry's version: a hash of its data, so any change to it gives a new version.
export var GT_MAP_VERSION = gtHash(JSON.stringify({ roots: GT_CONST_ROOTS, facts: GT_MAP.facts, tables: GT_MAP.tables }));

/** The registry as /gt-map.json carries it (public values only). */
export function gtMapData() {
  return { version: GT_MAP_VERSION, roots: GT_CONST_ROOTS, facts: GT_MAP.facts, tables: GT_MAP.tables };
}

/** public/gt-map.json's exact text (`npm run gt-map` writes it; CI checks it). */
export function gtMapJson() {
  return JSON.stringify(gtMapData(), null, 2) + '\n';
}

var GT_FACT_ID = /^G-[A-Z]{2,4}-\d{2}$/;
var GT_PATH = /^[A-Z][A-Z0-9_]*(\.[a-z][a-z_]*)*$/;
var GT_TOKEN = /^(\d{2}:\d{2}|\d+%|\d+\.\d+\.\d{4}|\d+)$/;

function gtStrings_(list) {
  return Array.isArray(list) && list.every(function (s) { return typeof s === 'string' && s.length <= 300; });
}

/** Whether a fetched /gt-map.json has the shape the daily check needs (anything else: the deployed copy). */
export function gtValidMap(value) {
  if (!value || typeof value !== 'object' || typeof value.version !== 'string' || !/^[0-9a-f]{8}$/.test(value.version)) return false;
  if (!gtStrings_(value.roots) || !value.facts || typeof value.facts !== 'object' || !value.tables || typeof value.tables !== 'object') return false;
  var ids = Object.keys(value.facts);
  if (!ids.length || ids.length > 500) return false;
  var factsOk = ids.every(function (id) {
    var f = value.facts[id];
    if (!GT_FACT_ID.test(id) || !f || typeof f !== 'object') return false;
    if (!gtStrings_(f.values) || !f.values.every(function (t) { return GT_TOKEN.test(t); })) return false;
    if (f.consumers !== undefined && !gtStrings_(f.consumers)) return false;
    if (f.consts !== undefined && !(Array.isArray(f.consts) && f.consts.every(function (c) {
      return c && typeof c.path === 'string' && GT_PATH.test(c.path) && typeof c.token === 'string' && GT_TOKEN.test(c.token) &&
        (c.plus === undefined || (typeof c.plus === 'number' && Math.abs(c.plus) <= 10 && Math.floor(c.plus) === c.plus));
    }))) return false;
    return true;
  });
  if (!factsOk) return false;
  return Object.keys(value.tables).every(function (name) {
    var t = value.tables[name];
    return /^[a-z0-9-]+$/.test(name) && t && typeof t === 'object' && (t.compare === undefined || typeof t.compare === 'string') &&
      (t.consumers === undefined || gtStrings_(t.consumers));
  });
}

// ---- Reading the folder's export (Google Docs' text/markdown export).

var GT_MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
var GT_PUNCT = /[!-\/:-@\[-`{-~]/;
var GT_ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'", nbsp: ' ' };

/** CommonMark backslash escapes removed (Google escapes every ASCII punctuation mark typed). */
export function gtUnescape(text) {
  return String(text).replace(/\\([!-\/:-@\[-`{-~])/g, '$1');
}

/** Bidi marks removed, whitespace collapsed, trimmed. */
export function gtNormalise(text) {
  return String(text).replace(GT_MARKS, '').replace(/\s+/g, ' ').trim();
}

// [label](destination "title") at source[start] === '['; null when it is not a link.
function gtLink_(source, start) {
  var i = start + 1;
  var label = '';
  while (i < source.length && source[i] !== ']') {
    if (source[i] === '[') return null;
    if (source[i] === '\\' && i + 1 < source.length) { label += source[i] + source[i + 1]; i += 2; continue; }
    label += source[i++];
  }
  if (source[i] !== ']' || source[i + 1] !== '(') return null;
  var depth = 0;
  for (i += 2; i < source.length; i++) {
    if (source[i] === '\\') { i++; continue; }
    if (source[i] === '(') depth++;
    else if (source[i] === ')') { if (depth === 0) return { label: label, end: i + 1 }; depth--; }
  }
  return null;
}

/**
 * The text a reader sees, in the bot's order: bold, italics, strike-through, links (their text kept,
 * the address dropped) and code marks removed from the escaped export; then the escapes undone. One
 * pass: an escaped mark is text, never markup. Never fails (strict validation is the bot's).
 */
export function gtInlineText(source) {
  source = String(source);
  var out = '';
  var i = 0;
  while (i < source.length) {
    var ch = source[i];
    if (ch === '\\' && i + 1 < source.length && GT_PUNCT.test(source[i + 1])) { out += source[i + 1]; i += 2; continue; }
    if (ch === '`') {
      var run = 0;
      while (source[i + run] === '`') run++;
      var end = source.indexOf(source.substr(i, run), i + run);
      if (end > 0) { out += gtUnescape(source.slice(i + run, end)); i = end + run; continue; }
      i += run;
      continue;
    }
    if (ch === '!' && source[i + 1] === '[') { var image = gtLink_(source, i + 1); if (image) { i = image.end; continue; } }
    if (ch === '[') { var link = gtLink_(source, i); if (link) { out += gtInlineText(link.label); i = link.end; continue; } }
    if (ch === '<') {
      var auto = /^<(https?:\/\/[^\s<>]+|mailto:[^\s<>]+)>/.exec(source.slice(i, i + 2100));
      if (auto) { out += auto[1].replace(/^mailto:/, ''); i += auto[0].length; continue; }
    }
    if (ch === '&') {
      var entity = /^&([A-Za-z]{2,6}|#39);/.exec(source.slice(i, i + 10));
      if (entity && GT_ENTITIES[entity[1]] !== undefined) { out += GT_ENTITIES[entity[1]]; i += entity[0].length; continue; }
    }
    if (ch === '*' || ch === '_' || ch === '~') { i++; continue; }
    out += ch;
    i++;
  }
  return out;
}

/**
 * The numeric tokens of a reader's text, in order: dates D.M.YYYY (one token, before anything else),
 * times as HH:MM (8:00 → 08:00), N% and unsigned integers. A hyphen or maqaf before a number is a
 * separator, never a sign; an en-dash range gives two tokens; currency signs are not tokens. Escapes
 * are undone first, so the export's text and a phrase in code read the same.
 */
export function gtFactTokens(text) {
  var tokens = [];
  var re = /(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)|(\d{1,2}):(\d{2})(?!\d)|(\d+)\s?%|(\d+)/g;
  var m;
  var plain = gtUnescape(text);
  while ((m = re.exec(plain))) {
    if (m[3]) tokens.push(Number(m[1]) + '.' + Number(m[2]) + '.' + m[3]);
    else if (m[5]) tokens.push(('0' + Number(m[4])).slice(-2) + ':' + m[5]);
    else if (m[6]) tokens.push(m[6] + '%');
    else tokens.push(m[7]);
  }
  return tokens;
}

var GT_REFERENCE = /^\s*\[[^\]]+\]:\s*\S/;
var GT_ATX = /^#{1,6}(\s|$)/;
var GT_RULE = /^([-*_])(\s*\1){2,}\s*$/;

/** A table row's cells: split on unescaped |, then unescaped and normalised. */
function gtCells_(line) {
  var cells = [];
  var cell = '';
  var body = line.trim().replace(/^\|/, '');
  for (var i = 0; i < body.length; i++) {
    if (body[i] === '\\' && i + 1 < body.length) { cell += body[i] + body[i + 1]; i++; continue; }
    if (body[i] === '|') { cells.push(cell); cell = ''; continue; }
    cell += body[i];
  }
  if (cell.trim()) cells.push(cell);
  return cells.map(function (c) { return gtNormalise(gtInlineText(c)); });
}

/**
 * One Doc's export: its facts (`### <ID> | <label>`, then the paragraph(s) until the next heading)
 * and its data tables (`## data: <name>`, then a Markdown table), each with the hash of its
 * normalised text, and the hash of the whole Doc. Only extraction: an odd fact is still read.
 * @returns {{ facts: {id: string, label: string, text: string, hash: string}[], tables: {name: string, header: string[], rows: string[][], hash: string}[], hash: string }}
 */
export function gtParseExport(markdown) {
  var lines = String(markdown).replace(/^\ufeff/, '').split(/\r?\n/).filter(function (line) { return !GT_REFERENCE.test(line); });
  var facts = [];
  var tables = [];
  var fact = null;
  var table = null;
  var close = function () {
    if (fact) {
      fact.text = gtNormalise(gtInlineText(fact.lines.join(' ')));
      fact.hash = gtHash(fact.id + '\n' + fact.label + '\n' + fact.text);
      delete fact.lines;
      facts.push(fact);
    }
    fact = null;
  };
  lines.forEach(function (raw) {
    var line = raw.replace(GT_MARKS, '').replace(/^\s+/, '');
    if (GT_ATX.test(line)) {
      close();
      table = null;
      var hashes = /^#+/.exec(line)[0].length;
      var content = line.slice(hashes);
      if (hashes === 3) {
        var bar = content.search(/\\?\|/);
        var id = gtNormalise(gtInlineText(bar >= 0 ? content.slice(0, bar) : content));
        if (bar >= 0 && GT_FACT_ID.test(id)) {
          var label = gtNormalise(gtInlineText(content.slice(bar).replace(/^\\?\|/, '')));
          fact = { id: id, label: label, lines: [] };
        }
        return;
      }
      var data = /^data\s*:\s*(.+)$/.exec(gtNormalise(gtInlineText(content)));
      if (hashes === 2 && data) {
        table = { name: data[1].trim(), header: null, rows: [] };
        tables.push(table);
      }
      return;
    }
    if (fact) {
      if (line.trim() && !GT_RULE.test(line.trim())) fact.lines.push(line.trim());
      return;
    }
    if (table && line.trim().indexOf('|') === 0) {
      var cells = gtCells_(line);
      if (!table.header) table.header = cells;
      else if (!cells.every(function (c) { return /^:?-{3,}:?$/.test(c); })) table.rows.push(cells);
    } else if (table && table.header && line.trim()) {
      table = null;
    }
  });
  close();
  tables.forEach(function (t) {
    t.header = t.header || [];
    t.hash = gtHash(t.name + '\n' + [t.header].concat(t.rows).map(function (r) { return r.join('|'); }).join('\n'));
  });
  return { facts: facts, tables: tables, hash: gtHash(gtNormalise(gtInlineText(lines.join('\n')))) };
}

// ---- Comparing.

/**
 * A const path's value from `roots` (name → value, the allowed rules.js globals only), through own
 * properties only; a number or a string, else { ok: false }.
 */
export function gtResolveConst(path, roots) {
  var parts = String(path).split('.');
  var value = roots;
  for (var i = 0; i < parts.length; i++) {
    if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, parts[i])) return { ok: false };
    value = value[parts[i]];
  }
  return typeof value === 'number' || typeof value === 'string' ? { ok: true, value: value } : { ok: false };
}

/** A const's value as its token is written: plus applied, % added for a percentage, a time as HH:MM. */
export function gtRenderConst(c, value) {
  if (typeof value === 'string' && /^\d{1,2}:\d{2}$/.test(value)) return ('0' + value).slice(-5);
  var n = typeof value === 'number' ? value + (c.plus || 0) : value;
  return String(n) + (/%$/.test(c.token) ? '%' : '');
}

/** The roots object for gtResolveConst: only GT_CONST_ROOTS names, from a lookup (a module, or the global scope). */
export function gtRoots(lookup, names) {
  var roots = {};
  (names || GT_CONST_ROOTS).forEach(function (name) {
    if (GT_CONST_ROOTS.indexOf(name) >= 0 && lookup && Object.prototype.hasOwnProperty.call(lookup, name)) roots[name] = lookup[name];
  });
  return roots;
}

function gtCount_(list) {
  var counts = {};
  list.forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
  return counts;
}

/** What one multiset has beyond another, in order. */
function gtBeyond_(a, b) {
  var left = gtCount_(b);
  return a.filter(function (t) {
    if (left[t]) { left[t]--; return false; }
    return true;
  });
}

/**
 * One fact's differences: its text's tokens against the registry's values ('values'), and with
 * `roots`, each const against its token ('const', or 'const_missing' when the path does not resolve).
 * Each: { unit, kind, consumer, expected (the folder's or the registry's value), actual (the code's) }.
 */
export function gtCompareFact(id, text, map, roots) {
  var entry = map && map.facts && map.facts[id];
  if (!entry) return [{ unit: id, kind: 'unregistered', consumer: 'GT_MAP', expected: 'רשום', actual: 'לא רשום' }];
  var out = [];
  var tokens = gtFactTokens(text);
  var values = entry.values || [];
  var drive = gtBeyond_(tokens, values);
  var code = gtBeyond_(values, tokens);
  if (drive.length || code.length) out.push({ unit: id, kind: 'values', consumer: (entry.consumers || []).join(', ') || 'GT_MAP', ref: 'values', expected: drive.join(' ') || '—', actual: code.join(' ') || '—' });
  if (roots) {
    (entry.consts || []).forEach(function (c) {
      var got = gtResolveConst(c.path, roots);
      if (!got.ok) out.push({ unit: id, kind: 'const_missing', consumer: c.path, expected: c.token, actual: 'חסר בשרת' });
      else if (gtRenderConst(c, got.value) !== c.token) out.push({ unit: id, kind: 'const', consumer: c.path, expected: c.token, actual: gtRenderConst(c, got.value) });
    });
  }
  return out;
}

var GT_HOURS_HEADER = ['package', 'arrive_day', 'arrive', 'leave_day', 'leave'];

function gtTime_(text) {
  var m = /^(\d{1,2}):(\d{2})$/.exec(String(text));
  return m ? ('0' + Number(m[1])).slice(-2) + ':' + m[2] : String(text);
}

/**
 * The package-hours table against STAY_HOURS. The schemas differ: per row arrive = in,
 * arrive_day = inDay, leave = out; leave_day is `nights` for a couple stay (STAY_HOURS says outDay 1,
 * the day after each night) and otherwise the outDay itself, both counted from the wedding day (or
 * from the check-in day for a couple stay). Each difference: { unit: 'package-hours', kind,
 * consumer: 'STAY_HOURS.<key>[.<field>]', expected: the table's, actual: the code's }.
 */
export function gtCompareHours(table, stayHours) {
  var out = [];
  var add = function (consumer, expected, actual) { out.push({ unit: 'package-hours', kind: 'hours', consumer: consumer, expected: String(expected), actual: String(actual) }); };
  if (!table || (table.header || []).join('|') !== GT_HOURS_HEADER.join('|')) {
    add('STAY_HOURS', GT_HOURS_HEADER.join('|'), (table && table.header || []).join('|') || '—');
    return out;
  }
  var seen = {};
  table.rows.forEach(function (cells) {
    var key = cells[0];
    seen[key] = true;
    var code = Object.prototype.hasOwnProperty.call(stayHours, key) ? stayHours[key] : null;
    if (!code) { add('STAY_HOURS.' + key, 'קיים', 'חסר'); return; }
    var leaveOk = cells[3] === 'nights' ? code.outDay === 1 : cells[3] === String(code.outDay);
    if (gtTime_(cells[2]) !== code.in) add('STAY_HOURS.' + key + '.in', gtTime_(cells[2]), code.in);
    if (cells[1] !== String(code.inDay)) add('STAY_HOURS.' + key + '.inDay', cells[1], code.inDay);
    if (gtTime_(cells[4]) !== code.out) add('STAY_HOURS.' + key + '.out', gtTime_(cells[4]), code.out);
    if (!leaveOk) add('STAY_HOURS.' + key + '.outDay', cells[3], code.outDay);
  });
  Object.keys(stayHours).forEach(function (key) {
    if (!seen[key]) add('STAY_HOURS.' + key, 'חסר', 'קיים');
  });
  return out;
}

/**
 * A difference's stable key: the same unit, consumer and values give the same key on every run. A
 * difference whose consumer is only a list for the reader (a fact's numbers, a missing fact) carries
 * `ref` instead, so editing the consumers list does not reopen it.
 */
export function gtMismatchKey(m) {
  return gtHash([m.unit, m.ref !== undefined ? m.ref : m.consumer, m.expected, m.actual].join('\u0001'));
}
