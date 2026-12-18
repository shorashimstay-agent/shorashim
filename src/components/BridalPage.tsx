import Picture from './Picture';
import GallerySection from './GallerySection';
import type { GalleryItem } from '../types';
import { IMAGES } from '../data/shorashimData';
import BookingSection from './BookingSection';
import type { StayType } from '../data/booking';
import { COMBINED_CHECK_IN, FRIDAY_CHECK_OUT, MAX_ADULTS, MAX_DAY_PARTICIPANTS, NIGHT_BEFORE_CHECK_IN, PREP_END, PREP_START, WEDDING_NIGHT_CHECK_OUT } from '../lib/stay';

const bridalPhotos: GalleryItem[] = [
  { id: 'living-room', image: IMAGES.living_room, title: 'הסלון', description: 'ספה בהירה, שולחן עץ וסלים קלועים', category: 'house', categoryLabel: 'הבית' },
  { id: 'kitchen-east', image: IMAGES.kitchen_east_daylight, title: 'המטבח באור יום', description: 'אי המטבח והכיריים מול קיר האבן ותמונות המשפחה', category: 'house', categoryLabel: 'הבית' },
  { id: 'shower', image: IMAGES.bridal_shower, title: 'מקלחת גשם', description: 'מים זורמים מראש המקלחת באור טבעי', category: 'house', categoryLabel: 'הבית' },
  { id: 'robes', image: IMAGES.bridal_robes, title: 'חלוקי הרחצה', description: 'שני חלוקים לבנים על מתלה עץ לצד המיטה', category: 'house', categoryLabel: 'הבית' },
  { id: 'sink', image: IMAGES.bridal_sink, title: 'משוקת של פעם לכיור של היום', description: 'כיור אבן בצורת שוקת מתחת לחלון', category: 'house', categoryLabel: 'הבית' },
  { id: 'ficus-swings-daylight', image: IMAGES.ficus_swings_daylight, title: 'הנדנדות בכניסה', description: 'שתי נדנדות קלועות בצל עץ הפיקוס באור יום', category: 'courtyard', categoryLabel: 'חצר הבית' },
];

