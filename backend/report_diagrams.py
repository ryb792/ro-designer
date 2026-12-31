"""Printable logical water and electrical views with exact terminal references."""

import json
import re
from collections import defaultdict
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.platypus import CondPageBreak, Flowable, Paragraph, Table, TableStyle


INK = colors.HexColor("#152C43")
MUTED = colors.HexColor("#647486")
RULE = colors.HexColor("#DCE5EB")
PANEL = colors.HexColor("#F5F8FA")
TINTS = {
    "water": (colors.HexColor("#007D78"), colors.HexColor("#E4F3F0")),
    "electric": (colors.HexColor("#875713"), colors.HexColor("#F7EDD9")),
}
WIRE_HEX = re.compile(r"#[0-9a-fA-F]{6}\Z")
WIRE_LABEL_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")
DEFAULT_WIRE_SWATCH = (2.5, 1.6)


def _paragraph(text, style):
    value = escape(str(text).replace("−", "-")).replace("\n", "<br/>")
    return Paragraph(value, style)


def _styles(font):
    return {
        "body": ParagraphStyle("diagram-body", fontName=font, fontSize=9, leading=13,
                               textColor=MUTED, wordWrap="CJK", spaceAfter=5),
        "card": ParagraphStyle("diagram-card", fontName=font, fontSize=10, leading=13,
                               textColor=INK, wordWrap="CJK"),
        "port": ParagraphStyle("diagram-port", fontName=font, fontSize=8, leading=10,
                               textColor=MUTED, wordWrap="CJK"),
        "cell": ParagraphStyle("diagram-cell", fontName=font, fontSize=9, leading=12,
                               textColor=INK, wordWrap="CJK"),
        "header": ParagraphStyle("diagram-table-header", fontName=font, fontSize=9, leading=12,
                                 textColor=colors.white, wordWrap="CJK"),
        "subtitle": ParagraphStyle("diagram-subtitle", fontName=font, fontSize=11, leading=16,
                                   textColor=INK, spaceBefore=9, spaceAfter=4),
    }


def _node_view(graph, definitions, labels):
    nodes = {}
    for number, node in enumerate(graph.get("nodes") or [], 1):
        if not isinstance(node, dict) or not node.get("id") or node["id"] in nodes:
            continue
        node_id = node["id"]
        definition = definitions.get(node.get("component_id"), {})
        nodes[node_id] = {
            "id": node_id,
            "kind": node.get("component_id"),
            "code": f"C{number:02d}",
            "name": str(labels.get(node_id) or definition.get("name") or node.get("component_id") or node_id),
            "ports": {port["id"]: port for port in (definition.get("ports") or []) if port.get("id")},
        }
    return nodes


def _connection_view(graph, nodes, medium, wire_circuits=None):
    prefix = "W" if medium == "water" else "E"
    electric = medium == "electric"
    links = []
    for edge in graph.get("edges") or []:
        if not isinstance(edge, dict):
            continue
        source, target = edge.get("from_node"), edge.get("to_node")
        if source not in nodes or target not in nodes:
            continue
        source_port, target_port = edge.get("from_port"), edge.get("to_port")
        first = nodes[source]["ports"].get(source_port)
        second = nodes[target]["ports"].get(target_port)
        known = [bool(port.get("elec")) for port in (first, second) if port is not None]
        if (known and electric not in known) or (not known and electric):
            continue
        circuit = None
        if known == [True, True] and wire_circuits:
            key = json.dumps([source, source_port, target, target_port], ensure_ascii=False, separators=(",", ":"))
            circuit = wire_circuits.get(key)
        links.append({
            "code": f"{prefix}{len(links) + 1:02d}",
            "source": source,
            "target": target,
            "source_key": source_port or "",
            "target_key": target_port or "",
            "source_port": str((first or {}).get("label") or source_port or "未设端口"),
            "target_port": str((second or {}).get("label") or target_port or "未设端口"),
            "check": len(known) != 2 or len(set(known)) > 1,
            "circuit": circuit,
        })
    return links


