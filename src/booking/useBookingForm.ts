// The booking form's behaviour: state, validation against the shared rules, availability, the
// request to the web app and the WhatsApp fallback. BookingSection.tsx only lays it out, so a
// redesign of that section (docs/front-sync.md) never has to touch this file.
import { useEffect, useId, useRef, useState } from 'react';
import { BRAND_DATA } from '../data/shorashimData';
import { bookingApiEnabled, checkDates, fetchAvailability, submitBookingRequest, type Availability } from '../lib/bookingApi';
import { preloadRecaptcha, recaptchaToken } from '../lib/recaptcha';
import { trackInitiateCheckout, trackLead } from '../lib/marketingEvents';
import { landingCampaign } from '../lib/campaign';
import {
  addDays,
  DAY_PARTICIPANT_TYPES,
  daysBetween,
  estimatePrice,
  findAlternatives,
  MAX_DAY_PARTICIPANTS,
  MAX_NIGHTS,
  usePrices,
  formatHebrewDate,
  isWeddingStay,
  israelToday,
  NOTES_MAX,
  nightsOf,
  reloadPrices,
  stayMinimum,
  fridayPackageOf,
  regularPackageOf,
  spansOfNights,
  stayFootprint,
  stayHours,
  type Span,
  stayRange,
  validateRequest,
  type StayType,
} from '../lib/stay';

export type Field = 'dates' | 'name' | 'phone' | 'email' | 'notes';
export type FieldErrors = Partial<Record<Field, string>>;

/** A stay the guest can switch to when the chosen dates are taken. */
export interface Alternative {
  checkIn: string;
  checkOut: string;
}

/**
 * Where the guest stands between choosing dates and the details screen ("להזמנה"). The details open
 * only on `free`; every other result is shown in the gate dialog. `key` names the stay type and
 * dates a result belongs to: changing any of them drops it.
 * - dates: no dates, half a range or an invalid one (`reason` says which)
 * - checking: the live check is running
 * - free: the web app says the nights are free now (`verified` false: no web app, WhatsApp only)
 * - taken: they are not; holidays get up to 3 nearby `alternatives`, bride packages none
 * - failed: no answer; never treated as free
 */
export type Gate =
  | { state: 'idle'; key?: undefined }
  | { state: 'dates'; key: string; reason: string; extendTo?: string }
  | { state: 'checking'; key: string }
  | { state: 'free'; key: string; verified: boolean }
  | { state: 'taken'; key: string; alternatives: Alternative[]; searched: boolean }
  | { state: 'failed'; key: string };

export type Submission =
  | { state: 'idle' }
  | { state: 'sending' }
  | { state: 'sent'; ref: string; holdHours: number }
  | { state: 'failed'; message: string };

/** The web app priced the stay differently from the page (its list changed meanwhile). */
export interface PriceChange {
  price: number | null;
  shown: number | null;
}

const NO_BLOCKS = new Set<string>();
const NO_SPANS: Span[] = [];

// The package-for-date refusals (stayTypeAllowed), in the form's words.
export const FRIDAY_PACKAGE_MESSAGE = 'בחתונה ביום שישי או בערב חג הלינה בלילה שלפני היא חלק מהמסלול. בחרו אחד ממסלולי שישי.';
export const NOT_FRIDAY_MESSAGE = 'מסלולי שישי זמינים רק לחתונה ביום שישי או בערב חג.';

/** Maps the shared rules' error codes onto the form's fields and wording, for both validation passes. */
const SERVER_FIELD_ERRORS: Record<string, [Field, string]> = {
  stayType: ['dates', 'חלק מהפרטים אינם תקינים'],
  adults: ['dates', 'מספר האורחים אינו תקין'],
  participants: ['dates', 'מספר משתתפי היום אינו תקין'],
  checkIn: ['dates', 'התאריכים שנבחרו אינם תקינים'],
  checkOut: ['dates', 'התאריכים שנבחרו אינם תקינים'],
  name: ['name', 'נא למלא שם מלא'],
  phone: ['phone', 'נא למלא מספר טלפון תקין'],
  email: ['email', 'כתובת האימייל אינה תקינה'],
  notes: ['notes', `ההערות ארוכות מדי (עד ${NOTES_MAX} תווים)`],
};

