import { GENERATED_IMAGES } from './generatedImages';
import { Amenity, BridePackage, FaqItem, GalleryItem, LocalPlace } from '../types';
import { CANCELLATION_POLICY, STAY_PACKAGES } from './booking';
import { WHATSAPP_NUMBER } from '../../shared/contact.js';
import { WEDDING_NIGHT_CHECK_IN, WEDDING_NIGHT_CHECK_OUT } from '../../shared/rules.js';

export const BRAND_DATA = {
  name: 'שורשים',
  subtitle: 'בית בוטיק לאירוח למבוגרים בלב זכרון יעקב',
  tagline: 'מקום להתחבר אליו',
  address: 'משק פויזנר, המייסדים 71, זכרון יעקב',
  locationDetails: 'כמה בתים מהמדרחוב, מבתי הקפה, המסעדות, הפאבים, הגלידריות ובית הכנסת',
  phone: '0515006613',
  phoneFormatted: '051-500-6613',
  whatsappNumber: WHATSAPP_NUMBER,
  instagram: 'https://instagram.com/shorashim.zichron',
  size: 'כ־80 מ״ר',
  capacity: 'אירוח בוטיק למבוגרים בלבד | לזוגות או לעד שלושה אורחים',
  checkIn: '15:00',
  checkOut: '11:00',
};

export const IMAGES = GENERATED_IMAGES;

export const FAMILY_GALLERY_ITEMS: GalleryItem[] = [
  { id: 'family-archive', image: IMAGES.archive_family, title: 'מהאלבום המשפחתי', description: 'רגע משפחתי בחצר, מתוך ארכיון משפחת פויזנר', category: 'details', categoryLabel: 'הסיפור המשפחתי' },
  { id: 'family-horses', image: IMAGES.archive_horses, title: 'שורשים באדמה', description: 'אנשים וסוסים בשדה, מתוך הארכיון המשפחתי', category: 'details', categoryLabel: 'הסיפור המשפחתי' },
  { id: 'family-harvest', image: IMAGES.archive_field, title: 'העבודה של פעם', description: 'עבודה משותפת בשדה, מתוך ארכיון משפחת פויזנר', category: 'details', categoryLabel: 'הסיפור המשפחתי' },
  { id: 'family-yossi', image: IMAGES.yossi_field, title: 'יוסי בשדה', description: 'אבא שלנו, יוסי, בין הערוגות במשק', category: 'details', categoryLabel: 'הסיפור המשפחתי' },
  { id: 'family-siblings', image: IMAGES.family_field, title: 'שרי ויואב במשק', description: 'עוד רגע יחד, באדמה שגדלנו עליה', category: 'details', categoryLabel: 'הסיפור המשפחתי' },
  { id: 'family-together', image: IMAGES.family_gathering, title: 'ביחד, בבית', description: 'המשפחה שלנו סביב העוגה: ״חקלאי זה גזע״', category: 'details', categoryLabel: 'הסיפור המשפחתי' },
];

export const AMENITIES: Amenity[] = [
  { id: '1', name: 'חדר שינה נפרד', category: 'comfort', icon: 'BedDouble', description: 'מיטה מרווחת, מזרן איכותי, מצעי כותנה טבעיים ומיזוג אוויר נפרד' },
  { id: '2', name: 'מטבח מלא ומאובזר', category: 'kitchen', icon: 'UtensilsCrossed', description: 'אי רחב לישיבה ולאכילה, מקרר גדול, תנור, כיריים וכלי בישול' },
  { id: '3', name: 'מרפסת גג פרטית', category: 'outdoor', icon: 'Sun', description: 'פינת ישיבה אינטימית וערסל מול צמרות העצים, באוויר הפתוח' },
  { id: '4', name: 'חצר ירוקה ופוטוגנית', category: 'outdoor', icon: 'Trees', description: 'חצר מוקפת עצי פיקוס עתיקים, עם פינות ישיבה באווירה פסטורלית' },
  { id: '5', name: 'חדר רחצה מוקפד', category: 'comfort', icon: 'Bath', description: 'מקלחון מרווח עם ראש גשם, מגבות עבות, חלוקי רחצה ומוצרי טיפוח' },
  { id: '6', name: 'מכונת קפה איכותית', category: 'kitchen', icon: 'Coffee', description: 'פולי קפה מובחרים, חלב טרי ופינוקים חמים' },
  { id: '7', name: 'אינטרנט אלחוטי מהיר', category: 'general', icon: 'Wifi', description: 'חיבור Wi-Fi יציב וחופשי בכל הסוויטה והחצר' },
  { id: '8', name: 'חניה פרטית צמודה', category: 'general', icon: 'Car', description: 'מקום חניה שמור לאורחים במתחם המשק' },
  { id: '9', name: 'מסך טלוויזיה חכם', category: 'comfort', icon: 'Tv', description: 'מסך שטוח וחיבור לסטרימינג ברגעי מנוחה' },
  { id: '10', name: 'אירוח מבוגרים בלבד', category: 'general', icon: 'Sparkles', description: 'אווירה שלווה לזוגות או לעד שלושה מבוגרים' },
  { id: '11', name: 'גישה לבית ולגג', category: 'general', icon: 'Accessibility', description: 'הבית במפלס הקרקע; הגג במדרגות. לבירור התאמות, מדרגות וספי כניסה פנו למארחים לפני ההזמנה.' },
  { id: '12', name: 'אורח שלישי אפשרי', category: 'comfort', icon: 'Sofa', description: 'ספה נפתחת ונוחה בסלון הצימר' },
];