export default function BridalPage({ stayType, onStayTypeChange }: { stayType: StayType; onStayTypeChange: (type: StayType) => void }) {
  return <>
    <section id="bride" className="bridal-page-hero">
      <div className="bridal-hero-copy"><a className="bridal-back" href="/">שורשים · חזרה לחופשה בשורשים ←</a><p className="section-eyebrow">התארגנות כלה בזכרון יעקב</p><h1 className="font-serif">לפני שהכול מתחיל,<br /><em>רגע שהוא שלך.</em></h1><p className="bridal-lead">בוקר החתונה שלך, בבית עם אור, אופי ומקום לאנשים הקרובים אלייך.</p><p>בין קירות עם סיפור, חצר ירוקה ופינות שמצטלמות יפה, שורשים מזמין אותך להתחיל את היום בקצב שלך. להתארגן, להתרגש, לשתות קפה ולהיות יחד, לפני שיוצאים לחגוג.</p></div>
      <div className="bridal-hero-photo"><Picture image={IMAGES.bride_dress} alt="שמלת כלה תלויה בחדר השינה המואר בשורשים" className="w-full h-full object-cover" priority sizes="(max-width: 767px) 100vw, 50vw" /></div>
    </section>

    <section className="bridal-editorial-section"><div className="bridal-editorial-heading"><p className="section-eyebrow">להתחיל בנחת</p><h2 className="font-serif">לא עוד תחנה בדרך לחתונה.<br />מקום להיות בו.</h2><p>ביום מלא התרגשות, נעים לדעת איפה מתחיל הבוקר. הבית, המטבח והחצר מאפשרים לך ולאנשים שאיתך להתכנס במקום אחד, להתכונן וליהנות גם מהרגעים שבין ההכנות.</p></div><div className="bridal-benefits"><article><span>01</span><h3>אור ורקע לצילומים</h3><p>חדר השינה, קירות האבן, תמונות המשפחה והחצר מוסיפים אופי לתמונות של היום שלך.</p></article><article><span>02</span><h3>האנשים שלך, איתך</h3><p>מקום להתארגנות של עד {MAX_DAY_PARTICIPANTS} משתתפים בסך הכול, כולל אותך, המלוות ואנשי המקצוע.</p></article><article><span>03</span><h3>בית בתוך המושבה</h3><p>בלב זכרון יעקב, עם מטבח מאובזר, חצר ומרפסת גג, בתוך המשק המשפחתי.</p></article></div></section>

    <section className="bridal-photo-story"><figure><Picture image={IMAGES.kitchen_daylight} alt="המטבח באור יום, עם אי ישיבה, קיר אבן ותמונות משפחתיות" className="w-full h-auto" sizes="(max-width: 767px) 100vw, 55vw" /><figcaption>קפה קטן. נשימה עמוקה. האנשים שלך.</figcaption></figure><div><p className="section-eyebrow">היופי נמצא גם בין הרגעים</p><h2 className="font-serif">להרגיש בבית,<br />גם ביום הכי מיוחד.</h2><p>יש את רגע לבישת השמלה, ויש את כל מה שסביבו. שיחה ליד האי במטבח, מבט במראה, תמונה בחצר וחיבוק לפני היציאה. הבית של שורשים נותן מקום גם לרגעים האלה.</p><p>ביום ההתארגנות מוגשת ארוחת בוקר זכרונית.</p></div></section>

    <section className="bridal-route-intro"><p className="section-eyebrow">לפי היום שאת מתכננת</p><h2 className="font-serif">מסלולי התארגנות ולינה</h2><p>יום התארגנות בלבד, לילה לפני כדי להתעורר כאן בבוקר החתונה, חזרה ללינה אחרי החתונה, או המסלול המשולב: לילה לפני, יום התארגנות וליל כלולות. בחרי מסלול ותאריך, והשאירי פרטים לתיאום אישי.</p></section>
    <BookingSection stayType={stayType === 'couple' ? 'bride_day' : stayType} onStayTypeChange={onStayTypeChange} />

    <div className="mx-auto max-w-[1200px] px-6 pb-8 sm:px-10">
      <GallerySection embedded galleryId="bridal" label="תמונות הסוויטה להתארגנות כלה" items={bridalPhotos} />
    </div>

    <section className="bridal-editorial-section bridal-practical"><h2 className="font-serif">כמה דברים שכדאי לדעת מראש</h2><div>
      <details><summary>כמה אנשים יכולים להיות איתי?</summary><p>עד {MAX_DAY_PARTICIPANTS} משתתפים בסך הכול בזמן ההתארגנות, כולל הכלה, המלוות ואנשי המקצוע. במסלולים עם לינה (לילה לפני + יום כלה, יום התארגנות + ליל כלולות, המסלול המשולב ומסלולי שישי וערב חג) אפשר לארח עד {MAX_ADULTS} מבוגרים ללינה.</p></details>
      <details><summary>מתי מגיעים ומתי יוצאים?</summary><p>יום התארגנות בלבד: {PREP_START}–{PREP_END}. במסלול לילה לפני ויום התארגנות: כניסה ב־{NIGHT_BEFORE_CHECK_IN} ביום שלפני ויציאה ב־{PREP_END} ביום האירוע. ביום התארגנות + ליל כלולות: כניסה ב־{PREP_START} ביום החתונה ויציאה עד {WEDDING_NIGHT_CHECK_OUT} למחרת החתונה. במסלול המשולב: כניסה ב־{COMBINED_CHECK_IN} ביום שלפני החתונה ויציאה עד {WEDDING_NIGHT_CHECK_OUT} למחרת החתונה, שני לילות. בחתונה ביום שישי או בערב חג הלינה בלילה שלפני היא חלק מהמסלול: כניסה ב־{NIGHT_BEFORE_CHECK_IN} ביום שלפני ויציאה ב־{FRIDAY_CHECK_OUT} ביום החתונה, או עם ליל כלולות, יציאה עד {WEDDING_NIGHT_CHECK_OUT} למחרת החתונה. בימים אלה אין מסלול של יום התארגנות בלבד.</p></details>
      <details><summary>אפשר גם לחזור אחרי החתונה?</summary><p>כן. במסלול יום התארגנות + ליל כלולות מגיעים ב־{PREP_START} ביום החתונה, מתארגנים וחוזרים ללינה אחרי האירוע, לילה אחד. היציאה עד {WEDDING_NIGHT_CHECK_OUT} למחרת החתונה. עד {MAX_ADULTS} מבוגרים ללינה ועד {MAX_DAY_PARTICIPANTS} משתתפים בהתארגנות. במסלול המשולב מגיעים כבר ב־{COMBINED_CHECK_IN} ביום שלפני החתונה, לנים שני לילות ויוצאים עד {WEDDING_NIGHT_CHECK_OUT} למחרת החתונה. אפשר לבחור את המסלולים בטופס ההזמנה.</p></details>
      <details><summary>מה לגבי גישה וחניה?</summary><p>הסוויטה במפלס הקרקע והעלייה לגג במדרגות. יש מקום חניה פרטי אחד בתוך המשק, ורכבים נוספים חונים בחניון הציבורי ברחוב יעבץ. לבירור התאמות גישה ולתיאום ההגעה, פנו למארחים לפני ההזמנה.</p></details>
      <details><summary>שליחת הפרטים מאשרת את ההזמנה?</summary><p>לא. זו בקשת הזמנה, וההזמנה כפופה לאישור זמינות. נחזור אליכם לאישור סופי ולתיאום האירוח.</p></details>
    </div></section>
  </>;
}
