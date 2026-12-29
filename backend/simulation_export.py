"""Validate selected runs and serialize complete dynamic data for design exports."""

import csv
import io
import math
import unicodedata


MODE_LABELS = {
    "assembly": "三维装配 · 实际管长、内径与高差",
    "schematic": "原理图 · 逻辑水路",
}
STATUS_LABELS = {"completed": "已完成", "stopped": "提前停止", "cancelled": "已取消"}
EVENT_LABELS = {
    "external_change": "工况切换", "contact_change": "触点切换", "pump_start": "泵启动", "pump_stop": "泵停止",
    "valve_change": "阀门切换", "tank_empty": "排空", "tank_charging": "开始储水", "rated_pressure": "达到压力或储量上限",
    "relay_change": "继电器触点切换", "control_output_change": "电脑板输出切换",
    "electrical_power_change": "供电切换", "electrical_signal_change": "输入信号切换", "relay_coil_change": "线圈通断",
}
CONTROL_LABELS = {"o_pump": "泵输出", "o_inlet": "进水阀输出", "o_flush": "冲洗阀输出", "contact": "COM/NO 触点"}
ELECTRICAL_LABELS = {
    "powered": "供电 (1=通电)", "signal": "IN 信号 (1=有效)", "coil": "线圈 (1=通电)", "contact": "触点",
    "o_pump": "泵输出 (1=开启)", "o_inlet": "进水阀输出 (1=开启)", "o_flush": "冲洗阀输出 (1=开启)",
}
RELAY_CONTACT_TEXT = {"no": "COM → NO", "nc": "COM → NC", "open": "COM 与 NO 断开"}
FLOW_COLUMNS = (
    ("tank", "桶净流量"), ("inlet", "进水"), ("membrane", "膜产水"), ("faucet", "龙头取水"),
    ("waste", "排水"), ("flush", "冲洗"),
)
TANK_COLUMNS = (
    ("tank_volume_l", "桶储水量 (L)"), ("tank_pressure_bar", "桶表压 (bar)"),
    ("tank_port_pressure_bar", "桶口表压 (bar)"), ("tank_tds_ppm", "桶水 TDS (ppm)"), ("tank_salt_mg", "桶盐量 (mg)"),
)
QUALITY_COLUMNS = (
    ("faucet_tds_ppm", "取水 TDS (ppm)"), ("permeate_tds_ppm", "膜纯水侧 TDS (ppm)"),
    ("feed_tds_ppm", "膜进水侧 TDS (ppm)"), ("flush_tds_ppm", "冲洗支路 TDS (ppm)"),
    ("faucet_flow_lmin", "实际取水流量 (L/min)"), ("product_volume_l", "纯水侧滞留水 (L)"),
    ("flush_flow_lmin", "实际冲洗流量 (L/min)"),
)
PHASE_LABELS = {"before": "切换前", "after": "切换后"}
ACTION_LABELS = {"make_water": "制水", "standby": "待机", "pure_flush": "纯水冲洗", "flushing": "冲洗"}