export const BRIDE_PACKAGES: BridePackage[] = [
  {
    id: 'bride_day',
    title: 'יום כלה — התארגנות בשורשים',
    subtitle: 'מרחב שליו, מעוצב ומואר המותאם במיוחד לשעות ההתארגנות שלפני החופה',
    description: STAY_PACKAGES.bride_day.hours + ' · ' + STAY_PACKAGES.bride_day.capacity,
    recommendedFor: 'כלות המעוניינות בבוקר חתונה נינוח, מואר ומלא סטייל לצילומים ולהתארגנות',
    highlights: [
      'מרחב מרווח עם אור טבעי לצילומי בוקר ולהתארגנות',
      'מראות באורך מלא, שקעים נוחים ופינות ייעודיות לעיצוב שיער ולאיפור',
      'חצר ירוקה, קירות אבן ומרפסת גג לצילומים ביום החתונה',
      'אווירה רגועה ואינטימית ללא הפרעות, בלב זכרון יעקב ההיסטורית',
      'מקום חניה לרכב הכלה בתוך המשק, וחניון ציבורי ברחוב יעבץ לרכבי המלוות',
    ],
  },
  {
    id: 'bride_night_day',
    title: 'חבילת כלה מלאה — לילה לפני + יום ההתארגנות',
    subtitle: 'להגיע ערב קודם, לישון טוב ולהתעורר בנחת בבוקר החתונה',
    badge: 'החוויה השלמה',
    description: STAY_PACKAGES.bride_night_day.hours + ' · ' + STAY_PACKAGES.bride_night_day.capacity,
    recommendedFor: 'כלה שרוצה להסיר לחצים, לבלות לילה שקט עם מלווה ולהתחיל את הבוקר בלי נסיעות',
    highlights: [
      'כל היתרונות של חבילת יום הכלה',
      'לינה שקטה ומרגיעה במיטת קינג מרווחת עם מצעי כותנה מפנקים',
      'ערב אינטימי של שקט, שיחה ויין עם אמא, אחות או חברה קרובה',
      'התעוררות טבעית ללא פקקים וללא לחץ של נסיעות בבוקר החתונה',
      'מרפסת גג פרטית לקפה ראשון של בוקר מול נוף צמרות העצים',
    ],
  },
  {
    id: 'wedding_night',
    title: 'ליל כלולות — הנחיתה המושלמת',
    subtitle: 'לסיים את ערב החתונה במקום שקט, אינטימי ורומנטי במיוחד',
    description: `כניסה מ־${WEDDING_NIGHT_CHECK_IN} ביום החתונה, והסוויטה שמורה לכם גם אם תגיעו מאוחר יותר | יציאה מאוחרת ב־${WEDDING_NIGHT_CHECK_OUT} למחרת. זוגי בלבד.`,
    recommendedFor: 'זוגות טריים שרוצים לסיים את יום החתונה במרחב פרטי, שקט ואיכותי',
    highlights: [
      'שובר לארוחת בוקר זכרונית',
      'מקלחת מרווחת ומפנקת עם חלוקי רחצה רכים וסבונים טבעיים',
      `יציאה מאוחרת ב־${WEDDING_NIGHT_CHECK_OUT} שמאפשרת לישון עד מאוחר ולקום בנחת`,
      'בוקר רגוע בחצר ההיסטורית של זכרון יעקב',
    ],
  },
];

