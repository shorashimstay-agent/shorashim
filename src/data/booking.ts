import type { PriceList } from '../lib/prices';
import { COMBINED_CHECK_IN, FRIDAY_CHECK_OUT, MAX_ADULTS, MAX_DAY_PARTICIPANTS, NIGHT_BEFORE_CHECK_IN, PREP_END, PREP_START, WEDDING_NIGHT_CHECK_IN, WEDDING_NIGHT_CHECK_OUT } from '../../shared/rules.js';
export type StayType = 'couple' | 'bride_day' | 'bride_night_day' | 'wedding_night' | 'bride_day_wedding_night' | 'bride_combined' | 'bride_friday' | 'bride_friday_wedding_night';
export interface StayPackage {
  id: StayType;
  title: string;
  description: string;
  hours: string;
  capacity: string;
}

// No prices here: they come from the owner's prices sheet at runtime (src/lib/prices.ts, LIVE_SITE.md).
export const STAY_PACKAGES: Record<StayType, StayPackage> = {
  couple: { id: 'couple', title: 'חופשה זוגית', description: 'סוויטה לחופשה שקטה', hours: 'כניסה 15:00 · יציאה 11:00', capacity: 'עד 3 מבוגרים ללינה' },
  bride_day: { id: 'bride_day', title: 'יום כלה — התארגנות', description: 'בוקר ההתארגנות ללא לינה', hours: `${PREP_START}–${PREP_END} ביום ההתארגנות`, capacity: `עד ${MAX_DAY_PARTICIPANTS} משתתפים כולל הכלה, מלוות ואנשי מקצוע` },
  bride_night_day: { id: 'bride_night_day', title: 'לילה לפני + יום כלה', description: 'לינה ערב קודם ובוקר ההתארגנות', hours: `הגעה ${NIGHT_BEFORE_CHECK_IN} ביום שלפני · יציאה ${PREP_END} ביום האירוע`, capacity: `עד ${MAX_ADULTS} ללינה · עד ${MAX_DAY_PARTICIPANTS} משתתפים ביום כולל הכלה ואנשי מקצוע` },
  wedding_night: { id: 'wedding_night', title: 'ליל כלולות', description: 'לילה זוגי ביום החתונה', hours: `כניסה מ־${WEDDING_NIGHT_CHECK_IN} ביום החתונה (הסוויטה שמורה לכם מהשעה הזו גם אם תגיעו מאוחר יותר) · יציאה למחרת עד ${WEDDING_NIGHT_CHECK_OUT}`, capacity: 'לינה לזוג' },
  bride_day_wedding_night: { id: 'bride_day_wedding_night', title: 'יום התארגנות + ליל כלולות', description: 'התארגנות ביום החתונה וחזרה ללינה אחרי האירוע, לילה אחד', hours: `הגעה ${PREP_START} ביום החתונה · יציאה עד ${WEDDING_NIGHT_CHECK_OUT} למחרת החתונה`, capacity: `עד ${MAX_ADULTS} ללינה · עד ${MAX_DAY_PARTICIPANTS} משתתפים ביום כולל הכלה ואנשי מקצוע` },
  bride_combined: { id: 'bride_combined', title: 'המסלול המשולב', description: 'לילה לפני החתונה, יום התארגנות וליל כלולות, שני לילות. כולל ארוחת בוקר זכרונית ביום ההתארגנות', hours: `הגעה ${COMBINED_CHECK_IN} ביום שלפני החתונה · יציאה עד ${WEDDING_NIGHT_CHECK_OUT} למחרת החתונה`, capacity: `עד ${MAX_ADULTS} ללינה · עד ${MAX_DAY_PARTICIPANTS} משתתפים ביום כולל הכלה ואנשי מקצוע` },
  // A wedding on a Friday or a holiday eve: the night before is part of the package (shared/rules.js, fridayRules).
  bride_friday: { id: 'bride_friday', title: 'לילה לפני + התארגנות בשישי', description: 'לחתונה ביום שישי או בערב חג: לינה בלילה שלפני ובוקר ההתארגנות', hours: `הגעה ${NIGHT_BEFORE_CHECK_IN} ביום שלפני · יציאה ${FRIDAY_CHECK_OUT} ביום החתונה`, capacity: `עד ${MAX_ADULTS} ללינה · עד ${MAX_DAY_PARTICIPANTS} משתתפים ביום כולל הכלה ואנשי מקצוע` },
  bride_friday_wedding_night: { id: 'bride_friday_wedding_night', title: 'לילה לפני + התארגנות בשישי + ליל כלולות', description: 'לחתונה ביום שישי או בערב חג: הלילה שלפני, ההתארגנות וליל הכלולות, שני לילות', hours: `הגעה ${COMBINED_CHECK_IN} ביום שלפני החתונה · יציאה עד ${WEDDING_NIGHT_CHECK_OUT} למחרת החתונה`, capacity: `עד ${MAX_ADULTS} ללינה · עד ${MAX_DAY_PARTICIPANTS} משתתפים ביום כולל הכלה ואנשי מקצוע` },
};
const shekels = (n: number) => `${n.toLocaleString('he-IL')} ₪`;
/**
 * The couple-stay price note, from the live prices. The base prices are the regular price, not a
 * "from" price: dated prices (December, for one) can be lower, so the exact price is the form's.
 */
