#!/usr/bin/env python3
"""Builds the bride agreement's Google Doc template (apps-script/src/Agreement.js fills it).

  python3 apps-script/agreement_template.py --env staging [--folder FOLDER_ID]

Creates a private folder "הסכמי כלה" (unless --folder is given) and a new template Doc in it, as the
environment's script account (the token deploy.py uses), and records both IDs in that environment's
booking config under "agreement" (templateId, folderId). Run deploy.py afterwards so the script sees
them. Running it again makes a new template and switches the config to it; the old one stays in the
folder until it is deleted by hand.

The text is the owner's agreement word for word, except: the credit-card details block is gone, the
damages section has no card content, and the package section is one checkbox line per package
(owner decisions of 17-18.12.2026, docs/private/bride-agreement-plan.md). `[[name]]` are our fields;
`{{...}}` are SignWell's text tags, written in white in their own left-to-right paragraphs.
"""
import argparse
import json
import sys

from deploy import ENVS, local_file, save, session

DOCS = "https://docs.googleapis.com/v1/documents"
DRIVE = "https://www.googleapis.com/drive/v3/files"

# (kind, text). kind: title, h (heading), p (paragraph), box (a package line: its label in bold, then
# its text), tag (a SignWell tag: white, left to right), gap.
TEMPLATE = [
    ("title", "הסכם הזמנת סוויטה להתארגנות כלה וללינה"),
    ("p", "שורשים · משק פויזנר, המייסדים 71, זכרון יעקב · 051-5006613 · 55-857203-8"),
    ("h", "פרטי ההזמנה"),
    ("p", 'שם המזמין/ה: [[name]]    טלפון: [[phone]]'),
    ("p", "דוא״ל המזמין/ה: [[email]]"),
    ("p", "תאריך אישור ההזמנה: [[approved]]    תאריך החתונה: [[wedding]]"),
    ("p", 'מחיר כולל מע״מ ("התמורה"): [[price]] ₪'),
    ("p", 'כניסה ראשונה ("מועד הכניסה"): תאריך [[entry.date]] שעה [[entry.time]]'),
    ("p", 'יציאה סופית ("מועד היציאה"): תאריך [[exit.date]] שעה [[exit.time]]'),
    ("h", "תוספות והסכמות להזמנה"),
    ("p", "[[extras]]"),
    ("h", "מסלולי האירוח"),
    ("box", "[[box.wedding_night]] ליל כלולות|לינה זוגית לאחר החתונה עם שובר לארוחת בוקר זכרונית. הסוויטה זמינה מ־[[wedding_night.in]] ביום החתונה, ההגעה בפועל בתיאום מראש. יציאה עד [[wedding_night.out]] למחרת."),
    ("box", "[[box.bride_day]] התארגנות כלה|שימוש בסוויטה ביום החתונה בין [[bride_day.in]] ל־[[bride_day.out]], עם ארוחת בוקר זכרונית המוגשת במקום."),
    ("box", "[[box.bride_night_day]] לילה לפני ויום התארגנות|כניסה ב־[[bride_night_day.in]] ביום שלפני החתונה. לינה לעד שלושה מבוגרים, התארגנות עם ארוחת בוקר זכרונית ויציאה עד [[bride_night_day.out]] ביום החתונה."),
    ("box", "[[box.bride_day_wedding_night]] התארגנות וליל כלולות|כניסה ב־[[bride_day_wedding_night.in]] ביום החתונה, התארגנות עם ארוחת בוקר זכרונית ולינה זוגית בליל הכלולות, ויציאה עד [[bride_day_wedding_night.out]] למחרת. ניתן להשאיר ציוד בסוויטה בזמן האירוע. שעת החזרה בתיאום מראש."),
    ("box", "[[box.bride_combined]] המסלול המשולב|כניסה ב־[[bride_combined.in]] ביום שלפני החתונה ויציאה עד [[bride_combined.out]] ביום שלאחריה. הסוויטה עומדת לרשות המזמין/ה ברציפות לרבות לאורך כל יום החתונה. ניתן להשאיר ציוד בסוויטה בזמן האירוע. המסלול כולל לינה לעד שלושה מבוגרים בלילה הראשון, התארגנות עם ארוחת בוקר זכרונית ולינה זוגית בליל הכלולות. שעת החזרה בתיאום מראש."),
    ("box", "[[box.bride_friday]] התארגנות ביום שישי|כניסה ביום חמישי ב־[[bride_friday.in]]. לינה לעד שלושה מבוגרים, התארגנות עם ארוחת בוקר זכרונית ויציאה עד [[bride_friday.out]] ביום שישי."),
    ("box", "[[box.bride_friday_wedding_night]] התארגנות ביום שישי וליל כלולות|כניסה ביום חמישי ב־[[bride_friday_wedding_night.in]] ויציאה עד [[bride_friday_wedding_night.out]] ביום שבת. הסוויטה עומדת לרשות המזמין/ה ברציפות. לינה לעד שלושה מבוגרים בלילה הראשון, התארגנות עם ארוחת בוקר זכרונית ולינה זוגית בליל הכלולות."),
    ("p", "[[ext.line]]"),
    ("h", "תפוסה, שימוש וחניה"),
    ("p", "הסוויטה מיועדת להתארגנות וללינה לפי המסלול שנבחר, ולא למסיבות או לקבלת קהל. בזמן ההתארגנות מותרת שהייה של עד חמישה אנשים בו־זמנית, כולל הכלה, המלווים/ות והספקים. הגעה מוקדמת, יציאה מאוחרת או חריגה מהתפוסה מחייבות אישור מראש ותיאום בכתב של כל תוספת תשלום. להזמנה מוקצה מקום חניה אחד. הספקים יחנו ברחוב לפי הסדרי החניה או בחניון יעב״ץ הצמוד."),
    ("h", "אישור ההזמנה ותשלום"),
    ("p", "מועד האירוח יישמר לאחר ששני הצדדים אישרו בכתב את פרטי ההזמנה ואת תנאיה, ולאחר שהתקבלה מקדמה בסך 800 ש״ח בהעברה בנקאית. המקדמה תקוזז ממחיר האירוח הכולל. יתרת התשלום תשולם בהעברה בנקאית שבוע לפני מועד הכניסה."),
    ("p", "במקרה של ביטול יישלח למזמין/ה פירוט בכתב של דמי הביטול, ככל שחלים בהתאם לתנאי ההזמנה ובכפוף לדין. דמי הביטול יקוזזו מהסכומים שכבר שולמו, לרבות המקדמה, והיתרה תוחזר למזמין/ה. אם לא חלים דמי ביטול, יוחזר מלוא הסכום ששולם. אם הסכום ששולם נמוך מדמי הביטול החלים, ההפרש ייגבה מכוח הרשאה נפרדת ומפורשת שניתנה מראש, או באמצעות בקשת תשלום."),
    ("h", "אחריות לנזקים"),
    ("p", "המזמין/ה יישא/תישא בעלות הסבירה והמתועדת של תיקון או החלפה בשל נזק ישיר לסוויטה או לציוד שבה, שנגרם על ידו/ה או על ידי מי שהגיע מטעמו/ה, לרבות מלווים/ות, אורחים וספקים. האחריות כוללת גם את העלות הסבירה והמתועדת של ניקיון חריג שנדרש עקב שימוש בלתי סביר ושל החלפת מפתח או שלט שלא הוחזרו. לא ייגבה תשלום בגין בלאי סביר, ניקיון רגיל או נזק שהיה קיים לפני תחילת האירוח."),
    ("p", "הודעה על נזק או על הוצאה אחרת שניתן לחייב בגינה לפי סעיף זה תישלח למזמין/ה בכתב בתוך 7 ימי עסקים ממועד סיום האירוח. לפני כל חיוב יימסרו למזמין/ה בכתב פירוט המקרה, התיעוד התומך וסכום החיוב המבוקש. למזמין/ה יינתנו 5 ימי עסקים ממועד קבלת מלוא הפרטים להגיב. החיוב, ככל שיידרש, יבוצע רק לאחר שחלף המועד לתגובה ולאחר שנבחנה תגובת המזמין/ה, אם התקבלה."),
    ("p", "אם לא נשלחה הודעה בתוך 7 ימי עסקים ממועד סיום האירוח, לא יבוצע חיוב מכוח סעיף זה."),
    ("h", "ביטול ושינוי מועד"),
    ("p", "דמי הביטול מחושבים מהמחיר הכולל לפי הזמן שנותר ממועד מסירת הודעת הביטול ועד מועד הכניסה:"),
    ("p", "✓ 30 ימים קלנדריים טרם מועד הכניסה: ללא חיוב."),
    ("p", "✓ יותר מ־14 ופחות מ־30 ימים קלנדריים טרם מועד הכניסה: 25%."),
    ("p", "✓ יותר מ־7 ועד 14 ימים קלנדריים: 50%."),
    ("p", "✓ 7 ימים קלנדריים או פחות, או אי־הגעה: 100%."),
    ("p", "אפשר לבטל בטלפון או בדוא״ל הרשומים בהסכם, או בכל דרך הקבועה בדין. אפשר לבקש שינוי מועד אחד ללא דמי שינוי, לפחות 14 ימים קלנדריים מראש, בכפוף לזמינות ולאישור המחיר המעודכן בכתב. אם החתונה נדחתה אך הסוויטה עדיין זמינה במועד המקורי, יחולו תנאי השינוי והביטול הרגילים, אלא אם הוסכם אחרת בכתב."),
    ("p", "במקרה של כוח עליון (מלחמה, מגיפה, הוראה מחייבת של רשות מוסמכת מונעת את האירוח וכו') טרם מועד האירוח המונע שימוש בסוויטה ו/או אם שורשים מבטלת את ההזמנה, המזמין/ה יוכל/תוכל לבחור בהחזר מלא או במועד חלופי, בכפוף לזמינות."),
    ("h", "אישור ההסכם"),
    ("p", "שורשים והמזמין/ה מאשרים שקראו את ההסכם, הבינו את תנאיו והם מסכימים להם ולפרטי ההזמנה, לרבות מסלול האירוח שנבחר."),
    ("gap", ""),
    ("p", "חתימת שורשים: [[signature]]    תאריך: [[signature.date]]"),
    ("gap", ""),
    ("p", "חתימת המזמין/ה ([[name]]):"),
    ("tag", "{{signature:1:y}}"),
    ("p", "תאריך:"),
    ("tag", "{{date:1:y::::::y:dd/mm/yyyy}}"),
]