/** A rules error as the form's field and message: the stay type's by its code, others by field. */
function fieldErrorOf(key: string, code: string): [Field, string] {
  if (key === 'stayType' && code === 'friday_package') return ['dates', FRIDAY_PACKAGE_MESSAGE];
  if (key === 'stayType' && code === 'not_friday') return ['dates', NOT_FRIDAY_MESSAGE];
  return SERVER_FIELD_ERRORS[key] ?? ['dates', 'חלק מהפרטים אינם תקינים'];
}

const STAY_TYPE_NAMES: Record<StayType, string> = {
  couple: 'אירוח זוגי בוטיק',
  bride_day: 'חוויית כלה: יום כלה (התארגנות ביום החתונה)',
  bride_night_day: 'חוויית כלה: לילה לפני + יום כלה',
  wedding_night: 'ליל כלולות לאחר החתונה',
  bride_day_wedding_night: 'חוויית כלה: יום התארגנות + ליל כלולות',
  bride_combined: 'חוויית כלה: המסלול המשולב (לילה לפני, יום התארגנות וליל כלולות)',
  bride_friday: 'חוויית כלה: לילה לפני + התארגנות בשישי',
  bride_friday_wedding_night: 'חוויית כלה: לילה לפני + התארגנות בשישי + ליל כלולות',
};

/** A bride package's arrival and departure for the WhatsApp text, from the hours table. */
function packageHoursLine(type: StayType, wedding: string): string {
  const h = stayHours(type);
  if (!h) return '';
  if (type === 'bride_day') return `• התארגנות: ${formatHebrewDate(wedding)} ${h.in}–${h.out}`;
  const arrive = `${formatHebrewDate(addDays(wedding, h.inDay))} ב־${h.in} (${h.inDay < 0 ? 'יום לפני החתונה' : 'יום החתונה'})`;
  return `• הגעה: ${arrive} · יציאה: ${formatHebrewDate(addDays(wedding, h.outDay))} עד ${h.out}`;
}