def finite(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def mapping(value):
    return value if isinstance(value, dict) else {}


def selected_runs(payload):
    """None keeps the pre-history contract. An explicit empty list selects no runs."""
    if "simulation_runs" not in payload:
        return None
    runs = payload["simulation_runs"]
    if not isinstance(runs, list):
        raise ValueError("仿真结果选择无效")
    ids = set()
    for run in runs:
        if not isinstance(run, dict):
            raise ValueError("仿真结果数据无效")
        identifier, name = run.get("id"), run.get("name")
        if (not isinstance(identifier, str) or not identifier.strip() or identifier in ids
                or not isinstance(name, str) or not name.strip()
                or run.get("kind") not in ("steady", "dynamic")
                or run.get("mode") not in ("schematic", "assembly")
                or not isinstance(run.get("result"), dict)
                or "created_at" in run and not isinstance(run["created_at"], str)
                or "graph" in run and not isinstance(run["graph"], dict)):
            raise ValueError("仿真结果数据无效或重复")
        ids.add(identifier)
        if run["kind"] == "dynamic":
            for key in ("samples", "events"):
                rows = run["result"].get(key)
                if not isinstance(rows, list) or any(not isinstance(row, dict) or not finite(row.get("time_s"))
                                                     or row["time_s"] < 0 for row in rows):
                    raise ValueError("动态仿真时间序列或事件时间无效")
            samples = run["result"]["samples"]
            if any(a["time_s"] > b["time_s"] for a, b in zip(samples, samples[1:])):
                raise ValueError("动态仿真样本时间顺序无效")
    return runs


def run_labels(run, library):
    definitions = {entry.get("id"): entry.get("name") for entry in library.get("components", ())}
    graph = mapping(run.get("graph"))
    nodes = graph.get("nodes")
    placements = mapping(mapping(graph.get("assembly")).get("placements"))
    if not isinstance(nodes, list):
        return {}
    result = {}
    for node in nodes:
        node = mapping(node)
        key, part = node.get("id"), node.get("component_id")
        if not isinstance(key, str):
            continue
        custom_name = mapping(placements.get(key)).get("name")
        name = custom_name or (definitions.get(part) if isinstance(part, str) else None)
        result[key] = f"{name} · {key}" if name else key
    return result


def event_label(row):
    kind = row.get("kind")
    return EVENT_LABELS.get(kind, kind) if isinstance(kind, str) else "-"


def event_state(value):
    if value is None:
        return ""
    if isinstance(value, bool):
        return "开" if value else "关"
    if isinstance(value, dict):
        contact = value.get("contact")
        pressure = value.get("pressure_bar")
        return f"{'触点未知' if contact is None else '触点闭合' if contact is True else '触点断开'} · " + (
            f"{pressure:.4f}".rstrip("0").rstrip(".") + " bar" if finite(pressure) else "感压未知"
        )
    return ACTION_LABELS.get(value, value) if isinstance(value, str) else value


def csv_cell(value):
    if not isinstance(value, str):
        return value
    significant = value
    for index, char in enumerate(value):
        if not char.isspace() and unicodedata.category(char) not in ("Cc", "Cf"):
            significant = value[index:]
            break
    if value.startswith(("\t", "\r", "\n")) or significant.startswith(tuple("=+-@＝＋－＠")):
        return "'" + value
    return value


def _csv(rows):
    output = io.StringIO(newline="")
    writer = csv.writer(output, quoting=csv.QUOTE_ALL)
    writer.writerows([csv_cell(value) for value in row] for row in rows)
    return output.getvalue().encode("utf-8-sig")


def _step(value):
    return int(value) if isinstance(value, bool) else None


def _electrical_value(device, key):
    return mapping(device.get('outputs')).get(key, device.get(key))


def _electrical_columns(samples):
    known = {}
    for row in samples:
        for node, device in mapping(row.get('electrical_status')).items():
            fields = known.setdefault(node, set())
            fields.update(key for key in ELECTRICAL_LABELS if _electrical_value(mapping(device), key) is not None)
    return [(node, key) for node in sorted(known) for key in ELECTRICAL_LABELS if key in known[node]]


def _electrical_cell(status, node, key):
    value = _electrical_value(mapping(status.get(node)), key)
    if key == 'contact':
        return RELAY_CONTACT_TEXT.get(value) if isinstance(value, str) else None
    return _step(value)


def _series_rows(samples, labels):
    def ids(field):
        return sorted({key for row in samples for key in mapping(row.get(field))})

    pumps, valves, switches, flush_sources = (ids(key) for key in ("pumps", "valves", "switches", "flush_source_tds_ppm"))
    branches = ids("component_flows_lmin")
    quality_columns = QUALITY_COLUMNS if any(isinstance(row.get("quality"), dict) for row in samples) else ()
    relays = ids("relay_closed")
    controls = sorted({(node, channel) for row in samples for node, rules in mapping(row.get("control_rules")).items()
                       for channel in mapping(rules)})
    changeovers = {(node, channel) for row in samples for node, rules in mapping(row.get("control_rules")).items()
                   for channel, state in mapping(rules).items() if mapping(state).get("mode")}
    electrical = _electrical_columns(samples)
    yield ["时间 (s)", "采样相位", *(label for _, label in TANK_COLUMNS),
           *(f"{label} (L/min)" for _, label in FLOW_COLUMNS),
           *(f"泵 {labels.get(key, key)} (1=运行)" for key in pumps),
           *(f"阀 {labels.get(key, key)} (1=开)" for key in valves),
           *(label for key in switches for label in
             (f"开关 {labels.get(key, key)} (1=闭合)", f"感压 {labels.get(key, key)} (bar)")),
           *(f"冲洗进水 {labels.get(key, key)} TDS (ppm)" for key in flush_sources),
           "最大水力求解残差", *(f"流路 {key} (L/min)" for key in branches),
           *(label for _, label in quality_columns),
           *(f"继电器 {labels.get(key, key)} (1=闭合)" for key in relays),
           *(f"{labels.get(node, node)} {CONTROL_LABELS.get(channel, channel)} {label}"
             for node, channel in controls for label in ("触发 (1=是)", "状态 (1=接通)", "延时 (s)",
                                                       "下一计时时刻 (s)" if (node, channel) in changeovers else "接通时刻 (s)")),
           *(f"{labels.get(node, node)} {ELECTRICAL_LABELS[key]}" for node, key in electrical)]
    for row in samples:
        flows = mapping(row.get("flows_lmin"))
        switch = mapping(row.get("switches"))
        phase = row.get("phase")
        control = mapping(row.get("control_rules"))
        circuit = mapping(row.get("electrical_status"))
        states = (mapping(mapping(control.get(node)).get(channel)) for node, channel in controls)
        yield [row["time_s"], PHASE_LABELS.get(phase) if isinstance(phase, str) else None,
               *(row.get(key) for key, _ in TANK_COLUMNS), *(flows.get(key) for key, _ in FLOW_COLUMNS),
               *(_step(mapping(row.get("pumps")).get(key)) for key in pumps),
               *(_step(mapping(row.get("valves")).get(key)) for key in valves),
               *(value for key in switches for value in (_step(mapping(switch.get(key)).get("contact")),
                                                        mapping(switch.get(key)).get("pressure_bar"))),
               *(mapping(row.get("flush_source_tds_ppm")).get(key) for key in flush_sources),
               row.get("residual_max"), *(mapping(row.get("component_flows_lmin")).get(key) for key in branches),
               *(mapping(row.get("quality")).get(key) for key, _ in quality_columns),
               *(_step(mapping(row.get("relay_closed")).get(key)) for key in relays),
               *(value for state in states for value in (_step(state.get("condition")), _step(state.get("energized")),
                                                         state.get("delay_s"), state.get("due_s"))),
               *(_electrical_cell(circuit, node, key) for node, key in electrical)]


def _event_rows(events, labels):
    yield ["时间 (s)", "事件", "元件 ID", "元件", "切换前", "切换后", "原因"]
    for row in events:
        key = row.get("component_id")
        yield [row["time_s"], event_label(row), key, labels.get(key, key) if isinstance(key, str) else None,
               event_state(row.get("before")), event_state(row.get("after")), row.get("reason")]


def dynamic_csv(run, library):
    labels = run_labels(run, library)
    result = run["result"]
    return _csv(_series_rows(result["samples"], labels)), _csv(_event_rows(result["events"], labels))
