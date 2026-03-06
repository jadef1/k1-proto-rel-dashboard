#!/usr/bin/env python3
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from html import escape
from pathlib import Path
import re
import statistics
import zipfile
import xml.etree.ElementTree as ET


NS = {
    "main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "pkgrel": "http://schemas.openxmlformats.org/package/2006/relationships",
}


@dataclass
class PointStat:
    name: str
    section: str
    kind: str
    point_token: str
    mean_abs: float
    mean_raw: float
    stdev: float
    min_val: float
    max_val: float
    n: int
    has_spec: bool
    spec_low: float | None
    spec_high: float | None
    oos_count: int
    oos_rate: float
    mean_violation: float
    max_violation: float


def col_index(cell_ref: str) -> int | None:
    match = re.match(r"([A-Z]+)", cell_ref)
    if not match:
        return None
    idx = 0
    for ch in match.group(1):
        idx = idx * 26 + (ord(ch) - 64)
    return idx - 1


def normalize_value(value):
    if value in (None, "", "-"):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        s = value.strip()
        if s in ("", "-"):
            return None
        try:
            return float(s)
        except ValueError:
            return s
    return value


def parse_workbook(xlsx_path: Path):
    with zipfile.ZipFile(xlsx_path) as zf:
        shared_strings = []
        if "xl/sharedStrings.xml" in zf.namelist():
            root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in root.findall("main:si", NS):
                text = "".join((t.text or "") for t in si.findall(".//main:t", NS))
                shared_strings.append(text)

        wb = ET.fromstring(zf.read("xl/workbook.xml"))
        rels = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
        rel_map = {
            rel.attrib["Id"]: rel.attrib["Target"]
            for rel in rels.findall("pkgrel:Relationship", NS)
        }

        first_sheet = wb.find("main:sheets/main:sheet", NS)
        if first_sheet is None:
            raise RuntimeError("Workbook has no sheets")
        rel_id = first_sheet.attrib[f"{{{NS['r']}}}id"]
        target = rel_map[rel_id]
        if not target.startswith("worksheets/"):
            target = "worksheets/" + target.split("/")[-1]

        sheet_xml = ET.fromstring(zf.read("xl/" + target))

    row_map = {}
    max_col = 0
    for row in sheet_xml.findall(".//main:sheetData/main:row", NS):
        row_num = int(row.attrib.get("r", "0"))
        values = {}
        for cell in row.findall("main:c", NS):
            idx = col_index(cell.attrib.get("r", ""))
            if idx is None:
                continue
            cell_type = cell.attrib.get("t")
            v = cell.find("main:v", NS)
            parsed = None
            if cell_type == "s" and v is not None and v.text is not None:
                parsed = shared_strings[int(v.text)]
            elif cell_type == "inlineStr":
                inline_t = cell.find("main:is/main:t", NS)
                parsed = inline_t.text if inline_t is not None else None
            elif v is not None and v.text is not None:
                try:
                    num = float(v.text)
                    parsed = int(num) if num.is_integer() else num
                except ValueError:
                    parsed = v.text
            values[idx] = parsed
            max_col = max(max_col, idx + 1)
        row_map[row_num] = values
    return row_map, max_col


def get_row(row_map, max_col: int, row_num: int):
    values = row_map.get(row_num, {})
    return [values.get(i) for i in range(max_col)]


def derive_columns(row_map, max_col: int):
    header_1 = get_row(row_map, max_col, 3)
    header_2 = get_row(row_map, max_col, 4)
    names = []
    current_section = None
    for idx in range(max_col):
        group = header_1[idx]
        point = header_2[idx]
        if idx < 4:
            names.append(group if group else f"col{idx + 1}")
            continue
        if group not in (None, ""):
            current_section = str(group)
        section = current_section
        if point not in (None, "") and section:
            names.append(f"{section} {point}")
        elif point not in (None, ""):
            names.append(str(point))
        else:
            names.append(section if section else f"col{idx + 1}")
    return names


