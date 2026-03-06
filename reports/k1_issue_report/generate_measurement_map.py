#!/usr/bin/env python3
from __future__ import annotations

from pathlib import Path
import re


ROOT = Path("/Users/jadef_1/Documents/Playground/reports/k1_issue_report")
REPORT_HTML = ROOT / "k1_issue_report.html"
OUT_SVG = ROOT / "k1_measurement_map.svg"
SPEC_BG = "spec_drawing.png"


def affine_front(x: float, y: float) -> tuple[float, float]:
    # Map old front schematic coords to real drawing front view.
    # Old: x=[120,680], y=[140,900] -> New: x=[1325,2055], y=[760,2110]
    sx = 730.0 / 560.0
    sy = 1350.0 / 760.0
    return 1325 + (x - 120) * sx, 760 + (y - 140) * sy


def affine_back(x: float, y: float) -> tuple[float, float]:
    # Map old back schematic coords to real drawing back view.
    # Old: x=[900,1460], y=[140,900] -> New: x=[3640,4440], y=[760,2110]
    sx = 800.0 / 560.0
    sy = 1350.0 / 760.0
    return 3640 + (x - 900) * sx, 760 + (y - 140) * sy


def base_points() -> dict[str, tuple[float, float]]:
    old_a = {
        "A1": (240, 255),
        "A2": (430, 245),
        "A3": (615, 255),
        "A4": (630, 395),
        "A5": (630, 545),
        "A6": (620, 705),
        "A7": (430, 720),
        "A8": (240, 705),
        "A9": (220, 545),
        "A10": (220, 395),
        "A11": (300, 245),
        "A12": (560, 245),
    }
    old_b = {
        "B1": (305, 770),
        "B2": (420, 760),
        "B3": (535, 770),
        "B4": (420, 810),
    }
    old_d = {
        "D1": (980, 175),
        "D2": (1130, 160),
        "D3": (1280, 175),
        "D4": (1360, 285),
        "D5": (1360, 420),
        "D6": (1360, 555),
        "D7": (1360, 690),
        "D8": (1280, 800),
        "D9": (1130, 815),
        "D10": (980, 800),
        "D11": (920, 690),
        "D12": (920, 420),
        "D13": (920, 285),
    }
    old_e = {"E1": (1160, 430), "E2": (1230, 430), "E3": (1160, 500), "E4": (1230, 500)}
    old_f = {"F1": (1415, 410), "F2": (1438, 430), "F3": (1438, 470), "F4": (1415, 495)}
    old_g = {"G1": (1050, 735), "G2": (1200, 735), "G3": (1050, 790), "G4": (1200, 790)}

    pts: dict[str, tuple[float, float]] = {}
    for k, (x, y) in old_a.items():
        pts[k] = affine_front(x, y)
    for k, (x, y) in old_b.items():
        pts[k] = affine_front(x, y)
    for k, (x, y) in old_d.items():
        pts[k] = affine_back(x, y)
    for k, (x, y) in old_e.items():
        pts[k] = affine_back(x, y)
    for k, (x, y) in old_f.items():
        pts[k] = affine_back(x, y)
    for k, (x, y) in old_g.items():
        pts[k] = affine_back(x, y)

    # Side-view points manually placed on the real drawing.
    pts.update(
        {
            "C1": (2860, 1715),
            "C2": (2900, 1768),
            "C3": (2860, 1818),
            "H1": (2145, 2785),
            "H2": (2135, 2920),
            "H3": (1735, 2915),
        }
    )
    return pts


def read_top_issue_ids() -> set[str]:
    if not REPORT_HTML.exists():
        return set()
    text = REPORT_HTML.read_text(encoding="utf-8", errors="ignore")
    # Pull top 15 ids from map links in the top issue table.
    ids = re.findall(r'k1_measurement_map\\.svg#pt-([A-Z][0-9]+)"', text)
    return set(ids[:15])


def circle(x: float, y: float, color: str, label: str) -> str:
    tx = x + 14
    ty = y - 12
    ring = ""
    if color == "#dc2626":
        ring = f'<circle cx="{x:.1f}" cy="{y:.1f}" r="16" fill="none" stroke="#991b1b" stroke-width="2.2"/>'
    return f"""
<g id="pt-{label}">
  <title>{label}</title>
  {ring}
  <circle cx="{x:.1f}" cy="{y:.1f}" r="9" fill="{color}" stroke="#0f172a" stroke-width="1.4"/>
  <text x="{tx:.1f}" y="{ty:.1f}" font-size="18" font-family="Arial, sans-serif" fill="#0f172a" font-weight="700">{label}</text>
</g>
"""


