"""Printable logical water and electrical views with exact terminal references."""

from collections import defaultdict
from heapq import heappop, heappush
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import Flowable, Paragraph, Spacer, Table, TableStyle


INK = colors.HexColor("#152C43")
MUTED = colors.HexColor("#647486")
RULE = colors.HexColor("#DCE5EB")
PANEL = colors.HexColor("#F5F8FA")
TINTS = {
    "water": (colors.HexColor("#007D78"), colors.HexColor("#E4F3F0")),
    "electric": (colors.HexColor("#875713"), colors.HexColor("#F7EDD9")),
}


def _paragraph(text, style):
    value = escape(str(text).replace("−", "-")).replace("\n", "<br/>")
    return Paragraph(value, style)


def _styles(font):
    return {
        "body": ParagraphStyle("diagram-body", fontName=font, fontSize=9, leading=13,
                               textColor=MUTED, wordWrap="CJK", spaceAfter=5),
        "card": ParagraphStyle("diagram-card", fontName=font, fontSize=10, leading=13,
                               textColor=INK, wordWrap="CJK"),
        "links": ParagraphStyle("diagram-links", fontName=font, fontSize=8, leading=10,
                                textColor=MUTED, wordWrap="CJK"),
        "cell": ParagraphStyle("diagram-cell", fontName=font, fontSize=9, leading=12,
                               textColor=INK, wordWrap="CJK"),
        "header": ParagraphStyle("diagram-table-header", fontName=font, fontSize=9, leading=12,
                                 textColor=colors.white, wordWrap="CJK"),
        "subtitle": ParagraphStyle("diagram-subtitle", fontName=font, fontSize=11, leading=16,
                                   textColor=INK, spaceBefore=9, spaceAfter=4,
                                   keepWithNext=True),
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
            "code": f"C{number:02d}",
            "order": number,
            "name": str(labels.get(node_id) or definition.get("name") or node.get("component_id") or node_id),
            "ports": {port["id"]: port for port in (definition.get("ports") or []) if port.get("id")},
        }
    return nodes


def _connection_view(graph, nodes, medium):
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
        links.append({
            "code": f"{prefix}{len(links) + 1:02d}",
            "source": source,
            "target": target,
            "source_port": str((first or {}).get("label") or source_port or "未设端口"),
            "target_port": str((second or {}).get("label") or target_port or "未设端口"),
            "check": len(known) != 2 or len(set(known)) > 1,
        })
    return links


def _flow_order(nodes, links):
    incoming = dict.fromkeys(nodes, 0)
    next_nodes = defaultdict(list)
    for link in links:
        if link["check"]:
            continue
        source, target = link["source"], link["target"]
        if source == target:
            continue
        next_nodes[source].append(target)
        incoming[target] += 1
    queue = []
    for node_id, count in incoming.items():
        if count == 0:
            heappush(queue, (nodes[node_id]["order"], node_id))
    forward = []
    while queue:
        _, node_id = heappop(queue)
        forward.append(node_id)
        for target in next_nodes[node_id]:
            incoming[target] -= 1
            if incoming[target] == 0:
                heappush(queue, (nodes[target]["order"], target))
    ordered = set(forward)
    return forward + [node_id for node_id in nodes if node_id not in ordered]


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
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    return table