def extract_data_records(row_map, max_col: int, columns):
    records = []
    for row_num in range(5, 500):
        row = get_row(row_map, max_col, row_num)
        if len(row) < 4:
            continue
        if row[1] in (None, "") and row[3] in (None, ""):
            continue
        rec = {"_excel_row": row_num}
        for i, value in enumerate(row):
            rec[columns[i]] = normalize_value(value)
        records.append(rec)
    return records


def section_name(point_name: str) -> str:
    if " " not in point_name:
        return point_name
    return point_name.rsplit(" ", 1)[0]


def point_id(point_name: str) -> str:
    if " " not in point_name:
        return point_name
    return point_name.rsplit(" ", 1)[1]


def point_location(point_token: str) -> str:
    if point_token.startswith("A"):
        return "Front, display perimeter"
    if point_token.startswith("B"):
        return "Front, EMV trim area"
    if point_token.startswith("C"):
        return "Front, audio jack side"
    if point_token.startswith("H"):
        return "Front, shell antenna zone"
    if point_token.startswith("D"):
        return "Back, back cover perimeter"
    if point_token.startswith("E"):
        return "Back, back logo zone"
    if point_token.startswith("F"):
        return "Back, power button zone"
    if point_token.startswith("G"):
        return "Back, back cap plastic zone"
    return "Unknown zone"


def parse_measure_col(col_name: str) -> tuple[str | None, str | None]:
    parts = col_name.split()
    if len(parts) < 2:
        return None, None
    kind = parts[0] if parts[0] in ("Gap", "Step") else None
    point = parts[-1]
    if not re.match(r"^[A-Z][0-9]+$", point):
        return kind, None
    return kind, point


def spec_limits(kind: str | None, point: str | None) -> tuple[float | None, float | None]:
    if not kind or not point:
        return None, None
    match = re.match(r"^([A-Z])([0-9]+)$", point)
    if not match:
        return None, None
    group = match.group(1)
    idx = int(match.group(2))

    if kind == "Gap":
        if group == "A":
            return 0.15, 0.55
        if group == "B":
            return 0.0, 0.4
        if group == "C":
            return 0.0, 0.3
        if group == "D" and 1 <= idx <= 11:
            return 0.1, 0.5
        if group == "E":
            return 0.0, 0.1
        if group == "F":
            return 0.0, 0.3
        if group == "G" and 1 <= idx <= 3:
            return 0.0, 0.2
        if group == "G" and idx == 4:
            return 0.1, 0.5
        if group == "H":
            return 0.05, 0.3
        return None, None

    if kind == "Step":
        if group == "A":
            return -0.4, 0.0
        if group == "B":
            # PDF callout shows only a one-sided constraint: 0<=S(0.05)
            return 0.0, None
        if group == "D" and 1 <= idx <= 11:
            return -0.05, 0.05
        if group == "E":
            return -0.05, 0.05
        if group == "G":
            return -0.05, 0.05
        return None, None

    return None, None


def violation_amount(value: float, low: float | None, high: float | None) -> float:
    under = (low - value) if low is not None and value < low else 0.0
    over = (value - high) if high is not None and value > high else 0.0
    return max(under, over)


def spec_text(low: float | None, high: float | None) -> str:
    if low is None and high is None:
        return "N/A"
    if high is None:
        return f">= {low:.3f}"
    if low is None:
        return f"<= {high:.3f}"
    return f"{low:.3f} to {high:.3f}"


def pct_text(p: float) -> str:
    return f"{p * 100:.1f}%"