def valid_wire_circuits(graph, definitions, raw):
    if not isinstance(raw, dict) or not raw:
        return {}
    nodes = _node_view(graph, definitions, {})
    circuits = {}
    for link in _connection_view(graph, nodes, "electric"):
        if link["check"]:
            continue
        key = json.dumps([link["source"], link["source_key"], link["target"], link["target_key"]],
                         ensure_ascii=False, separators=(",", ":"))
        value = raw.get(key)
        if not isinstance(value, dict):
            continue
        label, color = value.get("label"), value.get("color")
        if (not isinstance(label, str) or not isinstance(color, str) or not WIRE_HEX.fullmatch(color)):
            continue
        label = " ".join(WIRE_LABEL_CONTROL.sub("", label).split())
        if label:
            dash = value.get("dash")
            pattern = (tuple(dash) if isinstance(dash, (tuple, list)) and len(dash) == 2
                       and all(type(size) in (int, float) and 0.75 <= size <= 24 for size in dash) else None)
            circuits[key] = (label[:48], color.lower(), pattern)
    return circuits


class WireCircuitLegend(Flowable):
    """Wrap line swatches within either A4 orientation without shrinking the labels."""

    font_size = 8.5
    row_height = 13
    swatch_width = 34
    swatch_gap = 5
    spaceAfter = 6

    def __init__(self, circuits, font):
        super().__init__()
        entries = list(dict.fromkeys(circuits.values()))
        self.items = entries[:16]
        if len(entries) > len(self.items):
            self.items.append((f"另有 {len(entries) - len(self.items)} 种样式", None, None))
        self.font = font

    def wrap(self, available_width, available_height):
        heading = "电线图例"
        self.placed = [(0, 0, heading, None, None)]
        row = 0
        x = self._width(heading) + 12
        for label, color, dash in self.items:
            width = self._width(label) + (self.swatch_width + self.swatch_gap if color else 0)
            if x and x + width > available_width:
                x, row = 0, row + 1
            self.placed.append((x, row, label, color, dash))
            x += width + 15
        self.width = available_width
        self.height = (row + 1) * self.row_height
        return self.width, self.height

    def _width(self, value):
        return pdfmetrics.stringWidth(value, self.font, self.font_size)

    def draw(self):
        canvas = self.canv
        canvas.setFont(self.font, self.font_size)
        canvas.setFillColor(INK)
        for x, row, label, color, dash in self.placed:
            y = self.height - self.row_height * (row + 1) + 4
            if color:
                on, off = dash or DEFAULT_WIRE_SWATCH
                scale = min(1, self.swatch_width / (2 * (on + off)))
                canvas.setStrokeColor(colors.HexColor(color))
                canvas.setLineWidth(1.6)
                canvas.setDash(on * scale, off * scale)
                canvas.line(x, y + 3, x + self.swatch_width, y + 3)
                x += self.swatch_width + self.swatch_gap
            canvas.drawString(x, y, label)


def _water_runs(nodes, links):
    """Follow water routes from the feed, splitting at forks and revisits."""
    incoming = {link["target"] for link in links}
    outgoing = defaultdict(list)
    for link in links:
        outgoing[link["source"]].append(link)
    for branches in outgoing.values():
        branches.sort(key=lambda link: {"perm": 0, "conc": 2}.get(link["source_key"], 1))
    seen = set()
    starts = sorted(nodes, key=lambda key: (nodes[key]["kind"] != "inlet", key in incoming))
    for node in starts:
        pending = list(reversed(outgoing[node]))
        while pending:
            link = pending.pop()
            run = []
            while link["code"] not in seen:
                seen.add(link["code"])
                run.append(link)
                target = link["target"]
                if len(outgoing[target]) != 1 or nodes[target]["kind"] == "ro_mem":
                    pending.extend(reversed([edge for edge in outgoing[target] if edge["code"] not in seen]))
                    break
                link = outgoing[target][0]
            if run:
                yield run