export const couplePriceNote = (p: PriceList) =>
  `מחיר רגיל: ${shekels(p.base.perNight)} ללילה א׳–ד׳ · ${shekels(p.base.weekendPerNight)} ללילה ה׳–ש׳ · אורח שלישי: תוספת ${p.base.thirdGuestPercent}%. המחיר המדויק מחושב לפי התאריכים בטופס.`;
export const PRICE_NOTE = 'זוהי הערכת מחיר עבור האירוח שבחרתם, בהתאם לתאריכים ולמספר האורחים. המחיר הסופי נקבע באישור ההזמנה, וההזמנה כפופה לאישור זמינות.';
export const CANCELLATION_POLICY = 'אין צורך במקדמה; התשלום בתחילת האירוח. ביטול 30 ימים או יותר לפני יום תחילת האירוח: ללא חיוב. ביטול כשנותרו בין 15 ל־29 ימים: 25% ממחיר ההזמנה. ביטול כשנותרו בין 8 ל־14 ימים: 50% ממחיר ההזמנה. ביטול 7 ימים או פחות לפני יום תחילת האירוח, או אי־הגעה: 100% ממחיר ההזמנה. לפי חוק הגנת הצרכן, ביטול תוך 14 ימים מאישור ההזמנה, כשנותרו לפחות 7 ימים שאינם ימי מנוחה עד ההגעה, כרוך בדמי ביטול של 5% ממחיר ההזמנה או 100 ₪, הנמוך מביניהם. הימים נספרים כימים קלנדריים עד יום תחילת האירוח, בשעון ישראל; בחבילות עם לילה לפני — עד יום הלילה הראשון. שינוי מועד אחד ללא דמי שינוי בהודעה של לפחות 14 ימים, בכפוף לזמינות ולהפרש מחיר. אם התאריך הוזמן מחדש באותו מחיר, יוחזרו דמי הביטול שנגבו. אם המארחים מבטלים או איסור רשמי מונע את האירוח, יינתן החזר מלא או שינוי מועד לבחירת האורחים. זכויות ביטול והחזר לפי הדין, לרבות זכויות מיטיבות, גוברות על מדיניות זו. התאריך נשמר רק לאחר אישור מפורש של המארחים והאורחים, בדרך כלל ב־WhatsApp, הכולל מסלול, תאריך, מחיר ותנאי ביטול. ללא מקדמה אין פירושו פטור מדמי ביטול.';
