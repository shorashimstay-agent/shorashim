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
`{{...}}` is SignWell's signature tag, written in white in its own left-to-right paragraph inside the
signature table.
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
    ("p", "שנערך ונחתם ביום [[signature.date]]"),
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
]

# The approval and the signatures: one table, so it never splits across pages. Its first row (merged)
# holds the approval; then one column per signee, the same for both: who signs, the signature above a
# horizontal line, and the signer's name under it, with an empty narrow column between them so each
# has its own line. Nested in a right-to-left cell, the columns run right to left: Shorashim is column
# 0, on the right, and the guest column 2, on the left. The guest's signature cell holds SignWell's tag, white and left to right; Shorashim's
# holds [[signature]], which Agreement.js fills with the signature name in the handwriting font.
APPROVAL = ("אישור ההסכם", "שורשים והמזמין/ה מאשרים שקראו את ההסכם, הבינו את תנאיו והם מסכימים להם ולפרטי ההזמנה, לרבות מסלול האירוח שנבחר.")

SIGNATURE_TABLE = [
    ("head", ["שורשים", "", "המזמין/ה"]),
    ("sign", ["[[signature]]", "", "{{signature:1:y}}"]),
    ("name", ["[[signature.name]]", "", "[[name]]"]),
]
COLUMNS = 3
SIGNEE_COLUMNS = (0, 2)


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
    for start, end, kind, bold_end in spans:
        ltr = kind == "tag"
        style = {"direction": "LEFT_TO_RIGHT" if ltr else "RIGHT_TO_LEFT", "alignment": "START", "spaceBelow": {"magnitude": 4, "unit": "PT"}}
        fields = "direction,alignment,spaceBelow"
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


NONE = {"color": {"color": {"rgbColor": {"red": 1, "green": 1, "blue": 1}}}, "width": {"magnitude": 0, "unit": "PT"}, "dashStyle": "SOLID"}
LINE = {"color": {"color": {"rgbColor": {"red": 0, "green": 0, "blue": 0}}}, "width": {"magnitude": 1, "unit": "PT"}, "dashStyle": "SOLID"}


def _tables(document):
    """The outer table (the last table of the body) and the signee table nested in its one cell."""
    outer = next(el for el in reversed(document["body"]["content"]) if "table" in el)
    cell = outer["table"]["tableRows"][0]["tableCells"][0]
    inner = next((el for el in cell["content"] if "table" in el), None)
    return outer, cell, inner


def _no_borders(t_start, rows, columns, padding):
    return {"updateTableCellStyle": {"tableRange": {"tableCellLocation": {"tableStartLocation": {"index": t_start}, "rowIndex": 0, "columnIndex": 0}, "rowSpan": rows, "columnSpan": columns},
            "tableCellStyle": {"borderTop": NONE, "borderBottom": NONE, "borderLeft": NONE, "borderRight": NONE, "contentAlignment": "BOTTOM",
                               "paddingLeft": {"magnitude": padding, "unit": "PT"}, "paddingRight": {"magnitude": padding, "unit": "PT"}},
            "fields": "borderTop,borderBottom,borderLeft,borderRight,contentAlignment,paddingLeft,paddingRight"}}


