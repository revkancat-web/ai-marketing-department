"""Minimal .xlsx (Office Open XML) writer using only the Python standard library.

A real Excel workbook (zip of XML parts), not a renamed CSV. Supports: several sheets, column widths, bold header row
with fill and borders, frozen header, auto-filter, wrapped text, number / money / percent formats, and per-cell
direction colours (green = better, red = worse). Numbers stay numbers; None stays an empty cell (never 0).
shortcut: no Excel "table" objects or formula cells; add them only if a report needs them.
"""
from __future__ import annotations

import io
import re
import zipfile
from datetime import datetime, timezone
from xml.sax.saxutils import escape

# Style ids (cellXfs order below).
NORMAL, HEADER, TITLE, WRAP, INT, DEC, MONEY, PCT, GOOD_PCT, BAD_PCT, BOLD, LABEL, UP, UP_BAD, UP_DEC = range(15)
# Arrow formats carry their own colour (Color10 = green). UP_BAD: a rising number is bad.
_ARROWS = ('[Color10]"▲ "#,##0;[Red]"▼ "#,##0;0', '[Red]"▲ "#,##0;[Color10]"▼ "#,##0;0', '[Color10]"▲ "0.0;[Red]"▼ "0.0;0.0')
_INVALID = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


def _col(i: int) -> str:
    s = ""
    i += 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def _styles(currency: str) -> str:
    money = f'#,##0.00 "{escape(currency)}"' if re.fullmatch(r"[A-Z]{3}", currency or "") else "#,##0.00"
    xf = lambda num, font=0, fill=0, border=0, wrap=False, extra="": (
        f'<xf numFmtId="{num}" fontId="{font}" fillId="{fill}" borderId="{border}" xfId="0"'
        + (' applyNumberFormat="1"' if num else "") + (' applyFont="1"' if font else "") + (' applyFill="1"' if fill else "")
        + (' applyBorder="1"' if border else "") + (' applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>' if wrap else f'{extra}/>'))
    cells = [xf(0), xf(0, 1, 2, 1), xf(0, 2), xf(0, wrap=True), xf(3), xf(4), xf(164), xf(165), xf(165, 3), xf(165, 4), xf(0, 1), xf(0, 1, wrap=True), xf(166), xf(167), xf(168)]
    arrows = "".join(f'<numFmt numFmtId="{166 + i}" formatCode="{escape(f, {chr(34): "&quot;"})}"/>' for i, f in enumerate(_ARROWS))
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            f'<numFmts count="5"><numFmt numFmtId="164" formatCode="{escape(money, {chr(34): "&quot;"})}"/><numFmt numFmtId="165" formatCode="0.0%"/>{arrows}</numFmts>'
            '<fonts count="5"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="10"/><name val="Calibri"/></font>'
            '<font><b/><sz val="14"/><name val="Calibri"/></font><font><sz val="10"/><color rgb="FF16845B"/><name val="Calibri"/></font>'
            '<font><sz val="10"/><color rgb="FFD9485F"/><name val="Calibri"/></font></fonts>'
            '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
            '<fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF9"/></patternFill></fill></fills>'
            '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>'
            '<border><left/><right/><top/><bottom style="thin"><color rgb="FF9AA3B5"/></bottom><diagonal/></border></borders>'
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
            f'<cellXfs count="{len(cells)}">{"".join(cells)}</cellXfs>'
            '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>')


def _cell(ref: str, value, style: int) -> str:
    if value is None or value == "":
        return f'<c r="{ref}" s="{style}"/>' if style else ""
    if isinstance(value, bool):
        value = "Yes" if value else "No"
    if isinstance(value, (int, float)):
        if value != value or value in (float("inf"), float("-inf")):  # NaN / inf: leave empty rather than corrupt
            return f'<c r="{ref}" s="{style}"/>'
        # round(…, 10) drops binary noise (-9.389999999999873 -> -9.39) without changing any shown digit
        return f'<c r="{ref}" s="{style}"><v>{repr(round(float(value), 10)) if isinstance(value, float) else value}</v></c>'
    text = escape(_INVALID.sub("", str(value)))[:32000]
    return f'<c r="{ref}" s="{style}" t="inlineStr"><is><t xml:space="preserve">{text}</t></is></c>'


def _sheet(sheet: dict) -> str:
    rows, widths = sheet["rows"], sheet.get("widths") or []
    header_row = sheet.get("header_row")  # 1-based row number of the table header, or None
    out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
           '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
           'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">']
    if header_row:
        out.append(f'<sheetViews><sheetView workbookViewId="0"><pane ySplit="{header_row}" topLeftCell="A{header_row + 1}" '
                   'activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>')
    if widths:
        out.append("<cols>" + "".join(f'<col min="{i + 1}" max="{i + 1}" width="{w}" customWidth="1"/>' for i, w in enumerate(widths)) + "</cols>")
    out.append("<sheetData>")
    width = 0
    for r, row in enumerate(rows, start=1):
        cells = "".join(_cell(f"{_col(c)}{r}", v, s) for c, (v, s) in enumerate(row))
        width = max(width, len(row))
        out.append(f'<row r="{r}">{cells}</row>')
    out.append("</sheetData>")
    if header_row and len(rows) > header_row:
        out.append(f'<autoFilter ref="A{header_row}:{_col(width - 1)}{len(rows)}"/>')
    for i, ref in enumerate(sheet.get("bars") or [], start=1):  # in-cell bars, e.g. "B5:C9"
        out.append(f'<conditionalFormatting sqref="{ref}"><cfRule type="dataBar" priority="{i}"><dataBar>'
                   '<cfvo type="num" val="0"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar></cfRule></conditionalFormatting>')
    out.append('<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>'
               '<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>')
    return "".join(out)


def workbook(sheets: list[dict], currency: str = "", title: str = "") -> bytes:
    """sheets: [{name, rows: [[(value, style), ...], ...], widths: [..], header_row: int|None}] -> .xlsx bytes."""
    names = []
    for s in sheets:  # Excel: max 31 chars, no []:*?/\ , unique
        n = re.sub(r"[\[\]:*?/\\]", " ", s["name"])[:31] or "Sheet"
        while n in names:
            n = n[:28] + f" {len(names)}"
        names.append(n)
    buf = io.BytesIO()
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                   '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                   '<Default Extension="xml" ContentType="application/xml"/>'
                   '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                   '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
                   '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
                   + "".join(f'<Override PartName="/xl/worksheets/sheet{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                             for i in range(len(sheets))) + "</Types>")
        z.writestr("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                   '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                   '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
                   '</Relationships>')
        z.writestr("docProps/core.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                   '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
                   'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
                   'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
                   f'<dc:title>{escape(title)}</dc:title><dc:creator>Marketing OS</dc:creator>'
                   f'<dcterms:created xsi:type="dcterms:W3CDTF">{now}</dcterms:created></cp:coreProperties>')
        z.writestr("xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                   '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                   'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
                   + "".join(f'<sheet name="{escape(n, {chr(34): "&quot;"})}" sheetId="{i + 1}" r:id="rId{i + 1}"/>' for i, n in enumerate(names))
                   + "</sheets></workbook>")
        z.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                   '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                   + "".join(f'<Relationship Id="rId{i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
                             f'Target="worksheets/sheet{i + 1}.xml"/>' for i in range(len(sheets)))
                   + f'<Relationship Id="rId{len(sheets) + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
                   "</Relationships>")
        z.writestr("xl/styles.xml", _styles(currency))
        for i, s in enumerate(sheets):
            z.writestr(f"xl/worksheets/sheet{i + 1}.xml", _sheet(s))
    return buf.getvalue()
