# -*- coding: utf-8 -*-
"""ReportLab PDF 报告：方案图 + 仿真结果 + 元件参数 + BOM 成本清单"""
import io
import math
from datetime import datetime
from xml.sax.saxutils import escape

from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import (SimpleDocTemplate, Paragraph, Spacer, Table,
                                TableStyle, Flowable)
from reportlab.lib.styles import ParagraphStyle

pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))

INK = colors.HexColor("#1e293b")
MUTED = colors.HexColor("#64748b")
ACCENT = colors.HexColor("#2563eb")
LINE = colors.HexColor("#cbd5e1")
WARNING = colors.HexColor("#92400e")

S_TITLE = ParagraphStyle("t", fontName="STSong-Light", fontSize=18, leading=24, textColor=INK)
S_SUB = ParagraphStyle("s", fontName="STSong-Light", fontSize=9, leading=13, textColor=MUTED)
S_H2 = ParagraphStyle("h2", fontName="STSong-Light", fontSize=13, leading=18,
                      textColor=ACCENT, spaceBefore=10, spaceAfter=4, keepWithNext=True)
S_BODY = ParagraphStyle("b", fontName="STSong-Light", fontSize=9.5, leading=14, textColor=INK)
S_SMALL = ParagraphStyle("sm", fontName="STSong-Light", fontSize=8, leading=11, textColor=MUTED)
S_CELL = ParagraphStyle("cell", fontName="STSong-Light", fontSize=8.5, leading=11,
                        textColor=INK, wordWrap="CJK")
S_WARNING = ParagraphStyle("warning", parent=S_BODY, textColor=WARNING, spaceAfter=5)

CUT_SPEC = ("outerDiameter", "innerDiameter", "minBendRadius")
REFERENCE_PIPE_PRICES = {(6.35, 4.318, 25.4): 1, (9.525, 6.35, 31.75): 2}


def _tbl_style(header=True):
    st = [
        ("FONTNAME", (0, 0), (-1, -1), "STSong-Light"),
        ("FONTSIZE", (0, 0), (-1, -1), 8.5),
        ("TEXTCOLOR", (0, 0), (-1, -1), INK),
        ("GRID", (0, 0), (-1, -1), 0.4, LINE),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]
    if header:
        st += [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eff6ff")),
               ("FONTNAME", (0, 0), (-1, 0), "STSong-Light")]
    return TableStyle(st)


def _table(rows, widths, header=True):
    cells = [[Paragraph(escape(str(value)), S_CELL) for value in row] for row in rows]
    table = Table(cells, colWidths=[width * mm for width in widths], repeatRows=int(header))
    table.setStyle(_tbl_style(header))
    return table


def _assembly_cut(data):
    if not isinstance(data, dict):
        return None
    draft = data.get("draftCount")
    draft_count = draft if type(draft) is int and draft >= 0 else 0
    locked_conflicts = data.get("lockedConflictCount")
    locked_conflict_count = min(locked_conflicts, draft_count) if type(locked_conflicts) is int and locked_conflicts >= 0 else 0
    rows = []
    routes = data.get("routes")
    for route in routes if isinstance(routes, list) else []:
        if not isinstance(route, dict) or route.get("valid") is False:
            draft_count += 1
            if isinstance(route, dict) and route.get("locked") is True:
                locked_conflict_count += 1
            continue
        fields = (*CUT_SPEC, "cutLength")
        if (not all(type(route.get(field)) in (int, float) and
                    0 < route[field] < math.inf for field in fields)
                or route["innerDiameter"] >= route["outerDiameter"]
                or route["minBendRadius"] <= route["outerDiameter"] / 2):
            draft_count += 1
            if route.get("locked") is True:
                locked_conflict_count += 1
            continue
        rows.append({
            **{field: route[field] for field in fields},
            "tag": str(route.get("tag") or "—")[:40],
            "from": str(route.get("from") or "—")[:160],
            "to": str(route.get("to") or "—")[:160],
            "locked": route.get("locked") is True,
        })
    return rows, draft_count, locked_conflict_count


def _diagram_edges(edges, virtual_pipes):
    if not virtual_pipes:
        return edges
    incoming = {}
    outgoing = {}
    simple = []
    for edge in edges:
        source, target = edge.get("from_node"), edge.get("to_node")
        if target in virtual_pipes:
            incoming[target] = edge
        elif source in virtual_pipes:
            outgoing[source] = edge
        else:
            simple.append(edge)
    for pipe_id, source in incoming.items():
        if pipe_id in outgoing:
            target = outgoing[pipe_id]
            simple.append({**source, "to_node": target["to_node"], "to_port": target.get("to_port")})
    return simple