def main():
    points = base_points()
    top_ids = read_top_issue_ids()

    lines = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1750" viewBox="900 620 4000 2380">',
        '<rect width="100%" height="100%" fill="#f8fafc"/>',
        f'<image href="{SPEC_BG}" x="0" y="0" width="5000" height="3531" preserveAspectRatio="none"/>',
        '<rect x="1115" y="640" width="1700" height="130" fill="#ffffff" opacity="0.90" rx="12"/>',
        '<text x="1150" y="695" font-size="42" font-family="Arial, sans-serif" font-weight="700" fill="#0f172a">K1 Measurement Map (Spec Overlay)</text>',
        '<text x="1150" y="736" font-size="22" font-family="Arial, sans-serif" fill="#334155">Red = top spec issues. Blue = other measured points. Units: mm.</text>',
        '<rect x="1115" y="2935" width="1700" height="90" fill="#ffffff" opacity="0.90" rx="10"/>',
        '<rect x="1145" y="2962" width="24" height="24" fill="#dc2626" stroke="#0f172a" stroke-width="2"/>',
        '<text x="1182" y="2981" font-size="22" font-family="Arial, sans-serif" fill="#0f172a">Top-ranked issue point</text>',
        '<rect x="1520" y="2962" width="24" height="24" fill="#2563eb" stroke="#0f172a" stroke-width="2"/>',
        '<text x="1558" y="2981" font-size="22" font-family="Arial, sans-serif" fill="#0f172a">Measured point</text>',
        '<rect x="1960" y="2962" width="24" height="24" fill="none" stroke="#991b1b" stroke-width="2.2"/>',
        '<text x="1998" y="2981" font-size="22" font-family="Arial, sans-serif" fill="#0f172a">Top issue ring</text>',
        '<rect x="2860" y="2420" width="1780" height="620" fill="#ffffff" opacity="0.93" rx="12"/>',
        '<text x="2900" y="2475" font-size="33" font-family="Arial, sans-serif" font-weight="700" fill="#0f172a">Tolerance Legend From Spec</text>',
        '<text x="2900" y="2520" font-size="21" font-family="Arial, sans-serif" fill="#0f172a">A (Display): Gap 0.15 to 0.55, Step -0.40 to 0.00</text>',
        '<text x="2900" y="2555" font-size="21" font-family="Arial, sans-serif" fill="#0f172a">B (EMV): Gap 0.00 to 0.40, Step >= 0.00 (one-sided in PDF)</text>',
        '<text x="2900" y="2590" font-size="21" font-family="Arial, sans-serif" fill="#0f172a">C (Audio Jack): Gap 0.00 to 0.30</text>',
        '<text x="2900" y="2625" font-size="21" font-family="Arial, sans-serif" fill="#0f172a">D1-D11 (Back Cover): Gap 0.10 to 0.50, Step -0.05 to 0.05</text>',
        '<text x="2900" y="2660" font-size="21" font-family="Arial, sans-serif" fill="#0f172a">E (Back Logo): Gap 0.00 to 0.10, Step -0.05 to 0.05</text>',
        '<text x="2900" y="2695" font-size="21" font-family="Arial, sans-serif" fill="#0f172a">F (Power Button): Gap 0.00 to 0.30</text>',
        '<text x="2900" y="2730" font-size="21" font-family="Arial, sans-serif" fill="#0f172a">G1-G3 (Back Cap): Gap 0.00 to 0.20, Step -0.05 to 0.05</text>',
        '<text x="2900" y="2765" font-size="21" font-family="Arial, sans-serif" fill="#0f172a">G4 (Shell Antenna Back): Gap 0.10 to 0.50, Step -0.05 to 0.05</text>',
        '<text x="2900" y="2800" font-size="21" font-family="Arial, sans-serif" fill="#0f172a">H (Shell Antenna): Gap 0.05 to 0.30</text>',
        '<text x="2900" y="2838" font-size="18" font-family="Arial, sans-serif" fill="#475569">Source: /Users/jadef_1/Desktop/h303_gap-step_k1.pdf</text>',
    ]

    for point_id in sorted(points.keys(), key=lambda p: (p[0], int(p[1:]))):
        x, y = points[point_id]
        color = "#dc2626" if point_id in top_ids else "#2563eb"
        lines.append(circle(x, y, color, point_id))

    lines.append("</svg>")

    OUT_SVG.write_text("\n".join(lines), encoding="utf-8")
    print(OUT_SVG)


if __name__ == "__main__":
    main()