def _water_title(nodes, run):
    first, last = run[0], run[-1]
    kinds = {nodes[link[side]]["kind"] for link in run for side in ("source", "target")}
    if nodes[first["source"]]["kind"] == "inlet":
        return "进水与制水主路"
    if nodes[first["source"]]["kind"] == "ro_mem":
        names = {"perm": "RO 纯水出口", "conc": "RO 浓水出口"}
        if first["source_key"] in names:
            return names[first["source_key"]]
    if kinds & {"flush_valve_2way", "flush_kit"}:
        return "冲洗支路"
    if nodes[last["target"]]["kind"] == "tank":
        return "压力桶支路"
    if nodes[last["target"]]["kind"] == "faucet":
        return "龙头取水支路"
    if nodes[last["target"]]["kind"] in {"drain_outlet", "drain_saddle"}:
        return "排水支路"
    return "水路分支"


def _wire_groups(links):
    """Draw a fan-out only when the schematic wires share an identical terminal."""
    terminals = defaultdict(list)
    for link in links:
        for side in ("source", "target"):
            point = (link[side], link[f"{side}_key"])
            other = "target" if side == "source" else "source"
            terminals[point].append((link, side, other))
    seen = set()
    for incident in sorted(terminals.values(), key=len, reverse=True):
        group = []
        for wire, side, other in incident:
            if wire["code"] not in seen:
                group.append((wire, side, other))
                seen.add(wire["code"])
        if group:
            yield group