export const GALLERY_ITEMS: GalleryItem[] = [
  { id: 'bedroom', title: 'חדר השינה', category: 'house', categoryLabel: 'הבית', image: IMAGES.bedroom_linen, description: 'מיטה זוגית, מצעים לבנים ואור טבעי' },
  { id: 'living', title: 'הסלון', category: 'house', categoryLabel: 'הבית', image: IMAGES.living_room, description: 'ספה בהירה, שולחן עץ וסלים קלועים באור טבעי' },
  { id: 'guest-seating', title: 'פינת האורחים', category: 'house', categoryLabel: 'הבית', image: IMAGES.guest_seating, description: 'ספה בהירה, מראה גבוהה וטלפון חוגה ישן בפינת האורחים' },
  { id: 'full-length-mirror', title: 'המראה בסוויטה', category: 'house', categoryLabel: 'הבית', image: IMAGES.full_length_mirror, description: 'מראה במסגרת עץ לצד עציץ ירוק' },
  { id: 'balcony', title: 'המבט מהמרפסת', category: 'courtyard', categoryLabel: 'החצר והגג', image: IMAGES.balcony_view, description: 'מאה ועשרים שנה, ממש מול המרפסת — בית האבן הישן בצל הפיקוס' },
  { id: 'kitchen-stone-detail', title: 'קיר האבן במטבח', category: 'house', categoryLabel: 'הבית', image: IMAGES.kitchen_east_daylight, description: 'אי המטבח עם הכיריים על רקע קיר האבן' },
  { id: 'bathroom', title: 'חדר הרחצה', category: 'house', categoryLabel: 'הבית', image: IMAGES.rain_shower, description: 'מקלחון גשם עם דלתות זכוכית ואור שמש' },
  { id: 'bride', title: 'כלה בשורשים', category: 'bride', categoryLabel: 'התארגנות כלה', image: IMAGES.bride_dress, description: 'שמלת כלה בחדר השינה' },
  { id: 'ficus-window', title: 'הפיקוס מבעד לחלון', category: 'details', categoryLabel: 'פרטים', image: IMAGES.ficus_window, description: 'עץ הפיקוס נשקף מבעד לחלון, לצד עציץ על אדן החלון' },
  { id: '3', title: 'יין וגבינות מקומיים', category: 'details', categoryLabel: 'תמונת אווירה', image: IMAGES.wine_cheese, description: 'בקבוק יין מקומי, כוסות ומגש גבינות' },
  { id: '6', title: 'העבר על הקיר. החיים ממשיכים לפרוח.', category: 'details', categoryLabel: 'פרטים', image: IMAGES.flowers_wall, description: 'פרחים לבנים מול קיר תמונות המשפחה' },
  { id: '7', title: 'חומרים מתקופות שונות. סיפור אחד.', category: 'details', categoryLabel: 'פרטים', image: IMAGES.corridor_shutter, description: 'מסדרון עם קיר אבן, תמונות משפחה ותריס ירוק' },
  { id: 'ficus-swings-daylight', title: 'הנדנדות בכניסה', category: 'courtyard', categoryLabel: 'חצר הבית', image: IMAGES.ficus_swings_daylight, description: 'שתי נדנדות קלועות בצל עץ הפיקוס באור יום' },
];

export const LOCAL_PLACES: LocalPlace[] = [
  { id: 'zygo', name: 'קפה זיגו', category: 'coffee', categoryLabel: 'קפה ובוקר', description: 'קפה, מאפייה ומטבח מקומי בגבעת זמארין.', recommendationBy: 'שרי', tip: '', distance: '' },
  { id: 'zamarina', name: 'זמארינה', category: 'coffee', categoryLabel: 'קפה ובוקר', description: 'קפה ומאפים של הנדלר בחצר זיגו בגבעת זמארין.', recommendationBy: 'שרי', tip: '', distance: '' },
  {
    "id": "manuella",
    "name": "מנואלה",
    "category": "food",
    "categoryLabel": "אוכל ובילוי",
    "description": "מסעדה איטלקית במבנה היסטורי במדרחוב — פסטות, פיצות ואווירה נעימה.",
    "recommendationBy": "שרי",
    "tip": "",
    "distance": ""
  },
  {
    "id": "uma",
    "name": "אומה — בר וסושי",
    "category": "food",
    "categoryLabel": "אוכל ובילוי",
    "description": "סושי, אוכל אסייתי וקוקטיילים במבנה לשימור ברחוב הנדיב. לערב זוגי בבר או בחצר.",
    "recommendationBy": "שרי",
    "tip": "",
    "distance": ""
  },
  {
    "id": "hobbit",
    "name": "ההוביט",
    "category": "wine",
    "categoryLabel": "בילוי בערב",
    "description": "הפאב הוותיק במדרחוב — בירות, ויסקי ואוכל באווירה מקומית.",
    "recommendationBy": "שרי",
    "tip": "",
    "distance": ""
  },
  {
    "id": "luma",
    "name": "לומא",
    "category": "coffee",
    "categoryLabel": "קפה ובוקר",
    "description": "קפה, חליטות וכריכי מחמצת במדרחוב. עצירה נעימה לקפה ולמשהו טעים.",
    "recommendationBy": "שרי",
    "tip": "",
    "distance": ""
  },
  {
    "id": "simcha",
    "name": "שמחה בר יין",
    "category": "wine",
    "categoryLabel": "יין ובילוי",
    "description": "בר יין ברחוב הנדיב, עם מבחר יינות ואוכל לצד הכוס. לערב נינוח במרכז המושבה.",
    "recommendationBy": "שרי",
    "tip": "",
    "distance": ""
  }
];