def build_requests():
    """The Docs API requests that write TEMPLATE into an empty document, in order."""
    text = ""
    spans = []  # (start, end, kind, bold_end)
    for kind, line in TEMPLATE:
        start = 1 + len(text)
        bold_end = None
        if kind == "box":
            label, body = line.split("|", 1)
            line = label + "\n" + body
            bold_end = start + len(label)
        text += line + "\n"
        spans.append((start, 1 + len(text), kind, bold_end))
    reqs = [{"insertText": {"location": {"index": 1}, "text": text}}]
    # The approval section and both signatures stay together on one page (no lone date line on a page).
    together_from = next(i for i, (kind, line) in enumerate(TEMPLATE) if kind == "h" and line == "אישור ההסכם")
    for n, (start, end, kind, bold_end) in enumerate(spans):
        ltr = kind == "tag"
        style = {"direction": "LEFT_TO_RIGHT" if ltr else "RIGHT_TO_LEFT", "alignment": "START", "spaceBelow": {"magnitude": 4, "unit": "PT"}}
        fields = "direction,alignment,spaceBelow"
        if n >= together_from:
            style.update({"keepWithNext": n < len(spans) - 1, "keepLinesTogether": True})
            fields += ",keepWithNext,keepLinesTogether"
        reqs.append({"updateParagraphStyle": {"range": {"startIndex": start, "endIndex": end}, "paragraphStyle": style, "fields": fields}})
        style = {"weightedFontFamily": {"fontFamily": "Arial"}, "fontSize": {"magnitude": 10.5, "unit": "PT"}}
        fields = "weightedFontFamily,fontSize"
        if kind == "title":
            style["fontSize"] = {"magnitude": 16, "unit": "PT"}
            style["bold"] = True
            fields += ",bold"
        elif kind == "h":
            style["fontSize"] = {"magnitude": 12, "unit": "PT"}
            style["bold"] = True
            fields += ",bold"
        elif kind == "tag":
            style["foregroundColor"] = {"color": {"rgbColor": {"red": 1, "green": 1, "blue": 1}}}
            style["fontSize"] = {"magnitude": 14, "unit": "PT"}
            fields += ",foregroundColor"
        if end - 1 > start:
            reqs.append({"updateTextStyle": {"range": {"startIndex": start, "endIndex": end - 1}, "textStyle": style, "fields": fields}})
        if bold_end:
            reqs.append({"updateTextStyle": {"range": {"startIndex": start, "endIndex": bold_end}, "textStyle": {"bold": True}, "fields": "bold"}})
    return reqs


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--env", required=True, choices=list(ENVS))
    ap.add_argument("--folder", help="an existing private folder for the template and the agreements")
    args = ap.parse_args()
    config_path = local_file(ENVS[args.env]["config"])
    cfg = json.loads(config_path.read_text())
    s = session(args.env)
    agreement = dict(cfg.get("agreement") or {})
    folder = args.folder or agreement.get("folderId")
    if not folder:
        r = s.post(DRIVE, json={"name": "הסכמי כלה" + (" (staging)" if args.env == "staging" else ""), "mimeType": "application/vnd.google-apps.folder"})
        if not r.ok:
            sys.exit(f"folder: {r.status_code} {r.text[:300]}")
        folder = r.json()["id"]
    r = s.post(DRIVE, json={"name": "תבנית הסכם כלה", "mimeType": "application/vnd.google-apps.document", "parents": [folder]})
    if not r.ok:
        sys.exit(f"template: {r.status_code} {r.text[:300]}")
    doc = r.json()["id"]
    r = s.post(f"{DOCS}/{doc}:batchUpdate", json={"requests": build_requests()})
    if not r.ok:
        sys.exit(f"write: {r.status_code} {r.text[:500]}")
    agreement.update({"templateId": doc, "folderId": folder})
    cfg["agreement"] = agreement
    save(config_path, cfg)
    print(f"{args.env}: template {doc} in folder {folder}; recorded in the booking config. Run deploy.py so the script sees it.")


if __name__ == "__main__":
    main()