def _table(rows, fractions, styles, available_width):
    cells = [
        [_paragraph(value, styles["header" if index == 0 else "cell"]) for value in row]
        for index, row in enumerate(rows)
    ]
    table = Table(cells, colWidths=[available_width * part for part in fractions],
                  repeatRows=1, splitInRow=1, hAlign="LEFT")
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), (colors.white, PANEL)),
        ("LINEBELOW", (0, 0), (-1, -1), 0.45, RULE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    return table


class _SchematicStrip(Flowable):
    pad = 10
    port_in_header = False

    def __init__(self, styles, medium, font, width):
        super().__init__()
        self.width = width
        self.styles = styles
        self.font = font
        self.accent, self.tint = TINTS[medium]
        self.indexed = set()
        self.spaceAfter = 7

    def _card(self, node, port, width):
        caption = _paragraph(node["name"], self.styles["card"])
        _, height = caption.wrap(width - 16, 1000)
        if height > 39.1:
            self.indexed.add(node["id"])
            caption = _paragraph("完整名称见器件对照", self.styles["card"])
            _, height = caption.wrap(width - 16, 1000)
        terminal = _paragraph(port, self.styles["port"])
        port_width = width - (51 if self.port_in_header else 16)
        _, port_height = terminal.wrap(port_width, 1000)
        if port_height > 20.1:
            terminal = _paragraph("接口详见连线表", self.styles["port"])
            _, port_height = terminal.wrap(port_width, 1000)
        return node["code"], caption, height, terminal, port_height

    def _height(self, card):
        if self.port_in_header:
            return 15 + card[2] + max(11, card[4])
        return 25 + card[2] + card[4]

    def _panel(self, title=None):
        canvas = self.canv
        canvas.setFillColor(PANEL)
        canvas.roundRect(0, 0, self.width, self.height, 6, fill=1, stroke=0)
        if title:
            canvas.setFillColor(self.accent)
            canvas.setFont(self.font, 9)
            canvas.drawString(self.pad, self.height - 15, title)

    def _line(self, x1, x2, y, code, arrow=False, color=None, dash=None):
        canvas = self.canv
        paint = colors.HexColor(color) if color else self.accent
        canvas.setStrokeColor(paint)
        canvas.setFillColor(paint)
        canvas.setLineWidth(1.0)
        if dash:
            canvas.setDash(*dash)
        canvas.line(x1, y, x2, y)
        if dash:
            canvas.setDash()
        if code:
            canvas.setFont("Helvetica", 6.7)
            canvas.drawCentredString((x1 + x2) / 2, y + 4, code)
        if arrow:
            path = canvas.beginPath()
            path.moveTo(x2, y)
            path.lineTo(x2 - 4, y + 2.6)
            path.lineTo(x2 - 4, y - 2.6)
            path.close()
            canvas.drawPath(path, stroke=0, fill=1)

    def _draw_card(self, card, x, y, width, height):
        canvas = self.canv
        code, caption, text_height, terminal, port_height = card
        top = y + height
        canvas.setFillColor(colors.white)
        canvas.setStrokeColor(RULE)
        canvas.setLineWidth(0.6)
        canvas.roundRect(x, y, width, height, 4, fill=1, stroke=1)
        canvas.setFillColor(self.tint)
        canvas.roundRect(x + 7, top - 16, 29, 11, 2, fill=1, stroke=0)
        canvas.setFillColor(self.accent)
        canvas.setFont("Helvetica-Bold", 8)
        canvas.drawCentredString(x + 21.5, top - 13, code)
        if self.port_in_header:
            terminal.drawOn(canvas, x + 43, top - 5 - port_height)
            caption.drawOn(canvas, x + 8, top - 10 - max(11, port_height) - text_height)
        else:
            caption.drawOn(canvas, x + 8, top - 20 - text_height)
            terminal.drawOn(canvas, x + 8, y + 4)


class _WaterStrip(_SchematicStrip):
    gap = 26

    def __init__(self, title, links, nodes, styles, font, width):
        super().__init__(styles, "water", font, width)
        self.title = title
        self.links = links
        count = len(links) + 1
        self.card_width = (width - self.pad * 2 - self.gap * (count - 1)) / count
        ids = [links[0]["source"], *(link["target"] for link in links)]
        self.cards = []
        for index, node_id in enumerate(ids):
            ports = []
            if index:
                ports.append(links[index - 1]["target_port"])
            if index < len(links):
                ports.append(links[index]["source_port"])
            self.cards.append(self._card(nodes[node_id], " / ".join(ports), self.card_width))
        self.body_height = max(map(self._height, self.cards))
        self.height = self.body_height + 32

    def draw(self):
        self._panel(self.title)
        step = self.card_width + self.gap
        y = self.pad + self.body_height / 2
        for index, link in enumerate(self.links):
            start = self.pad + index * step + self.card_width
            self._line(start + 1, start + self.gap - 1, y, link["code"], arrow=True)
        for index, card in enumerate(self.cards):
            self._draw_card(card, self.pad + index * step, self.pad, self.card_width, self.body_height)


class _WireStrip(_SchematicStrip):
    gap = 78
    row_gap = 5
    port_in_header = True

    def __init__(self, group, nodes, styles, font, width):
        super().__init__(styles, "electric", font, width)
        self.group = group
        self.card_width = (width - 2 * self.pad - self.gap) / 2
        wire, common, _ = group[0]
        self.common = self._card(nodes[wire[common]], wire[f"{common}_port"], self.card_width)
        self.ends = [self._card(nodes[link[side]], link[f"{side}_port"], self.card_width)
                     for link, _, side in group]
        self.row_height = max(map(self._height, [self.common, *self.ends]))
        self.height = self.pad * 2 + len(group) * self.row_height + (len(group) - 1) * self.row_gap

    def draw(self):
        self._panel()
        left = self.pad + self.card_width
        junction = left + 18
        right = left + self.gap
        centers = [self.height - self.pad - self.row_height / 2 - index * (self.row_height + self.row_gap)
                   for index in range(len(self.group))]
        middle = (centers[0] + centers[-1]) / 2
        if len(centers) > 1:
            branches = {wire["circuit"][1:] if wire["circuit"] else (None, None) for wire, _, _ in self.group}
            shared_color, shared_dash = next(iter(branches)) if len(branches) == 1 else ("#647486", None)
            self._line(left, junction, middle, None, color=shared_color, dash=shared_dash)
            if shared_dash:
                self.canv.setDash(*shared_dash)
            self.canv.line(junction, centers[-1], junction, centers[0])
            if shared_dash:
                self.canv.setDash()
            self.canv.circle(junction, middle, 1.65, fill=1, stroke=0)
        for c, card, (wire, _, _) in zip(centers, self.ends, self.group, strict=True):
            color, dash = wire["circuit"][1:] if wire["circuit"] else (None, None)
            self._line(junction if len(centers) > 1 else left, right, c, wire["code"], color=color, dash=dash)
            self._draw_card(card, right, c - self.row_height / 2, self.card_width, self.row_height)
        self._draw_card(self.common, self.pad, middle - self.row_height / 2, self.card_width, self.row_height)


def build_schematic(graph, definitions, medium, component_labels=None, font_name="STSong-Light", available_width=500,
                    wire_circuits=None):
    """Return vector topology and printable endpoint tables for a single medium."""
    if medium not in TINTS:
        raise ValueError(f"unknown schematic medium: {medium}")
    styles = _styles(font_name)
    nodes = _node_view(graph or {}, definitions, component_labels or {})
    links = _connection_view(graph or {}, nodes, medium, wire_circuits)
    linked = {link[end] for link in links for end in ("source", "target")}
    electric = medium == "electric"
    nodes = {
        key: node for key, node in nodes.items()
        if key in linked or any(bool(port.get("elec")) == electric for port in node["ports"].values())
    }
    if not nodes:
        return [_paragraph("方案中没有该类器件或连接。", styles["body"])]
    valid_links = [link for link in links if not link["check"]]
    strips = []
    if electric:
        for group in _wire_groups(valid_links):
            for index in range(0, len(group), 4):
                strips.append(_WireStrip(group[index:index + 4], nodes, styles, font_name, available_width))
    else:
        per_row = max(1, min(3, int((available_width + 6) / 120) - 1))
        for run in _water_runs(nodes, valid_links):
            title = _water_title(nodes, run)
            for index in range(0, len(run), per_row):
                current = run[index:index + per_row]
                label = f"{title} · 续接 {nodes[current[0]['source']]['code']}" if index else title
                strips.append(_WaterStrip(label, current, nodes, styles, font_name, available_width))
    explanation = (
        "箭头沿方案水路连接方向。相同 C 编号表示同一器件，可据此接读跨排和分支。W 编号对应下方接口表。"
        if not electric else "同一端子的多根线集中显示。按 C 编号及端子名接读各组，E 编号对应下方接线表。"
    )
    story = [_paragraph(explanation, styles["body"])] if strips else []
    if electric and wire_circuits:
        story.append(WireCircuitLegend(wire_circuits, font_name))
    story.extend(strips)
    indexed = {node_id for strip in strips for node_id in strip.indexed}
    if indexed:
        story.extend((CondPageBreak(75), _paragraph("器件对照", styles["subtitle"])))
        story.append(_table([["器件编号", "完整名称"], *[[node["code"], node["name"]] for key, node in nodes.items()
                                                     if key in indexed]],
                            (0.19, 0.81), styles, available_width))
    unconnected = [node for key, node in nodes.items() if key not in linked]
    if unconnected:
        story.extend((CondPageBreak(75), _paragraph("未接线器件" if electric else "未接管器件", styles["subtitle"])))
        story.append(_table([["器件编号", "完整名称"], *[[node["code"], node["name"]] for node in unconnected]],
                            (0.19, 0.81), styles, available_width))
    if links:
        story.extend((CondPageBreak(75), _paragraph("电气端子连线表" if electric else "水路接口连线表", styles["subtitle"])))
        cells = [["连线编号", "起点器件" if not electric else "器件一", "接口" if not electric else "端子",
                  "终点器件" if not electric else "器件二", "接口" if not electric else "端子"]]
        for link in links:
            start, end = nodes[link["source"]], nodes[link["target"]]
            cells.append([
                link["code"] + (f"\n{link['circuit'][0]}" if link["circuit"] else "")
                + ("\n待核对" if link["check"] else ""),
                f"{start['code']} · {start['name']}", link["source_port"],
                f"{end['code']} · {end['name']}", link["target_port"],
            ])
        story.append(_table(cells, (0.115, 0.29, 0.145, 0.29, 0.16), styles, available_width))
    else:
        story.append(_paragraph("当前未记录连线。", styles["body"]))
    return story