export function useBookingForm(initialStayType: StayType = 'couple') {
  const ids = {
    stayType: useId(),
    fullName: useId(),
    phone: useId(),
    email: useId(),
    notes: useId(),
    datesLabel: useId(),
    adultsLabel: useId(),
    participants: useId(),
  };
  const successHeadingRef = useRef<HTMLHeadingElement>(null);
  const [announcement, setAnnouncement] = useState('');

  // The guest's choice of package is kept as its regular form (the base); the package booked is the
  // one that suits the wedding date (fridayPackageOf): on a Friday or holiday eve its Friday
  // counterpart, and back on any other day. The calendar tests each date with that date's package.
  const [baseType, setBaseType] = useState<StayType>(regularPackageOf(initialStayType));
  const setStayType = (type: StayType) => setBaseType(regularPackageOf(type));
  const [checkIn, setCheckIn] = useState('');
  const [checkOut, setCheckOut] = useState('');
  const [adultsCount, setAdultsCount] = useState<number>(2);
  // Bride-day packages only: everyone present during the day, the bride included (up to MAX_DAY_PARTICIPANTS).
  const [participants, setParticipants] = useState<number>(2);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [website, setWebsite] = useState(''); // Honeypot: hidden from people, filled in by bots.
  const [errors, setErrors] = useState<FieldErrors>({});
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [availabilityState, setAvailabilityState] = useState<'loading' | 'ready' | 'error'>(bookingApiEnabled ? 'loading' : 'error');
  const [submission, setSubmission] = useState<Submission>({ state: 'idle' });
  const [whatsAppOpened, setWhatsAppOpened] = useState(false);

  const [gate, setGate] = useState<Gate>({ state: 'idle' });
  // Counts results to show, so the layout opens the details or the gate dialog once per result.
  const [gateShown, setGateShown] = useState(0);
  const stayType: StayType = isWeddingStay(baseType) ? fridayPackageOf(baseType, checkIn) : baseType;
  // The chosen package became its Friday counterpart for this date: the page says so.
  const fridaySwitched = stayType !== baseType;
  const wedding = isWeddingStay(stayType);
  const hasDayParticipants = DAY_PARTICIPANT_TYPES.includes(stayType);
  const nights = !wedding && checkIn && checkOut ? daysBetween(checkIn, checkOut) : 0;

  // Package buttons elsewhere on the page change the selected stay type.
  useEffect(() => setBaseType(regularPackageOf(initialStayType)), [initialStayType]);

  // Regular and wedding stays pick dates differently, so switching between them starts over.
  useEffect(() => {
    setCheckIn('');
    setCheckOut('');
  }, [wedding]);

  const loadAvailability = () => {
    if (!bookingApiEnabled) return;
    fetchAvailability()
      .then((result) => {
        setAvailability(result);
        setAvailabilityState('ready');
      })
      .catch(() => setAvailabilityState('error'));
  };

  useEffect(loadAvailability, []);

  // Load reCAPTCHA as the booking section comes into view, so submitting does not wait for it.
  useEffect(() => {
    const section = document.getElementById('booking');
    if (!section || !('IntersectionObserver' in window)) {
      preloadRecaptcha();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          preloadRecaptcha();
          observer.disconnect();
        }
      },
      { rootMargin: '600px' }
    );
    observer.observe(section);
    return () => observer.disconnect();
  }, []);

  // Shown before check-out is picked too, so quote at least one night. usePrices re-renders the
  // form when the live prices arrive; the first night decides which nights are weekend nights.
  const priceList = usePrices();
  const estimate = estimatePrice(stayType, Math.max(nights, 1), adultsCount, checkIn || undefined);
  const [priceChange, setPriceChange] = useState<PriceChange | null>(null);
  // The web app's price the guest accepted ("שליחה במחיר המעודכן"): shown while that send runs and
  // after it, until the stay changes, since it is the server's price for this stay.
  const [acceptedShown, setAcceptedShown] = useState<number | null | undefined>(undefined);
  // An updated price belongs to the stay it was quoted for: another stay drops it.
  useEffect(() => {
    setPriceChange(null);
    setAcceptedShown(undefined);
  }, [stayType, checkIn, checkOut, adultsCount]);
  // One request at a time: a second tap while one is on its way does nothing (state is stale in the
  // closure, so a ref), so a refusal can never land after, and undo, a request that was received.
  const sendingRef = useRef(false);

  // Minimum nights (the price list's; couple stays only). The calendar doesn't offer a check-out that
  // is too short, and a line under it says the minimum from the chosen arrival.
  const minimumOf = (from: string, to: string) => (priceList && stayType === 'couple' && from && to > from ? stayMinimum(priceList, from, to) : 1);
  const tooShort = (from: string, to: string) => minimumOf(from, to) > daysBetween(from, to);
  const arrivalMinimum = !wedding && checkIn ? minimumOf(checkIn, addDays(checkIn, 1)) : 1;
  const minimumNote = arrivalMinimum > 1 ? `מ־${formatHebrewDate(checkIn)} אפשר להזמין לפחות ${arrivalMinimum} לילות.` : '';
  const stayTypeName = STAY_TYPE_NAMES[stayType];

  const datesText = (() => {
    if (!checkIn) return '';
    if (wedding) return `תאריך החתונה: ${formatHebrewDate(checkIn)}`;
    if (!checkOut) return `הגעה ${formatHebrewDate(checkIn)} · בחרו תאריך עזיבה`;
    return `הגעה ${formatHebrewDate(checkIn)} · עזיבה ${formatHebrewDate(checkOut)} (${nights === 1 ? 'לילה אחד' : `${nights} לילות`})`;
  })();

  const gateKey = (type: StayType, from: string, to: string) => `${type}|${from}|${to}`;
  // A result belongs to the stay type and dates it was given for; any change drops it, and a check
  // still running for the old dates is ignored when it answers.
  const chosenKey = useRef('');
  const runningCheck = useRef('');
  chosenKey.current = gateKey(stayType, checkIn, checkOut);
  useEffect(() => {
    if (gate.key !== undefined && gate.key !== gateKey(stayType, checkIn, checkOut)) setGate({ state: 'idle' });
  }, [stayType, checkIn, checkOut, gate.key]);

  /** Why the dates cannot be checked yet, or '' when they can. Same rules as the server. */
  const datesReason = (from: string, to: string): string => {
    if (!from) return '';
    if (!wedding && !to) return 'בחרו גם תאריך עזיבה.';
    const check = validateRequest({ stayType: wedding ? fridayPackageOf(baseType, from) : stayType, checkIn: from, checkOut: wedding ? '' : to, adults: 1, name: 'xx', phone: '0500000000' }, israelToday());
    if (check.ok) return '';
    const code = check.errors.checkIn || check.errors.checkOut;
    if (!code) return '';
    if (code === 'past') return wedding ? 'אפשר לבחור תאריך חתונה החל ממחר.' : 'התאריך שבחרתם כבר עבר.';
    if (code === 'too_far') return 'אפשר להזמין עד שנה מראש.';
    if (code === 'too_long') return `אפשר להזמין עד ${MAX_NIGHTS} לילות ברצף.`;
    return 'טווח התאריכים אינו תקין. בחרו תאריך כניסה ואחריו תאריך עזיבה.';
  };

  /** The minimum the stay falls short of, or 0. */
  const shortBy = (from: string, to: string) => (!wedding && from && to ? (tooShort(from, to) ? minimumOf(from, to) : 0) : 0);

  const showGate = (next: Gate) => {
    setGate(next);
    setGateShown((n) => n + 1);
  };

  /**
   * "להזמנה": checks the dates, then asks the web app whether they are free right now. The layout
   * opens the details on `free` and the gate dialog on anything else. Returns the result's state.
   * - `dates` overrides the chosen ones, for an alternative picked in the same click.
   * - `beforeSend`: run by submit when the dates have no `free` result yet (the #booking direct link
   *   shows the details without "להזמנה"); a free answer then changes nothing on screen.
   * - `takenNights`: the server refused the request because these nights were taken. The gate opens
   *   at once (checking), and the answer is "taken" whatever the check says.
   */
  const continueToDetails = async (dates?: Alternative, opts: { beforeSend?: boolean; takenNights?: string[] } = {}): Promise<Gate['state']> => {
    const from = dates?.checkIn ?? checkIn;
    const to = dates?.checkOut ?? checkOut;
    // The package for these dates (a Friday wedding books the Friday package).
    const type: StayType = wedding ? fridayPackageOf(baseType, from) : stayType;
    const key = gateKey(type, from, to);
    const missing = !from || (!wedding && !to);
    const reason = missing ? (from ? 'בחרו גם תאריך עזיבה.' : '') : datesReason(from, to);
    if (missing || reason) {
      showGate({ state: 'dates', key, reason });
      return 'dates';
    }
    // Below the minimum: say so, and offer the stay extended to it.
    const minimum = shortBy(from, to);
    if (minimum) {
      showGate({ state: 'dates', key, reason: `בתאריכים האלה אפשר להזמין לפחות ${minimum} לילות.`, extendTo: minimum <= MAX_NIGHTS ? addDays(from, minimum) : undefined });
      return 'dates';
    }
    if (!bookingApiEnabled) {
      if (!opts.beforeSend) showGate({ state: 'free', key, verified: false });
      return 'free';
    }
    if (opts.takenNights) showGate({ state: 'checking', key });
    else setGate({ state: 'checking', key });
    runningCheck.current = key;
    setAnnouncement('בודקים זמינות...');
    let result: Awaited<ReturnType<typeof checkDates>> | null = null;
    try {
      result = await checkDates(type, from, to);
    } catch {
      result = null;
    }
    // The busy announcement belongs to the latest check; an older one must not clear it.
    if (runningCheck.current === key) setAnnouncement('');
    // A newer choice replaced these dates while the check ran.
    if (chosenKey.current !== key) return 'idle';
    const taken = opts.takenNights ?? [];
    if (!result && !taken.length) {
      showGate({ state: 'failed', key });
      return 'failed';
    }
    // The server refused these nights: they are taken even if the check got no answer, or its copy
    // has not caught up yet. Without an answer there is no window to look for nearby dates in.
    const fresh: Availability = result?.availability ?? { from: '', to: '', blocked: new Set<string>(), busy: [], occupied: [] };
    taken.forEach((d) => fresh.blocked.add(d));
    // The check's own spans say exactly what is taken; only when it found the dates free (its copy not
    // caught up yet) or gave no answer do the refused nights stand in, as whole nights (guests).
    const bySpan = (a: Span, b: Span) => (a.start < b.start ? -1 : 1);
    if (taken.length && (!result || result.free)) {
      fresh.busy = [...fresh.busy, ...spansOfNights(taken)].sort(bySpan);
      fresh.occupied = [...fresh.occupied, ...spansOfNights(taken)].sort(bySpan);
    }
    // The calendar shows what the check found for its window.
    setAvailability((prev) => {
      if (!prev) return prev;
      const blocked = new Set([...prev.blocked].filter((d) => !fresh.from || d < fresh.from || d >= fresh.to));
      fresh.blocked.forEach((d) => blocked.add(d));
      const lo = `${fresh.from}T00:00`;
      const hi = `${fresh.to}T00:00`;
      const outside = (sp: Span) => !fresh.from || sp.end <= lo || sp.start >= hi;
      const busy = [...prev.busy.filter(outside), ...fresh.busy].sort(bySpan);
      const occupied = [...prev.occupied.filter(outside), ...fresh.occupied].sort(bySpan);
      return { ...prev, blocked, busy, occupied };
    });
    if (result?.free && !taken.length) {
      // Marketing (only with consent): the first verified-free result for these dates.
      trackInitiateCheckout(key, type);
      if (opts.beforeSend) setGate({ state: 'free', key, verified: true });
      else showGate({ state: 'free', key, verified: true });
      return 'free';
    }
    // Holidays get nearby dates of the same length; a wedding date is never moved for the bride.
    const searched = stayType === 'couple' && Boolean(fresh.from);
    const alternatives = searched ? findAlternatives(fresh.busy, from, daysBetween(from, to), fresh.from, fresh.to, israelToday(), undefined, priceList ?? undefined, fresh.occupied) : [];
    showGate({ state: 'taken', key, alternatives, searched });
    return 'taken';
  };

  /** "להאריך ל־N לילות": the same arrival, the stay extended to its minimum, checked afresh. */
  const extendStay = (to: string) => {
    changeDates(checkIn, to);
    void continueToDetails({ checkIn, checkOut: to });
  };

  /** Switches to a nearby stay offered for taken dates, and checks it afresh. */
  const chooseAlternative = (alternative: Alternative) => {
    changeDates(alternative.checkIn, alternative.checkOut);
    void continueToDetails(alternative);
  };

  const clearDates = () => {
    setCheckIn('');
    setCheckOut('');
  };

  const changeDates = (nextCheckIn: string, nextCheckOut: string) => {
    setCheckIn(nextCheckIn);
    setCheckOut(nextCheckOut);
    setErrors(({ dates: _dates, ...rest }) => rest);
  };

  /**
   * Checks the form against the same rules the server will apply, so the guest is told here rather
   * than after a round trip. Empty dates get their own message: the shared rules only know the
   * value is invalid, not that the guest has yet to choose.
   */
  const validate = (): FieldErrors => {
    // Report every problem at once. Without dates, the other fields are checked against placeholder
    // dates, and the dates get their own message.
    const missingDates = !checkIn || (!wedding && !checkOut);
    const placeholderIn = addDays(israelToday(), 2);
    const check = validateRequest(
      {
        // Without dates, the package that suits the placeholder date: no package-for-date error then.
        stayType: missingDates && wedding ? fridayPackageOf(baseType, placeholderIn) : stayType,
        checkIn: missingDates ? placeholderIn : checkIn,
        checkOut: wedding ? '' : missingDates ? addDays(placeholderIn, 1) : checkOut,
        adults: adultsCount,
        participants: hasDayParticipants ? participants : undefined,
        name: fullName.trim(),
        phone: phone.trim(),
        email: email.trim(),
        notes: notes.trim(),
      },
      israelToday()
    );
    const found: FieldErrors = {};
    if (!check.ok) {
      Object.keys(check.errors).forEach((key) => {
        const [field, message] = fieldErrorOf(key, check.errors[key]);
        found[field] = message;
      });
    }
    if (missingDates) found.dates = wedding ? 'בחרו את תאריך החתונה' : 'בחרו תאריכי הגעה ועזיבה';
    return found;
  };

  /** Opens WhatsApp with the form's details filled in; `ref` when a request was already sent. */
  const openWhatsApp = (ref?: string) => {
    const messageLines = [
      ref ? `שלום שורשים, שלחתי בקשת הזמנה באתר (מספר ${ref}):` : `שלום שורשים, אשמח לבדוק זמינות ולהזמין:`,
      `• סוג האירוח: ${stayTypeName}`,
      checkIn ? (wedding ? `• תאריך החתונה: ${formatHebrewDate(checkIn)}` : `• תאריך הגעה: ${formatHebrewDate(checkIn)}`) : '',
      checkIn && wedding ? packageHoursLine(stayType, checkIn) : '',
      checkOut && !wedding ? `• תאריך עזיבה: ${formatHebrewDate(checkOut)} (${nights} לילות)` : '',
      `• מספר אורחים (מבוגרים): ${adultsCount}`,
      hasDayParticipants ? `• משתתפי יום (כולל הכלה, מלוות ואנשי מקצוע): ${participants}` : '',
      fullName ? `• שם: ${fullName}` : '',
      phone ? `• טלפון: ${phone}` : '',
      notes ? `• הערות/בקשות מיוחדות: ${notes}` : '',
    ].filter(Boolean);

    const message = encodeURIComponent(messageLines.join('\n'));
    window.open(`https://wa.me/${BRAND_DATA.whatsappNumber}?text=${message}`, '_blank');
    setWhatsAppOpened(true);
  };

  // Moves focus to the first field with an error and says how many there are.
  const focusFirstError = (found: FieldErrors) => {
    const order: [Field, string][] = [
      ['dates', ids.datesLabel],
      ['name', ids.fullName],
      ['phone', ids.phone],
      ['email', ids.email],
      ['notes', ids.notes],
    ];
    const first = order.find(([field]) => found[field]);
    const count = Object.keys(found).length;
    setAnnouncement(count === 1 ? 'יש שדה אחד שצריך לתקן.' : `יש ${count} שדות שצריך לתקן.`);
    if (!first) return;
    if (first[0] === 'dates') {
      // The date picker's focusable day (it keeps one day in the tab order), else its first free day.
      const calendar = document.querySelector(`[aria-labelledby="${ids.datesLabel}"]`);
      calendar?.querySelector<HTMLElement>('button[tabindex="0"], .rdp-day_button:not([disabled])')?.focus();
      return;
    }
    document.getElementById(first[1])?.focus();
  };

  const submit = async (acceptedPrice?: number | null) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    try {
      await submitOnce(acceptedPrice);
    } finally {
      sendingRef.current = false;
    }
  };

  const submitOnce = async (acceptedPrice?: number | null) => {
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length) {
      focusFirstError(found);
      return;
    }

    setSubmission({ state: 'sending' });
    // A new attempt drops the last "price updated" banner first, so a send stopped by the check below
    // (the dates were taken meanwhile) never leaves the old banner beside the refusal; the accepted
    // price stays on show.
    if (acceptedPrice !== undefined) setAcceptedShown(acceptedPrice);
    setPriceChange(null);
    // No request without a confirmed check: the #booking direct link reaches here without "להזמנה".
    const confirmed = gate.state === 'free' && gate.verified && gate.key === chosenKey.current;
    if (bookingApiEnabled && !confirmed && (await continueToDetails(undefined, { beforeSend: true })) !== 'free') {
      setSubmission({ state: 'idle' });
      return;
    }
    setAnnouncement('שולחים את הבקשה...');
    setPriceChange(null);
    let token = '';
    try {
      token = await recaptchaToken('booking_request');
    } catch {
      // The server decides whether a missing token is acceptable.
    }
    const result = await submitBookingRequest({
      stayType,
      checkIn,
      checkOut: wedding ? '' : checkOut,
      adults: adultsCount,
      participants: hasDayParticipants ? participants : undefined,
      name: fullName.trim(),
      phone: phone.trim(),
      email: email.trim(),
      notes: notes.trim(),
      website,
      recaptchaToken: token,
      ...(landingCampaign() ? { campaign: landingCampaign()! } : {}),
      // The price the guest agreed to: the one just accepted, the one accepted earlier for this stay, or the one shown.
      shownPrice: acceptedPrice !== undefined ? acceptedPrice : acceptedShown !== undefined ? acceptedShown : estimate,
    });
    if (result.ok) {
      const { ref, holdHours } = result;
      // Marketing (only with consent): once per accepted request; never for the honeypot's fake success.
      if (!website) void trackLead(ref, stayType, { name: fullName, phone, email });
      setSubmission({ state: 'sent', ref, holdHours });
      setAnnouncement('');
      // The success panel replaces the form; move focus to it so nobody is left on a vanished button.
      setTimeout(() => successHeadingRef.current?.focus(), 0);
      // The public availability sheet catches up within about a minute; grey out the held time now:
      // the guests' span as occupied, with its closed zones as busy.
      const held = stayRange(stayType, checkIn, checkOut);
      const fp = stayFootprint(stayType, checkIn, checkOut);
      const guests: Span = { start: fp.start, end: fp.end };
      const bySpan = (a: Span, b: Span) => (a.start < b.start ? -1 : 1);
      setAvailability((current) => current && { ...current, blocked: new Set([...current.blocked, ...nightsOf(held.start, held.end)]), busy: [...current.busy, guests, ...fp.closed].sort(bySpan), occupied: [...current.occupied, guests].sort(bySpan) });
      return;
    }
    if (result.error === 'unavailable') {
      // Taken since the check: the gate dialog says so at once, with nearby dates for a holiday.
      setErrors({ dates: 'חלק מהתאריכים נתפסו בינתיים. בחרו תאריכים אחרים.' });
      setSubmission({ state: 'idle' });
      loadAvailability();
      const held = stayRange(stayType, checkIn, checkOut);
      void continueToDetails(undefined, { takenNights: result.nights?.length ? result.nights : nightsOf(held.start, held.end) });
      return;
    }
    if (result.error === 'price_changed') {
      // The page's price list is older than the web app's: read it again, and let the guest decide.
      setSubmission({ state: 'idle' });
      setAnnouncement('');
      void reloadPrices();
      if (result.minimum && result.minimum > nights) {
        const message = `בתאריכים האלה אפשר להזמין לפחות ${result.minimum} לילות.`;
        setErrors({ dates: message });
        showGate({ state: 'dates', key: chosenKey.current, reason: message, extendTo: result.minimum <= MAX_NIGHTS ? addDays(checkIn, result.minimum) : undefined });
        return;
      }
      setPriceChange({ price: result.price ?? null, shown: acceptedPrice !== undefined ? acceptedPrice : estimate });
      return;
    }
    if (result.error === 'invalid' && result.fields) {
      const mapped: FieldErrors = {};
      Object.keys(result.fields).forEach((key) => {
        // A defence: this page sends pricingV2, so the server answers a minimum with price_changed;
        // `invalid` with checkOut 'minimum' is for pages without it.
        const [field, message] = key === 'checkOut' && result.fields?.checkOut === 'minimum'
          ? (['dates', `בתאריכים האלה אפשר להזמין לפחות ${result.minimum ?? 2} לילות.`] as [Field, string])
          : fieldErrorOf(key, result.fields?.[key] ?? '');
        mapped[field] = message;
      });
      setErrors(mapped);
      setSubmission({ state: 'idle' });
      focusFirstError(mapped);
      return;
    }
    setAnnouncement('');
    setSubmission({
      state: 'failed',
      message:
        result.error === 'rate_limited'
          ? 'נשלחו מכם כבר כמה בקשות. נשמח להמשיך את השיחה ב-WhatsApp.'
          : result.error === 'network'
            ? 'לא הצלחנו לוודא שהבקשה נקלטה. אם לא נחזור אליכם בקרוב, כתבו לנו ב-WhatsApp.'
            : 'לא הצלחנו לשלוח את הבקשה כרגע. אפשר לשלוח אותה אלינו ב-WhatsApp.',
    });
  };

  const startNewRequest = () => {
    clearDates();
    setNotes('');
    setSubmission({ state: 'idle' });
  };

  const sending = submission.state === 'sending';

  // A request takes a few seconds; say what is happening while the button waits.
  const [sendingSeconds, setSendingSeconds] = useState(0);
  useEffect(() => {
    if (!sending) {
      setSendingSeconds(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => setSendingSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [sending]);
  const sendingLabel =
    sendingSeconds < 3 ? 'שולחים את הבקשה...' : sendingSeconds < 8 ? 'בודקים זמינות ושומרים ביומן...' : 'עוד רגע, מסיימים...';

  return {
    apiEnabled: bookingApiEnabled,
    gate,
    gateShown,
    continueToDetails,
    chooseAlternative,
    ids,
    successHeadingRef,
    announcement,
    stayType,
    /** The guest's choice in its regular form; stayType is the package for the chosen date. */
    baseStayType: baseType,
    fridaySwitched,
    setStayType,
    stayTypeName,
    wedding,
    checkIn,
    checkOut,
    nights,
    datesText,
    changeDates,
    clearDates,
    blocked: availability?.blocked ?? NO_BLOCKS,
    busy: availability?.busy ?? NO_SPANS,
    occupied: availability?.occupied ?? NO_SPANS,
    windowEnd: availability?.to,
    availabilityState,
    adultsCount,
    hasDayParticipants,
    participants,
    setParticipants,
    maxDayParticipants: MAX_DAY_PARTICIPANTS,
    setAdultsCount,
    fullName,
    setFullName,
    phone,
    setPhone,
    email,
    setEmail,
    notes,
    setNotes,
    website,
    setWebsite,
    errors,
    // While a "price updated" banner is up, the summary shows the web app's price too: re-reading the
    // published list can lag a minute or two, and two different prices on one screen confuse guests.
    estimate: priceChange ? priceChange.price : acceptedShown !== undefined ? acceptedShown : estimate,
    priceChange,
    /** "שליחה במחיר המעודכן": sends again, agreeing to the web app's price (a new request and token). */
    acceptPriceChange: () => void submit(priceChange?.price ?? null),
    dismissPriceChange: () => setPriceChange(null),
    tooShort,
    minimumNote,
    extendStay,
    submission,
    sending,
    sendingLabel,
    submit,
    startNewRequest,
    openWhatsApp,
    whatsAppOpened,
  };
}

export type BookingForm = ReturnType<typeof useBookingForm>;