def signee_requests(document):
    """Requests that fill and style the signee table (nested in the outer one)."""
    _, _, inner = _tables(document)
    t_start = inner["startIndex"]
    rows = inner["table"]["tableRows"]
    cells = []
    for r, (kind, texts) in enumerate(SIGNATURE_TABLE):
        for c, text in enumerate(texts):
            if text:
                cells.append((rows[r]["tableCells"][c]["content"][0]["startIndex"], kind, text))
    reqs = []
    # Text from the last cell back, so earlier indexes stay valid.
    for index, kind, text in sorted(cells, reverse=True):
        reqs.append({"insertText": {"location": {"index": index}, "text": text}})
        end = index + len(text)
        tag = text.startswith("{{")
        reqs.append({"updateParagraphStyle": {"range": {"startIndex": index, "endIndex": end + 1}, "paragraphStyle": {"direction": "LEFT_TO_RIGHT" if tag else "RIGHT_TO_LEFT", "alignment": "CENTER"}, "fields": "direction,alignment"}})
        style = {"weightedFontFamily": {"fontFamily": "Arial"}, "fontSize": {"magnitude": 11 if kind == "head" else 10.5, "unit": "PT"}, "bold": kind == "head"}
        fields = "weightedFontFamily,fontSize,bold"
        if tag:
            style["foregroundColor"] = {"color": {"rgbColor": {"red": 1, "green": 1, "blue": 1}}}
            style["fontSize"] = {"magnitude": 14, "unit": "PT"}
            fields += ",foregroundColor"
        reqs.append({"updateTextStyle": {"range": {"startIndex": index, "endIndex": end}, "textStyle": style, "fields": fields}})
    reqs.append(_no_borders(t_start, len(SIGNATURE_TABLE), COLUMNS, 4))
    # Each signee's own horizontal line: the bottom border of their signature cell.
    sign_row = next(r for r, (kind, _) in enumerate(SIGNATURE_TABLE) if kind == "sign")
    for c in SIGNEE_COLUMNS:
        reqs.append({"updateTableCellStyle": {"tableRange": {"tableCellLocation": {"tableStartLocation": {"index": t_start}, "rowIndex": sign_row, "columnIndex": c}, "rowSpan": 1, "columnSpan": 1},
                     "tableCellStyle": {"borderBottom": LINE}, "fields": "borderBottom"}})
    reqs.append({"updateTableRowStyle": {"tableStartLocation": {"index": t_start}, "rowIndices": [sign_row], "tableRowStyle": {"minRowHeight": {"magnitude": 56, "unit": "PT"}}, "fields": "minRowHeight"}})
    # Two equal signee columns, a narrow gap between them.
    for c, width in ((0, 195), (1, 60), (2, 195)):
        reqs.append({"updateTableColumnProperties": {"tableStartLocation": {"index": t_start}, "columnIndices": [c], "tableColumnProperties": {"widthType": "FIXED_WIDTH", "width": {"magnitude": width, "unit": "PT"}}, "fields": "widthType,width"}})
    return reqs


def write_template(batch, get):
    """Writes the template into an empty document: `batch(requests)` posts a batchUpdate, `get()`
    reads the document back (table cell indexes are known only after a table is inserted).

    The approval and the signatures sit in one borderless 1x1 table whose row may not overflow across
    pages, so the section never splits; the signee table is nested in that cell."""
    batch(build_requests())
    end = get()["body"]["content"][-1]["endIndex"] - 1
    batch([{"insertTable": {"rows": 1, "columns": 1, "location": {"index": end}}}])
    outer, cell, _ = _tables(get())
    at = cell["content"][0]["startIndex"]
    title, sentence = APPROVAL
    text = title + "\n" + sentence
    batch([
        {"insertText": {"location": {"index": at}, "text": text}},
        {"updateParagraphStyle": {"range": {"startIndex": at, "endIndex": at + len(text) + 1}, "paragraphStyle": {"direction": "RIGHT_TO_LEFT", "alignment": "START", "spaceBelow": {"magnitude": 4, "unit": "PT"}}, "fields": "direction,alignment,spaceBelow"}},
        {"updateTextStyle": {"range": {"startIndex": at, "endIndex": at + len(text)}, "textStyle": {"weightedFontFamily": {"fontFamily": "Arial"}, "fontSize": {"magnitude": 10.5, "unit": "PT"}}, "fields": "weightedFontFamily,fontSize"}},
        {"updateTextStyle": {"range": {"startIndex": at, "endIndex": at + len(title)}, "textStyle": {"bold": True, "fontSize": {"magnitude": 12, "unit": "PT"}}, "fields": "bold,fontSize"}},
        _no_borders(outer["startIndex"], 1, 1, 0),
        {"updateTableRowStyle": {"tableStartLocation": {"index": outer["startIndex"]}, "rowIndices": [0], "tableRowStyle": {"preventOverflow": True}, "fields": "preventOverflow"}},
    ])
    # The signee table, after the approval sentence inside the cell.
    _, cell, _ = _tables(get())
    last = cell["content"][-1]["endIndex"] - 1
    batch([{"insertTable": {"rows": len(SIGNATURE_TABLE), "columns": COLUMNS, "location": {"index": last}}}])
    batch(signee_requests(get()))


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
    def batch(requests):
        r = s.post(f"{DOCS}/{doc}:batchUpdate", json={"requests": requests})
        if not r.ok:
            sys.exit(f"write: {r.status_code} {r.text[:500]}")

    def get():
        r = s.get(f"{DOCS}/{doc}")
        if not r.ok:
            sys.exit(f"read: {r.status_code} {r.text[:300]}")
        return r.json()

    write_template(batch, get)
    agreement.update({"templateId": doc, "folderId": folder})
    cfg["agreement"] = agreement
    save(config_path, cfg)
    print(f"{args.env}: template {doc} in folder {folder}; recorded in the booking config. Run deploy.py so the script sees it.")


if __name__ == "__main__":
    main()
