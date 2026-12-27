"""Vector charts for the report's dynamic simulation chapter."""

from reportlab.graphics.shapes import Circle, Drawing, Line, PolyLine, Rect, String
from reportlab.lib import colors

from simulation_export import finite, mapping


INK = colors.HexColor("#152C43")
MUTED = colors.HexColor("#526679")
GRID = colors.HexColor("#DBE6EC")
PANEL = colors.HexColor("#F6F9FB")
TEAL = colors.HexColor("#007D78")
BLUE = colors.HexColor("#345E9C")
RED = colors.HexColor("#B14C27")
VIOLET = colors.HexColor("#7751A2")
OCHRE = colors.HexColor("#89661B")
GREEN = colors.HexColor("#247251")


def _scalar(key):
    return lambda row: row.get(key)


def _flow(key):
    return lambda row: mapping(row.get("flows_lmin")).get(key)


def _quality(key):
    return lambda row: mapping(row.get("quality")).get(key)


def _active(row, field, keys=None):
    values = mapping(row.get(field))
    states = [value for key, value in values.items() if keys is None or key in keys]
    return int(any(states)) if states else None


def _chart_panels(flush_valves):
    return (
        ("压力桶表压 (bar)", (("桶表压", TEAL, _scalar("tank_pressure_bar")),), "range"),
        ("储水量 (L)", (("桶内储水", BLUE, _scalar("tank_volume_l")),), "range"),
        ("进水、膜产水及桶净流量 (L/min)",
         (("进水", BLUE, _flow("inlet")), ("膜产水", GREEN, _flow("membrane")),
          ("桶净流量", TEAL, _flow("tank"))), "zero"),
        ("取水、排水及冲洗流量 (L/min)",
         (("龙头取水", VIOLET, _flow("faucet")), ("排水", RED, _flow("waste")),
          ("冲洗", OCHRE, _flow("flush"))), "zero"),
        ("桶水 TDS (ppm)", (("桶水 TDS", TEAL, _scalar("tank_tds_ppm")),), "range"),
        ("泵与冲洗阀运行状态", (("任一泵运行", BLUE, lambda row: _active(row, "pumps")),
                                 ("任一冲洗阀开启", OCHRE, lambda row: _active(row, "valves", flush_valves))), "step"),
    )


def _path(drawing, points, color, dash):
    if len(points) == 2:
        drawing.add(Circle(*points, 1.4, strokeColor=None, fillColor=color))
    elif points:
        drawing.add(PolyLine(points, strokeColor=color, strokeWidth=1.1, strokeDashArray=dash))


def _series(drawing, rows, getter, color, dash, step, x_of, y_of):
    points = []
    for row in rows:
        value = getter(row)
        if not finite(value):
            _path(drawing, points, color, dash)
            points = []
            continue
        x, y = x_of(row["time_s"]), y_of(value)
        if step and points:
            points.extend((x, points[-1]))
        points.extend((x, y))
    _path(drawing, points, color, dash)


def _panel(drawing, left, width, panel, samples, end, font):
    title, series, scale_mode = panel
    height = drawing.height - 6
    drawing.add(Rect(left, 3, width, height, fillColor=PANEL, strokeColor=GRID, strokeWidth=0.45))
    drawing.add(String(left + 9, height - 12, title, fillColor=INK, fontName=font, fontSize=9))
    values = [get(row) for _, _, get in series for row in samples]
    known = [value for value in values if finite(value)]
    if not known:
        drawing.add(String(left + width / 2, height / 2, "暂无可绘制的数据", textAnchor="middle",
                           fillColor=MUTED, fontName=font, fontSize=8))
        return

    minimum, maximum = min(known), max(known)
    if scale_mode == "step":
        minimum, maximum = 0, 1
    elif scale_mode == "zero":
        minimum, maximum = min(0, minimum), max(0, maximum)
        if minimum == maximum:
            maximum = 1
    elif maximum < 1e100 and minimum >= 0:
        margin = max((maximum - minimum) * 0.12, maximum * 0.005, 1e-4)
        minimum, maximum = max(0, minimum - margin), maximum + margin
    elif minimum == maximum:
        maximum = 1 if maximum == 0 else maximum * (1.01 if maximum > 0 else 0.99)
    plot_left, plot_right = left + 37, left + width - 15
    bottom, top = 27, height - 34
    scale = max(abs(minimum), abs(maximum), 1)
    lower, upper = minimum / scale, maximum / scale

    def x_of(seconds):
        return plot_left + (plot_right - plot_left) * (seconds / (end or 1))

    def y_of(value):
        return bottom + (top - bottom) * ((value / scale - lower) / (upper - lower))

    for tick in ([0, 1] if scale_mode == "step" else [minimum, maximum / 2 + minimum / 2, maximum]):
        y = y_of(tick)
        drawing.add(Line(plot_left, y, plot_right, y, strokeColor=GRID, strokeWidth=0.45))
        drawing.add(String(plot_left - 5, y - 2, f"{tick:.3g}", textAnchor="end", fillColor=MUTED,
                           fontName="Helvetica", fontSize=7))
    for tick, anchor in ((0, "start"), (end / 2, "middle"), (end, "end")) if end else ((0, "start"),):
        drawing.add(String(x_of(tick), 16, f"{tick:.4g}", textAnchor=anchor, fillColor=MUTED,
                           fontName="Helvetica", fontSize=7))
    drawing.add(String(plot_right, 7, "时间 (s)", textAnchor="end", fillColor=MUTED, fontName=font, fontSize=7))

    legend = plot_left
    for index, (label, color, getter) in enumerate(series):
        dash = [3, 2] if index and index == len(series) - 1 else None
        drawing.add(Line(legend, height - 24, legend + 9, height - 24, strokeColor=color, strokeWidth=1.5,
                         strokeDashArray=dash))
        drawing.add(String(legend + 12, height - 26, label, fillColor=INK, fontName=font, fontSize=7))
        legend += 60
        _series(drawing, samples, getter, color, dash, scale_mode == "step", x_of, y_of)


def dynamic_chart_rows(samples, width, font, flush_valves):
    """Return rows of two charts so the report may paginate each pair independently."""
    gap = 8
    panel_width = (width - gap) / 2
    end = samples[-1]["time_s"]
    panels = _chart_panels(flush_valves)
    if any(isinstance(sample.get("quality"), dict) for sample in samples):
        panels += (
            ("水质预测 (ppm)", (("取水 TDS", VIOLET, _quality("faucet_tds_ppm")),
                              ("膜纯水侧", TEAL, _quality("permeate_tds_ppm")),
                              ("冲洗支路", OCHRE, _quality("flush_tds_ppm"))), "range"),
            ("膜进水侧水质 (ppm)", (("膜进水侧", BLUE, _quality("feed_tds_ppm")),), "range"),
        )
    for index in range(0, len(panels), 2):
        row = Drawing(width, 119)
        _panel(row, 0, panel_width, panels[index], samples, end, font)
        _panel(row, panel_width + gap, panel_width, panels[index + 1], samples, end, font)
        yield row
