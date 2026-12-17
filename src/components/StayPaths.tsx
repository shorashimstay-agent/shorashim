import Picture from './Picture';
import { MAX_DAY_PARTICIPANTS } from '../lib/stay';
import { IMAGES } from '../data/shorashimData';
export default function StayPaths({ onSelectCouple }: { onSelectCouple: () => void }) {
  return <section id="stay-paths" tabIndex={-1} className="stay-paths">
    <div className="max-w-7xl mx-auto px-6 sm:px-10">
      <p className="section-eyebrow">שתי דרכים להתארח. מקום אחד להרגיש בו בבית.</p>
      <h2 className="font-serif text-3xl sm:text-5xl mb-7">איך תרצו להתארח?</h2>
      <div className="grid md:grid-cols-2 gap-6 sm:gap-8">
        <article className="stay-path">
          <Picture image={IMAGES.living_room} alt="הסלון בשורשים עם ספה בהירה, שולחן עץ וסלים קלועים על הקיר" className="w-full aspect-[16/9] object-cover" />
          <div className="p-5 sm:p-7"><h3 className="font-serif text-2xl sm:text-3xl mb-2">חופשה זוגית</h3><p>אירוח זוגי באווירה שקטה ואינטימית, בלב המושבה בזכרון יעקב. מקום להאט, ליהנות מזמן יחד ולגלות את הטעמים והאווירה של המושבה.</p><p className="mt-3">לילה או יותר בסוויטה פרטית, עם מטבח מלא וחצר. לזוג או לעד שלושה מבוגרים.</p><p className="stay-meta">כניסה 15:00 · יציאה 11:00</p><button type="button" className="primary-action mt-4" onClick={onSelectCouple}>בירור זמינות לחופשה</button></div>
        </article>
        <article className="stay-path">
          <Picture image={IMAGES.bride_dress} alt="שמלת כלה תלויה בחדר השינה בשורשים" className="w-full aspect-[16/9] object-cover" />
          <div className="p-5 sm:p-7"><h3 className="font-serif text-2xl sm:text-3xl mb-2">כלה בשורשים</h3><p>מסלולי התארגנות ולינה סביב החתונה, כולל אפשרות ללילה לפני החתונה ולילה אחרי.</p><p className="stay-meta">עד {MAX_DAY_PARTICIPANTS} משתתפים בהתארגנות, כולל הכלה ואנשי המקצוע</p><a href="/bride/" className="secondary-action mt-4">השוואת מסלולי כלה</a></div>
        </article>
      </div>
    </div>
  </section>;
}