def svg_horizontal_bar_chart(
    items,
    title: str,
    label_key: str,
    value_key: str,
    max_items: int | None = None,
    color: str = "#b91c1c",
) -> str:
    if max_items is not None:
        items = items[:max_items]

    width = 1200
    left_pad = 460
    right_pad = 40
    top_pad = 70
    row_h = 34
    bar_h = 20
    bottom_pad = 40
    chart_w = width - left_pad - right_pad
    chart_h = max(1, len(items) * row_h)
    height = top_pad + chart_h + bottom_pad
    max_val = max((item[value_key] for item in items), default=1.0)
    if max_val <= 0:
        max_val = 1.0

    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" role="img" aria-label="{escape(title)}">',
        '<rect x="0" y="0" width="100%" height="100%" fill="#ffffff"/>',
        f'<text x="20" y="38" font-size="26" font-family="Arial, sans-serif" font-weight="700" fill="#111827">{escape(title)}</text>',
        f'<line x1="{left_pad}" y1="{top_pad - 10}" x2="{left_pad}" y2="{top_pad + chart_h}" stroke="#cbd5e1" stroke-width="1"/>',
    ]

    for i, item in enumerate(items):
        y = top_pad + i * row_h
        value = float(item[value_key])
        bar_w = 0 if max_val == 0 else (value / max_val) * chart_w
        label = str(item[label_key])
        lines.append(
            f'<text x="{left_pad - 10}" y="{y + 15}" text-anchor="end" '
            'font-size="13" font-family="Arial, sans-serif" fill="#1f2937">'
            + escape(label)
            + "</text>"
        )
        lines.append(
            f'<rect x="{left_pad}" y="{y}" width="{bar_w:.2f}" height="{bar_h}" fill="{color}" opacity="0.90"/>'
        )
        lines.append(
            f'<text x="{left_pad + bar_w + 8:.2f}" y="{y + 15}" '
            'font-size="12" font-family="Arial, sans-serif" fill="#111827">'
            + f"{value:.3f}"
            + "</text>"
        )

    lines.append("</svg>")
    return "\n".join(lines)