def _fit_caption(text, available_width, font_size):
    font = "STSong-Light"
    if pdfmetrics.stringWidth(text, font, font_size) <= available_width:
        return text
    suffix = "…"
    if pdfmetrics.stringWidth(suffix, font, font_size) > available_width:
        return ""
    while text and pdfmetrics.stringWidth(text + suffix, font, font_size) > available_width:
        text = text[:-1]
    return text + suffix


class Schematic(Flowable):
    """方案示意图：按画布坐标绘制节点框与连线"""

    def __init__(self, nodes, edges, defs, category_colors, width=170 * mm):
        super().__init__()
        self.defs = defs
        self.edges = edges
        self.category_colors = category_colors
        self.width = width
        # 缺 position 的节点按网格补齐（如 API 测试直接传入的图）
        self.positions = {
            node["id"]: node.get("position") or {"x": 170 * (i % 6), "y": 110 * (i // 6)}
            for i, node in enumerate(nodes)
        }
        xs = [pos["x"] for pos in self.positions.values()] or [0]
        ys = [pos["y"] for pos in self.positions.values()] or [0]
        self.minx, self.maxx = min(xs), max(xs) + 170
        self.miny, self.maxy = min(ys), max(ys) + 90
        self.scale = min(width / (self.maxx - self.minx), (145 * mm - 20) / (self.maxy - self.miny), 0.42)
        self.height = (self.maxy - self.miny) * self.scale + 20
        self.nodes = nodes
        self.nw = 118 * self.scale
        self.nh = 58 * self.scale

    def wrap(self, availWidth, availHeight):
        return (self.width, self.height)

    def _node_rect(self, n):
        pos = self.positions[n["id"]]
        x = (pos["x"] - self.minx) * self.scale
        y = self.height - (pos["y"] - self.miny) * self.scale - self.nh
        return x, y

    def draw(self):
        c = self.canv
        pos = {n["id"]: self._node_rect(n) for n in self.nodes}
        # 连线
        c.setStrokeColor(colors.HexColor("#94a3b8"))
        c.setLineWidth(0.8)
        for e in self.edges:
            a, b = pos.get(e["from_node"]), pos.get(e["to_node"])
            if not a or not b:
                continue
            x1, y1 = a[0] + self.nw, a[1] + self.nh / 2
            x2, y2 = b[0], b[1] + self.nh / 2
            mid = (x1 + x2) / 2
            c.bezier(x1, y1, mid, y1, mid, y2, x2, y2)
        # 节点
        for n in self.nodes:
            x, y = pos[n["id"]]
            d = self.defs.get(n.get("component_id"), {})
            cat = d.get("category", "")
            color = colors.HexColor(self.category_colors.get(cat, "#334155"))
            c.setFillColor(colors.white)
            c.setStrokeColor(color)
            c.setLineWidth(1.1)
            c.roundRect(x, y, self.nw, self.nh, min(4, self.nw / 5, self.nh / 4), stroke=1, fill=1)
            if self.nh < 7 or self.nw < 8:
                continue
            size = min(6.8, self.nh - 4)
            q, pressure = self.result_map.get(n["id"], (None, None))
            captions = [f"{q:.2f} L/min" if q is not None else "",
                        f"{pressure:.2f} bar" if pressure is not None else ""]
            result_caption = " / ".join(caption for caption in captions if caption)
            two_lines = bool(result_caption) and self.nh >= 18
            name = str(d.get("name", n.get("component_id", "")))
            c.setFillColor(color)
            c.setFont("STSong-Light", size)
            c.drawString(x + 2.5, y + (self.nh - size) / (1.3 if two_lines else 2),
                         _fit_caption(name, self.nw - 5, size))
            if two_lines:
                c.setFillColor(MUTED)
                c.setFont("STSong-Light", 5.5)
                c.drawString(x + 2.5, y + 2.5, _fit_caption(result_caption, self.nw - 5, 5.5))

    result_map = {}


def build_report(payload: dict, lib: dict) -> bytes:
    category_colors = {c["id"]: c["color"] for c in lib.get("categories", [])}
    defs = {c["id"]: c for c in lib["components"]}
    graph = payload.get("graph") or {}
    nodes = [n for n in graph.get("nodes", []) if n.get("component_id") in defs]
    edges = graph.get("edges", [])
    cut_data = payload.get("assembly_cut")
    assembly_cut = _assembly_cut(cut_data)
    cut_rows, draft_count, locked_conflict_count = assembly_cut if assembly_cut is not None else ([], 0, 0)
    diagnostic_count = cut_data.get("diagnosticCount") if assembly_cut is not None else 0
    virtual_pipes = {
        node["id"] for node in nodes if assembly_cut is not None and node["component_id"] == "pipe"
        and (node.get("params") or {}).get("assembly_route") is True
    }
    visible_nodes = [node for node in nodes if node["id"] not in virtual_pipes]
    result = {} if draft_count else (payload.get("result") or {})
    title = str(payload.get("title") or "净水器设计方案")

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4,
                            leftMargin=14 * mm, rightMargin=14 * mm,
                            topMargin=14 * mm, bottomMargin=14 * mm,
                            title=title)
    story = []

    story.append(Paragraph(escape(title), S_TITLE))
    story.append(Paragraph(
        f"生成时间：{datetime.now().strftime('%Y-%m-%d %H:%M')} · "
        f"家用 RO 净水器稳态水力仿真（Python 内核）· 参数为通用配件典型值，来源见备注", S_SUB))
    story.append(Spacer(1, 6))
    if draft_count:
        story.append(Paragraph(
            f"装配中有 {draft_count} 段水管待调整。裁管清单与材料汇总仅计入已校验管段。", S_WARNING))
    if locked_conflict_count:
        story.append(Paragraph(
            f"其中 {locked_conflict_count} 段已锁定水管待复核。原裁切尺寸可在三维工作台查看。", S_WARNING))
    if type(diagnostic_count) is int and diagnostic_count > 0:
        story.append(Paragraph(
            f"装配检查有 {diagnostic_count} 项待处理，详见三维工作台的检查面板。", S_WARNING))

    # ---- 方案图 ----
    if visible_nodes:
        story.append(Paragraph("一、水路方案图", S_H2))
        sch = Schematic(visible_nodes, _diagram_edges(edges, virtual_pipes), defs, category_colors)
        if result.get("ok"):
            qmap = {}
            for e in result.get("elements", []):
                qmap.setdefault(e["id"], [None, None])
                qmap[e["id"]][0] = (qmap[e["id"]][0] or 0) + abs(e["q_lmin"])
            # 节点压力：按元件第一个端口找 junction
            jmap = {}
            for jn in result.get("nodes", []):
                for m in jn.get("members", []):
                    nid = m.split(":")[0]
                    jmap.setdefault(nid, jn.get("pressure_bar"))
            sch.result_map = {nid: (qmap.get(nid, [None])[0], jmap.get(nid))
                              for nid in qmap}
        story.append(sch)

    # ---- 仿真结果 ----
    if result.get("ok"):
        s = result["summary"]
        story.append(Paragraph("二、仿真结果（稳态）", S_H2))
        gpd = s["perm_flow_lmin"] / 0.002628 if s["perm_flow_lmin"] else 0
        rows = [
            ["产水流量", f"{s['perm_flow_lmin']} L/min（≈{gpd:.0f} GPD 等效）"],
            ["产水 TDS", f"{s['perm_tds_ppm']} ppm"],
            ["废水流量", f"{s['conc_flow_lmin']} L/min（浓水 TDS {s['conc_tds_ppm']} ppm）"],
            ["废水比（废:纯）", f"{s['waste_ratio']}（回收率 {s['recovery_pct']}%）"],
            ["膜进水压力", f"{s['mem_in_p_bar']} bar"],
            ["龙头流量", f"{s['faucet_flow_lmin']} L/min"],
            ["泵工况", f"{s['pump_q_lmin']} L/min，升压 {abs(s['pump_dp_bar'] or 0)} bar"],
        ]
        t = _table(rows, [38, 132], header=False)
        t.setStyle(TableStyle([("FONTNAME", (0, 0), (0, -1), "STSong-Light"),
                               ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#f8fafc"))]))
        story.append(t)

        if result.get("checks"):
            story.append(Paragraph("检查项", S_H2))
            rows = [["检查项", "状态", "数据"]]
            for c in result["checks"]:
                rows.append([c["name"], c["state"], c["detail"]])
            story.append(_table(rows, [30, 80, 60]))

    # ---- 元件参数 ----
    story.append(Paragraph("三、元件清单与关键参数", S_H2))
    rows = [["元件", "关键参数"]]
    for n in visible_nodes:
        d = defs[n["component_id"]]
        p = n.get("params") or {}
        kv = "；".join(
            f"{pp['label']}={p.get(pp['key'], pp.get('default'))}{pp.get('unit', '')}"
            for pp in d.get("params", [])
            if p.get(pp["key"], pp.get("default")) not in (None, "", False)
        ) or "（默认参数）"
        rows.append([d["name"], kv])
    story.append(_table(rows, [52, 118]))

    # ---- BOM ----
    story.append(Paragraph("四、BOM 成本清单", S_H2))
    pipe_len = {}
    count = {}
    for n in visible_nodes:
        cid = n["component_id"]
        if cid == "pipe":
            params = n.get("params") or {}
            size = params.get("size", "2分")
            try:
                length = float(params.get("length_m", 0.5))
            except (ValueError, TypeError):
                continue
            if 0 < length < math.inf:
                pipe_len[size] = pipe_len.get(size, 0) + length
        else:
            count[cid] = count.get(cid, 0) + 1
    rows = [["配件", "数量", "单价(¥)", "小计(¥)", "来源（2026-12 查询）"]]
    total = 0.0
    for cid, qty in count.items():
        bom = defs[cid].get("bom")
        if not bom:
            continue
        total += bom["unit_price"] * qty
        rows.append([bom["item"] + (f"（{bom['note']}）" if bom.get("note") else ""),
                     f"{qty} 个", bom["unit_price"], bom["unit_price"] * qty, bom["source"]])
    for size, ln in pipe_len.items():
        up = 2 if size == "3分" else 1
        cost = math.ceil(ln) * up
        total += cost
        item = f"PE直管 {size}" if assembly_cut is not None else f"PE管 {size}"
        rows.append([item, f"{ln:.3f} m", up, cost,
                     "smzdm 250元DIY 行情"])
    cut_lengths = {}
    for route in cut_rows:
        spec = tuple(route[field] for field in CUT_SPEC)
        cut_lengths[spec] = cut_lengths.get(spec, 0) + route["cutLength"]
    for (od, inner, radius), length_mm in sorted(cut_lengths.items()):
        unit_price = REFERENCE_PIPE_PRICES.get((od, inner, radius))
        length_m = length_mm / 1000
        cost = "—" if unit_price is None else math.ceil(length_m) * unit_price
        if unit_price is not None:
            total += cost
        rows.append([f"PE管 Ø{od:g} mm", f"{length_m:.3f} m", unit_price if unit_price is not None else "—", cost,
                     f"外径 {od:g} / 内径 {inner:g} / 最小弯曲半径 {radius:g} mm"])
    if rows:
        rows.append(["已定价材料小计", "", "", f"{total:.2f}", ""])
        t = _table(rows, [56, 16, 16, 18, 64])
        t.setStyle(TableStyle([("BACKGROUND", (0, -1), (-1, -1), colors.HexColor("#f8fafc"))]))
        story.append(t)

    if assembly_cut is not None:
        story.append(Paragraph("五、三维裁管清单", S_H2))
        if cut_rows:
            story.append(Paragraph(f"{len(cut_rows)} 段已校验，裁管长度含两端插入量。尺寸单位为 mm。", S_SMALL))
            rows = [["管段编号", "起点", "终点", "外径", "内径", "最小弯曲半径", "裁管长度"]]
            for row in cut_rows:
                tag = f"{row['tag']} · 已锁定" if row["locked"] else row["tag"]
                rows.append([tag, row["from"], row["to"],
                             *(f"{row[field]:g}" for field in CUT_SPEC), f"{row['cutLength']:.1f}"])
            story.append(_table(rows, [35, 35, 35, 14, 14, 19, 18]))
        else:
            story.append(Paragraph("等待三维管路校验后生成裁管数据。", S_SMALL))

    story.append(Spacer(1, 10))
    story.append(Paragraph(
        "说明与限制：①元件参数为网上通用配件典型值，脱盐率/泵曲线等厂家标称值为实验室工况，"
        "实际随温度、压力、回收率变化；②泵为理想扬程曲线（ΔP=H0−kQ²），只能判断方向与量级；"
        "③稳态仿真不含压力桶充放等动态过程；④产水流量和 TDS 用于设计比较和同工况实测对照。",
        S_SMALL))

    doc.build(story)
    return buf.getvalue()