export const FAQ_ITEMS: FaqItem[] = [
  {
    question: 'למי מתאים האירוח בשורשים?',
    answer: 'שורשים מיועד למבוגרים בלבד, לזוגות המחפשים חופשה שלווה ואינטימית, לכלות ולמלוות ביום ההתארגנות, או לעד שלושה מבוגרים. המתחם אינו מתאים לילדים, למסיבות או לאירועים רבי משתתפים, מתוך כוונה לשמור על שקט מוחלט ושלוות נפש.',
  },
  {
    question: 'מה כוללת חבילת התארגנות כלה?',
    answer: `${STAY_PACKAGES.bride_day.hours}. ${STAY_PACKAGES.bride_day.capacity}. כולל מרחב להתארגנות, חצר וגג לצילום. במסלול לילה לפני (${STAY_PACKAGES.bride_night_day.hours}) יכולים ללון עד שלושה אורחים.`,
  },
  {
    question: 'חתונה ביום שישי או בערב חג?',
    answer: `בחתונה ביום שישי או בערב חג הלינה בלילה שלפני היא חלק מהמסלול, ואין מסלול של יום התארגנות בלבד. ${STAY_PACKAGES.bride_friday.title}: ${STAY_PACKAGES.bride_friday.hours}. ${STAY_PACKAGES.bride_friday_wedding_night.title}: ${STAY_PACKAGES.bride_friday_wedding_night.hours}.`,
  },
  {
    question: 'מהם זמני הכניסה והיציאה באירוח רגיל?',
    answer: 'הכניסה היא החל מהשעה 15:00, והיציאה היא עד השעה 11:00. בימי שישי ושבת אפשר לבקש עזיבה מאוחרת יותר בתיאום מראש, בכפוף להגעת האורחים הבאים.',
  },
  {
    question: 'האם יש חניה מסודרת?',
    answer: 'יש מקום חניה פרטי אחד להזמנה, בתוך מתחם המשק. רכבים נוספים, למשל של המלוות או של ספקים ביום החתונה, חונים ברחוב או בחניון הציבורי ברחוב יעבץ.',
  },
  {
    question: 'מה המרחק מהמדרחוב וממסעדות?',
    answer: 'הצימר ממוקם בתוך משק פויזנר ברחוב המייסדים 71, במרחק של כ־80 מטרים בלבד (כדקת הליכה רגלית) מתחילת מדרחוב המייסדים. כל בתי הקפה, המסעדות, הגלידריות והיקבים נמצאים במרחק פסיעות בודדות ללא צורך בהנעת הרכב.',
  },
  {
    question: 'מה כולל המטבח בצימר?',
    answer: 'המטבח מלא ומצויד היטב: מקרר גדול, תנור אפייה, כיריים, מיקרוגל, קומקום חשמלי, מכונת קפה עם פולי קפה איכותיים, מבחר כלי בישול, סכו״ם, כוסות יין וצלחות, ואי רחב ונוח לארוחות.',
  },
  {
    question: 'האם ניתן להביא בעלי חיים?',
    answer: 'כדי לשמור על הניקיון ולהתחשב באורחים עם אלרגיות, לא ניתן להביא חיות מחמד.',
  },
  {
    question: 'מהי מדיניות הביטולים?',
    answer: CANCELLATION_POLICY,
  },
];