def main():
    source = Path("/Users/jadef_1/Desktop/K1 REL gap and step measurement.xlsx")
    spec_pdf = Path("/Users/jadef_1/Desktop/h303_gap-step_k1.pdf")
    out_dir = Path("/Users/jadef_1/Documents/Playground/reports/k1_issue_report")
    out_dir.mkdir(parents=True, exist_ok=True)

    row_map, max_col = parse_workbook(source)
    columns = derive_columns(row_map, max_col)
    data = extract_data_records(row_map, max_col, columns)

    measure_cols = []
    for col in columns[4:]:
        if any(isinstance(rec.get(col), float) for rec in data):
            measure_cols.append(col)

    point_stats: list[PointStat] = []
    for col in measure_cols:
        values = [rec[col] for rec in data if isinstance(rec.get(col), float)]
        if not values:
            continue
        kind, token = parse_measure_col(col)
        low, high = spec_limits(kind, token)
        has_spec = (low is not None) or (high is not None)
        violations = [violation_amount(v, low, high) for v in values] if has_spec else [0.0] * len(values)
        oos_count = sum(1 for v in violations if v > 0)

        point_stats.append(
            PointStat(
                name=col,
                section=section_name(col),
                kind=kind or "",
                point_token=token or "",
                mean_abs=statistics.fmean(abs(v) for v in values),
                mean_raw=statistics.fmean(values),
                stdev=statistics.pstdev(values) if len(values) > 1 else 0.0,
                min_val=min(values),
                max_val=max(values),
                n=len(values),
                has_spec=has_spec,
                spec_low=low,
                spec_high=high,
                oos_count=oos_count,
                oos_rate=(oos_count / len(values)) if values else 0.0,
                mean_violation=statistics.fmean(violations) if violations else 0.0,
                max_violation=max(violations) if violations else 0.0,
            )
        )

    spec_points = [p for p in point_stats if p.has_spec]
    spec_points_ranked = sorted(
        spec_points,
        key=lambda p: (p.mean_violation, p.oos_rate, p.max_violation, p.mean_abs),
        reverse=True,
    )
    spec_points_smallest = sorted(
        spec_points,
        key=lambda p: (p.mean_violation, p.oos_rate, p.max_violation, p.mean_abs),
    )

    section_aggs = {}
    for p in spec_points:
        agg = section_aggs.setdefault(
            p.section,
            {
                "section": p.section,
                "sum_violation": 0.0,
                "sum_oos": 0,
                "sum_n": 0,
                "points": 0,
            },
        )
        agg["sum_violation"] += p.mean_violation * p.n
        agg["sum_oos"] += p.oos_count
        agg["sum_n"] += p.n
        agg["points"] += 1

    section_stats = []
    for sec in section_aggs.values():
        avg_violation = sec["sum_violation"] / sec["sum_n"] if sec["sum_n"] else 0.0
        oos_rate = sec["sum_oos"] / sec["sum_n"] if sec["sum_n"] else 0.0
        section_stats.append(
            {
                "section": sec["section"],
                "avg_violation": avg_violation,
                "oos_rate": oos_rate,
                "oos_pct": oos_rate * 100.0,
                "points": sec["points"],
                "n": sec["sum_n"],
            }
        )
    section_stats.sort(key=lambda x: (x["avg_violation"], x["oos_rate"]), reverse=True)

    spec_rules = [(p.name, p.spec_low, p.spec_high, p.point_token) for p in spec_points]

    unit_stats = []
    oos_observations = []
    total_spec_obs = 0
    total_oos_obs = 0

    for rec in data:
        violations = []
        for col, low, high, token in spec_rules:
            val = rec.get(col)
            if not isinstance(val, float):
                continue
            total_spec_obs += 1
            v = violation_amount(val, low, high)
            violations.append(v)
            if v > 0:
                total_oos_obs += 1
                oos_observations.append(
                    {
                        "num": int(rec.get("Num", 0)),
                        "config": str(rec.get("Config", "")),
                        "sn": str(rec.get("SN", "")),
                        "point": col,
                        "point_id": token,
                        "value": val,
                        "spec": spec_text(low, high),
                        "violation": v,
                    }
                )
        if violations:
            oos_count = sum(1 for v in violations if v > 0)
            unit_stats.append(
                {
                    "label": f"Num {int(rec['Num'])} | {rec.get('Config','')} | {rec.get('SN','')}",
                    "num": int(rec["Num"]),
                    "config": str(rec.get("Config", "")),
                    "sn": str(rec.get("SN", "")),
                    "avg_violation": statistics.fmean(violations),
                    "max_violation": max(violations),
                    "oos_rate": oos_count / len(violations),
                    "count": len(violations),
                }
            )
    unit_stats.sort(key=lambda x: (x["avg_violation"], x["oos_rate"], x["max_violation"]), reverse=True)
    oos_observations.sort(key=lambda x: x["violation"], reverse=True)

    top_points = [
        {
            "point": p.name,
            "point_id": p.point_token,
            "location": point_location(p.point_token),
            "spec": spec_text(p.spec_low, p.spec_high),
            "oos_rate": p.oos_rate,
            "mean_violation": p.mean_violation,
            "max_violation": p.max_violation,
            "n": p.n,
        }
        for p in spec_points_ranked[:15]
    ]

    smallest_points = [
        {
            "point": p.name,
            "point_id": p.point_token,
            "location": point_location(p.point_token),
            "spec": spec_text(p.spec_low, p.spec_high),
            "oos_rate": p.oos_rate,
            "mean_violation": p.mean_violation,
            "max_violation": p.max_violation,
            "n": p.n,
        }
        for p in spec_points_smallest[:10]
    ]

    biggest = top_points[0] if top_points else None
    overall_oos_rate = (total_oos_obs / total_spec_obs) if total_spec_obs else 0.0

    points_svg = svg_horizontal_bar_chart(
        top_points,
        "Top Spec Violations by Point (Biggest -> Smallest)",
        label_key="point",
        value_key="mean_violation",
        max_items=15,
        color="#dc2626",
    )
    sections_svg = svg_horizontal_bar_chart(
        section_stats,
        "Sections Ranked by Mean Spec Violation (Biggest -> Smallest)",
        label_key="section",
        value_key="avg_violation",
        color="#ea580c",
    )
    sections_oos_svg = svg_horizontal_bar_chart(
        section_stats,
        "Sections Ranked by OOS Rate (Percent)",
        label_key="section",
        value_key="oos_pct",
        color="#b45309",
    )
    units_svg = svg_horizontal_bar_chart(
        unit_stats,
        "Units Ranked by Mean Spec Violation (Biggest -> Smallest)",
        label_key="label",
        value_key="avg_violation",
        color="#0369a1",
    )

    (out_dir / "top_point_issues.svg").write_text(points_svg, encoding="utf-8")
    (out_dir / "section_issues.svg").write_text(sections_svg, encoding="utf-8")
    (out_dir / "section_oos_rate.svg").write_text(sections_oos_svg, encoding="utf-8")
    (out_dir / "unit_issues.svg").write_text(units_svg, encoding="utf-8")

    html_path = out_dir / "k1_issue_report.html"
    generated_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    lines = [
        "<!doctype html>",
        '<html lang="en"><head><meta charset="utf-8">',
        "<title>K1 REL Gap/Step Spec Issue Report</title>",
        "<style>",
        "body{font-family:Arial,sans-serif;margin:24px;color:#0f172a;background:#f8fafc;}",
        ".card{background:white;padding:18px 20px;margin:14px 0;border:1px solid #e2e8f0;border-radius:10px;}",
        "h1{margin:0 0 10px;font-size:30px;} h2{margin:0 0 12px;font-size:22px;}",
        "p,li{line-height:1.45;} table{border-collapse:collapse;width:100%;}",
        "th,td{border:1px solid #e2e8f0;padding:8px 10px;text-align:left;font-size:14px;}",
        "th{background:#f1f5f9;} .muted{color:#475569;font-size:13px;}",
        "</style></head><body>",
        "<h1>K1 REL Gap/Step Spec-Based Issue Report</h1>",
        f'<p class="muted">Generated: {escape(generated_at)} | Data: {escape(str(source))}</p>',
        f'<p class="muted">Spec source: {escape(str(spec_pdf))}</p>',
        "<div class='card'>",
        "<h2>How Ranking Was Computed</h2>",
        "<ul>",
        "<li>Issue size = mean out-of-spec violation distance per point (bigger means further outside limits).</li>",
        "<li>Out-of-spec rate = percentage of observed values outside the point limit.</li>",
        "<li>Rows analyzed: 10 units with Config/SN data.</li>",
        "<li>Spec extracted from PDF callouts by point group (A/B/C/D/E/F/G/H).</li>",
        "<li>Note: B-step callout in the PDF is one-sided (0&lt;=S(0.05)); treated as lower-bound-only.</li>",
        "<li>Columns without callout limits (for example D12/D13) are excluded from spec ranking.</li>",
        "</ul>",
        "</div>",
        "<div class='card'>",
        "<h2>At-a-Glance Findings</h2>",
        "<ul>",
    ]
    if biggest:
        lines.append(
            "<li>Biggest spec issue point: "
            + escape(biggest["point"])
            + f" (mean violation {biggest['mean_violation']:.3f}, OOS {pct_text(biggest['oos_rate'])}).</li>"
        )
    lines.append(
        "<li>Overall out-of-spec observations: "
        + f"{total_oos_obs}/{total_spec_obs} ({pct_text(overall_oos_rate)}).</li>"
    )
    lines.append(
        "<li>Highest-risk section by mean violation: "
        + escape(section_stats[0]["section"] if section_stats else "N/A")
        + ".</li>"
    )
    lines.extend(["</ul>", "</div>"])

    lines.append("<div class='card'><h2>Point-Level Spec Violation Ranking</h2>")
    lines.append(points_svg)
    lines.append("</div>")

    lines.append("<div class='card'><h2>Chart-to-Map Link</h2>")
    lines.append(
        "<p>Connect ranked issues to physical K1 locations. Point links in tables open the map marker.</p>"
    )
    lines.append('<p><a href="./k1_measurement_map.svg" target="_blank">Open full K1 measurement map</a></p>')
    lines.append('<img src="./k1_measurement_map.svg" alt="K1 measurement map" style="width:100%;max-width:1200px;border:1px solid #e2e8f0;border-radius:8px;">')
    lines.append("</div>")

    lines.append("<div class='card'><h2>Section-Level Spec Ranking</h2>")
    lines.append(sections_svg)
    lines.append("</div>")

    lines.append("<div class='card'><h2>Section OOS Rate</h2>")
    lines.append(sections_oos_svg)
    lines.append("</div>")

    lines.append("<div class='card'><h2>Unit-Level Spec Ranking</h2>")
    lines.append(units_svg)
    lines.append("</div>")

    lines.append("<div class='card'><h2>Top 15 Spec Issues (Table)</h2><table>")
    lines.append(
        "<tr><th>Rank</th><th>Point</th><th>Map Link</th><th>Location</th><th>Spec Limit</th><th>OOS Rate</th><th>Mean Violation</th><th>Max Violation</th><th>N</th></tr>"
    )
    for i, row in enumerate(top_points, start=1):
        map_href = f"./k1_measurement_map.svg#pt-{row['point_id']}"
        lines.append(
            "<tr>"
            f"<td>{i}</td>"
            f"<td>{escape(row['point'])}</td>"
            f'<td><a href="{escape(map_href)}" target="_blank">{escape(row["point_id"])}</a></td>'
            f"<td>{escape(row['location'])}</td>"
            f"<td>{escape(row['spec'])}</td>"
            f"<td>{pct_text(row['oos_rate'])}</td>"
            f"<td>{row['mean_violation']:.3f}</td>"
            f"<td>{row['max_violation']:.3f}</td>"
            f"<td>{row['n']}</td>"
            "</tr>"
        )
    lines.append("</table></div>")

    lines.append("<div class='card'><h2>Most Compliant 10 Points (Table)</h2><table>")
    lines.append(
        "<tr><th>Rank (best)</th><th>Point</th><th>Map Link</th><th>Location</th><th>Spec Limit</th><th>OOS Rate</th><th>Mean Violation</th><th>Max Violation</th><th>N</th></tr>"
    )
    for i, row in enumerate(smallest_points, start=1):
        map_href = f"./k1_measurement_map.svg#pt-{row['point_id']}"
        lines.append(
            "<tr>"
            f"<td>{i}</td>"
            f"<td>{escape(row['point'])}</td>"
            f'<td><a href="{escape(map_href)}" target="_blank">{escape(row["point_id"])}</a></td>'
            f"<td>{escape(row['location'])}</td>"
            f"<td>{escape(row['spec'])}</td>"
            f"<td>{pct_text(row['oos_rate'])}</td>"
            f"<td>{row['mean_violation']:.3f}</td>"
            f"<td>{row['max_violation']:.3f}</td>"
            f"<td>{row['n']}</td>"
            "</tr>"
        )
    lines.append("</table></div>")

    lines.append("<div class='card'><h2>Top Individual OOS Observations</h2><table>")
    lines.append(
        "<tr><th>Rank</th><th>Unit</th><th>Config</th><th>SN</th><th>Point</th><th>Value</th><th>Spec</th><th>Violation</th></tr>"
    )
    for i, row in enumerate(oos_observations[:30], start=1):
        lines.append(
            "<tr>"
            f"<td>{i}</td>"
            f"<td>{row['num']}</td>"
            f"<td>{escape(row['config'])}</td>"
            f"<td>{escape(row['sn'])}</td>"
            f"<td>{escape(row['point'])}</td>"
            f"<td>{row['value']:.3f}</td>"
            f"<td>{escape(row['spec'])}</td>"
            f"<td>{row['violation']:.3f}</td>"
            "</tr>"
        )
    lines.append("</table></div>")

    lines.append("</body></html>")
    html_path.write_text("\n".join(lines), encoding="utf-8")

    print(f"report={html_path}")
    print(
        f"rows={len(data)} points={len(point_stats)} spec_points={len(spec_points)} "
        f"spec_obs={total_spec_obs} oos_obs={total_oos_obs}"
    )


if __name__ == "__main__":
    main()