class _TopologyPanel(Flowable):
    """Vector cards and local connectors. Encoded cross-references replace crossing wires."""

    card_height = 76
    row_gap = 9
    col_gap = 17
    panel_pad = 9

    def __init__(self, rows, max_columns, nodes, incident, local_links, medium, styles, font, width):
        super().__init__()
        self.width = width
        self.height = self.panel_pad * 2 + len(rows) * self.card_height + (len(rows) - 1) * self.row_gap
        self.rows = rows
        self.nodes = nodes
        self.incident = incident
        self.local_links = local_links
        self.medium = medium
        self.styles = styles
        self.font = font
        self.accent, self.tint = TINTS[medium]
        self.card_width = (width - self.panel_pad * 2 - (max_columns - 1) * self.col_gap) / max_columns

    def _caption(self, node):
        caption = _paragraph(node["name"], self.styles["card"])
        _, height = caption.wrap(self.card_width - 14, 1000)
        if height > 26.1:
            caption = _paragraph("完整名称见器件对照", self.styles["card"])
            _, height = caption.wrap(self.card_width - 14, 1000)
        return caption, height

    def requires_index(self, node_id):
        return self._caption(self.nodes[node_id])[0].getPlainText() == "完整名称见器件对照"

    def _draw_link(self, x1, x2, y, forward):
        canvas = self.canv
        canvas.setStrokeColor(self.accent)
        canvas.setFillColor(self.accent)
        canvas.setLineWidth(1.2)
        canvas.line(x1, y, x2, y)
        if forward is None:
            return
        tip, stem = (x2, -4.0) if forward else (x1, 4.0)
        path = canvas.beginPath()
        path.moveTo(tip, y)
        path.lineTo(tip + stem, y + 2.8)
        path.lineTo(tip + stem, y - 2.8)
        path.close()
        canvas.drawPath(path, stroke=0, fill=1)

    def _draw_card(self, node, x, y):
        canvas = self.canv
        top = y + self.card_height
        canvas.setFillColor(colors.white)
        canvas.setStrokeColor(RULE)
        canvas.setLineWidth(0.55)
        canvas.roundRect(x, y, self.card_width, self.card_height, 5, fill=1, stroke=1)
        canvas.setFillColor(self.tint)
        canvas.roundRect(x + 7, top - 20, 29, 12, 3, fill=1, stroke=0)
        canvas.setFillColor(self.accent)
        canvas.setFont(self.font, 9)
        canvas.drawCentredString(x + 21.5, top - 17, node["code"])
        caption, height = self._caption(node)
        caption.drawOn(canvas, x + 7, top - 24 - height)
        incoming, outgoing = self.incident[node["id"]]
        if self.medium == "water":
            tags = ([f"入 {' / '.join(incoming)}"] if incoming else []) + ([f"出 {' / '.join(outgoing)}"] if outgoing else [])
        else:
            tags = [f"线 {' / '.join(dict.fromkeys(incoming + outgoing))}"] if incoming or outgoing else []
        labels = _paragraph("\n".join(tags) or "未连接", self.styles["links"])
        _, label_height = labels.wrap(self.card_width - 14, 1000)
        if label_height > 20.1:
            labels = _paragraph(f"{len(set(incoming + outgoing))} 条连接 · 见连线表", self.styles["links"])
            _, label_height = labels.wrap(self.card_width - 14, 1000)
        labels.drawOn(canvas, x + 7, y + 4 if label_height > 10.1 else y + 7)

    def draw(self):
        canvas = self.canv
        canvas.setFillColor(PANEL)
        canvas.roundRect(0, 0, self.width, self.height, 7, fill=1, stroke=0)
        for index, row in enumerate(self.rows):
            y = self.height - self.panel_pad - self.card_height - index * (self.card_height + self.row_gap)
            step = self.card_width + self.col_gap
            for col, (a, b) in enumerate(zip(row, row[1:])):
                ab, ba = (a, b) in self.local_links, (b, a) in self.local_links
                if ab or ba:
                    left = self.panel_pad + col * step + self.card_width + 1.5
                    direction = ab if self.medium == "water" and ab != ba else None
                    self._draw_link(left, left + self.col_gap - 3, y + self.card_height / 2, direction)
            for col, node_id in enumerate(row):
                self._draw_card(self.nodes[node_id], self.panel_pad + col * step, y)


def build_schematic(graph, definitions, medium, component_labels=None, font_name="STSong-Light", available_width=500):
    """Return vector topology and printable endpoint tables for a single medium."""
    if medium not in TINTS:
        raise ValueError(f"unknown schematic medium: {medium}")
    styles = _styles(font_name)
    nodes = _node_view(graph or {}, definitions, component_labels or {})
    links = _connection_view(graph or {}, nodes, medium)
    linked = {link[end] for link in links for end in ("source", "target")}
    electric = medium == "electric"
    nodes = {
        key: node for key, node in nodes.items()
        if key in linked or any(bool(port.get("elec")) == electric for port in node["ports"].values())
    }
    if not nodes:
        return [_paragraph("方案中没有该类器件或连接。", styles["body"])]
    if electric:
        ordered = list(dict.fromkeys([*(link[end] for link in links for end in ("source", "target")), *nodes]))
    else:
        ordered = _flow_order(nodes, links)
    columns = min(len(nodes), max(1, min(4, int((available_width + 17) / 118))))
    rows = [ordered[index:index + columns] for index in range(0, len(ordered), columns)]
    incident = {node_id: ([], []) for node_id in nodes}
    for link in links:
        incident[link["source"]][1].append(link["code"])
        incident[link["target"]][0].append(link["code"])
    local_links = {(link["source"], link["target"]) for link in links if not link["check"]}
    explanation = (
        "W 编号对应水路连接。相邻器件间的箭头表示直接连接，跨排和分支按连线表核对两端接口。"
        if not electric else
        "E 编号对应电气连接。相邻器件间的线段表示直接相连，具体端子和跨排连接以连线表为准。"
    )
    story = [_paragraph(explanation, styles["body"])]
    indexed = []
    for index in range(0, len(rows), 3):
        panel_rows = rows[index:index + 3]
        panel = _TopologyPanel(panel_rows, columns, nodes, incident, local_links, medium,
                               styles, font_name, available_width)
        story.extend((panel, Spacer(1, 7)))
        indexed.extend(node_id for row in panel_rows for node_id in row if panel.requires_index(node_id))
    if indexed:
        story.append(_paragraph("器件对照", styles["subtitle"]))
        story.append(_table([["器件编号", "完整名称"], *[[nodes[key]["code"], nodes[key]["name"]] for key in indexed]],
                            (0.19, 0.81), styles, available_width))
    if links:
        story.append(_paragraph("电气端子连线表" if electric else "水路接口连线表", styles["subtitle"]))
        cells = [["连线编号", "起点器件" if not electric else "器件一", "接口" if not electric else "端子",
                  "终点器件" if not electric else "器件二", "接口" if not electric else "端子"]]
        for link in links:
            start, end = nodes[link["source"]], nodes[link["target"]]
            cells.append([
                link["code"] + ("\n待核对" if link["check"] else ""),
                f"{start['code']} · {start['name']}", link["source_port"],
                f"{end['code']} · {end['name']}", link["target_port"],
            ])
        story.append(_table(cells, (0.115, 0.29, 0.145, 0.29, 0.16), styles, available_width))
    else:
        story.append(_paragraph("当前未记录连线。", styles["body"]))
    return story
