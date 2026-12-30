"""Validate and normalize a pressure-tank dynamic simulation request."""

import hashlib
import json
import math
from copy import deepcopy
from decimal import Decimal

from tank_physics import LITERS_PER_US_GALLON, TankModel, TankState


SWITCH_TYPES = {"high_switch", "low_switch"}
EVENT_PARAMETERS = {
    "faucet": {"open_pct", "q_rated"},
    "inlet": {"p_in", "tds_in"},
    "flush_valve_2way": {"open"},
    "flush_kit": {"open_pct"},
    "controller": {"action"},
    "power": {"enabled"},
}
MAX_DURATION_S = 24 * 60 * 60
MAX_SAMPLES = 5000
MAX_EVENTS = 2000


def _mapping(value, label):
    if not isinstance(value, dict):
        raise ValueError(f"{label}必须为对象")
    return value


def _number(value, label, low=None, high=None):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label}必须为有限数值")
    try:
        value = float(value)
    except OverflowError:
        raise ValueError(f"{label}必须为有限数值") from None
    if not math.isfinite(value):
        raise ValueError(f"{label}必须为有限数值")
    if low is not None and value < low:
        raise ValueError(f"{label}不得小于 {low:g}")
    if high is not None and value > high:
        raise ValueError(f"{label}不得超过 {high:g}")
    return value


def _identifier(value, label):
    if (not isinstance(value, str) or not value.strip() or len(value) > 128
            or ":" in value or any(ord(char) < 32 for char in value)):
        raise ValueError(f"{label}无效")
    return value


def _contact(value, label):
    if value is None or isinstance(value, bool):
        return value
    if value == "open":
        return False
    if value == "closed":
        return True
    raise ValueError(f"{label}必须为断开或闭合")


def _defaults(component):
    return {param["key"]: param.get("default") for param in component.get("params", [])}


def _validate_graph(graph, components, mode):
    nodes = graph.get("nodes")
    edges = graph.get("edges")
    if not isinstance(nodes, list) or not isinstance(edges, list):
        raise ValueError("方案必须包含元件和连线列表")
    if len(nodes) > 500 or len(edges) > 1000:
        raise ValueError("动态仿真方案最多支持 500 个元件和 1000 条连线")

    by_id = {}
    ports = {}
    tank_ids = []
    route_ids = set()
    for record in nodes:
        node = _mapping(record, "元件")
        node_id = _identifier(node.get("id"), "元件 ID")
        if node_id in by_id:
            raise ValueError(f"重复元件 ID {node_id}")
        component_id = _identifier(node.get("component_id") or node.get("type"), "元件类型")
        component = components.get(component_id)
        if component is None:
            raise ValueError(f"未知元件类型 {component_id}（{node_id}）")
        node["component_id"] = component_id
        params = node["params"] = _mapping(node.get("params", {}), f"元件 {node_id} 参数")
        by_id[node_id] = node
        ports[node_id] = {port["id"]: port for port in component.get("ports", [])}
        for key, default in _defaults(component).items():
            if type(default) in (int, float) and key in params:
                if key in {"tds_in", "tds_tank"} and params[key] is None:
                    continue
                _number(params[key], f"元件 {node_id} 参数 {key}")
        if component_id == "inlet":
            params["p_in"] = _number(params.get("p_in", _defaults(component)["p_in"]),
                                     f"进水口 {node_id} 压力", 0)
            tds = params.get("tds_in")
            params["tds_in"] = None if tds is None else _number(tds, f"进水口 {node_id} TDS", 0)
        if component_id == "tank":
            tank_ids.append(node_id)
        if params.get("assembly_route") is True:
            if mode != "assembly" or component_id != "pipe":
                raise ValueError(f"实际装配管段 {node_id} 只能用于三维装配仿真")
            _number(params.get("length_m"), f"装配管段 {node_id} 长度", 1e-6)
            _number(params.get("inner_diameter_mm"), f"装配管段 {node_id} 内径", 1e-6)
            _number(params.get("elevation_change_mm"), f"装配管段 {node_id} 高差")
            route_ids.add(node_id)

    if len(tank_ids) != 1:
        raise ValueError("动态仿真需要且仅支持一个压力桶，可在稳态模式分析其它方案")
    tank_id = tank_ids[0]

    used_water = set()
    connections = set()
    for record in edges:
        edge = _mapping(record, "连线")
        source = _identifier(edge.get("from_node"), "连线起点元件 ID")
        target = _identifier(edge.get("to_node"), "连线终点元件 ID")
        start = _identifier(edge.get("from_port"), "连线起点端口")
        end = _identifier(edge.get("to_port"), "连线终点端口")
        a = (source, start)
        b = (target, end)
        start_port = ports.get(source, {}).get(start)
        end_port = ports.get(target, {}).get(end)
        if start_port is None or end_port is None:
            raise ValueError(f"非法连线端口 {source}:{start} → {target}:{end}")
        electric = bool(start_port.get("elec"))
        if electric != bool(end_port.get("elec")):
            raise ValueError(f"水路和电气端子不能相连（{source}:{start} → {target}:{end}）")
        if source == target and (a == b or not electric):
            name = components[by_id[source]["component_id"]]["name"]
            start_label, end_label = start_port.get("label", start), end_port.get("label", end)
            if a == b:
                raise ValueError(f"{name}（{source}）的端口 {start_label} 不能连接到自身")
            raise ValueError(f"{name}（{source}）的水口 {start_label} 和 {end_label} 不能互相连接")
        link = frozenset((a, b))
        if link in connections:
            raise ValueError(f"重复连线 {source}:{start} → {target}:{end}")
        connections.add(link)
        if electric:
            continue
        if start_port.get("dir") == "in" or end_port.get("dir") == "out":
            raise ValueError(f"水路端口方向不符（{source}:{start} → {target}:{end}）")
        for endpoint in (a, b):
            if endpoint in used_water:
                raise ValueError(f"水口 {endpoint[0]}:{endpoint[1]} 只能连接一次，请使用三通")
            used_water.add(endpoint)
        if mode == "assembly" and ((source in route_ids) == (target in route_ids)):
            raise ValueError(f"三维仿真要求每条水路都有有效的实际管段（{source}:{start} → {target}:{end}）")

    if (tank_id, "in") not in used_water:
        raise ValueError(f"压力桶 {tank_id} 未连接水路")
    for route_id in route_ids:
        if not {(route_id, "in"), (route_id, "out")} <= used_water:
            raise ValueError(f"装配管段 {route_id} 两端都必须连接")
    return by_id, tank_id


def _initial_tank(params, initial, defaults):
    if params.get("mode", defaults.get("mode")) != "charging":
        raise ValueError("动态仿真要求压力桶连接使用，请先在方案中启用压力桶")
    assumptions = ["采用等温气囊模型，压力使用表压，环境绝压为 1.01325 bar。"]
    capacity = initial.get("capacity_l", params.get("capacity_l", defaults.get("capacity_l")))
    if capacity is None:
        gallons = _number(params.get("volume_g", defaults["volume_g"]), "压力桶标称美制加仑数")
        capacity = gallons * LITERS_PER_US_GALLON
        assumptions.append("未指定有效总容积，按标称美制加仑换算。可用出水量需另行测定。")
    capacity = _number(capacity, "压力桶有效总容积")
    precharge = _number(initial.get("precharge_bar", params.get("p_pre", defaults["p_pre"])),
                        "压力桶预充表压")
    rated = initial.get("rated_bar", params.get("rated_bar", defaults.get("rated_bar")))
    if rated is not None:
        rated = _number(rated, "压力桶额定表压")
    model = TankModel(capacity, precharge, rated_bar=rated)
    if rated is None:
        assumptions.append("未提供压力桶额定压力，结果无法核对该型号的额定压力限制。")

    volume = initial.get("volume_l")
    pressure = initial.get("pressure_bar")
    if volume is None and pressure is None:
        pressure = params.get("p_now", defaults["p_now"])
    if pressure is not None:
        pressure = _number(pressure, "压力桶初始表压")
    if volume is None:
        volume = model.volume(pressure)
    else:
        volume = _number(volume, "压力桶初始储量")
        model.pressure(volume)
        if pressure is not None and not math.isclose(volume, model.volume(pressure), rel_tol=1e-6, abs_tol=1e-6):
            raise ValueError("初始压力与初始储量不一致，请核对桶参数")
    if volume > model.max_volume_l + 1e-9:
        raise ValueError("初始桶压超过额定压力")
    tds = initial.get("tds_ppm", params.get("tds_tank"))
    if tds is not None:
        tds = _number(tds, "压力桶初始 TDS", 0)
    state = TankState.from_tds(volume, tds)
    if state.volume_l > 0 and state.tds is None:
        assumptions.append("初始桶水 TDS 未知。排空前，涉及这部分水的浓度按未知处理。")
    return model, state, assumptions


def _initial_contacts(nodes, initial, components):
    overrides = _mapping(initial.get("contacts", {}), "初始触点状态")
    contacts = {}
    for node_id, node in nodes.items():
        component_id = node["component_id"]
        if component_id not in SWITCH_TYPES:
            continue
        defaults = _defaults(components[component_id])
        params = node["params"]
        p_on = _number(params.get("p_on", defaults["p_on"]), f"开关 {node_id} 恢复压力", 0)
        p_off = _number(params.get("p_off", defaults["p_off"]), f"开关 {node_id} 断开压力", 0)
        ordered = p_on < p_off if component_id == "high_switch" else p_off < p_on
        if not ordered:
            raise ValueError(f"开关 {node_id} 的断开与恢复压力不符合迟滞顺序")
        label = f"开关 {node_id} 初始触点"
        graph_contact = _contact(params.get("contact_now"), label)
        contacts[node_id] = _contact(overrides.get(node_id, graph_contact), label)
    if overrides.keys() - contacts.keys():
        raise ValueError("初始触点仅可指定方案中存在的高压或低压开关")
    return contacts


def _event_value(parameter, value, component):
    if parameter == "open_pct":
        return _number(value, "事件开度", 0, 100)
    if parameter == "q_rated":
        return _number(value, "龙头事件标定流量（L/min）", 0.001, 60)
    if parameter == "p_in":
        return _number(value, "事件进水压力", 0)
    if parameter == "tds_in":
        return None if value is None else _number(value, "事件进水 TDS", 0)
    if parameter in ("open", "enabled"):
        if not isinstance(value, bool):
            raise ValueError("供电或冲洗阀事件必须指定开启或关闭")
        return value
    actions = next(param["options"] for param in component["params"] if param["key"] == "action")
    if not any(value == action["value"] for action in actions):
        raise ValueError("控制板事件动作不在元件支持的模式中")
    return value


def _prepare_schedule(events, duration, nodes, components):
    if not isinstance(events, list) or len(events) > MAX_EVENTS:
        raise ValueError(f"事件必须为列表，最多 {MAX_EVENTS} 项")
    schedule = {}
    end = Decimal(str(duration))
    for record in events:
        event = _mapping(record, "事件")
        time = _number(event.get("time_s"), "事件时间", 0, duration)
        node_id = _identifier(event.get("component_id"), "事件元件 ID")
        parameter = _identifier(event.get("parameter"), "事件参数")
        node = nodes.get(node_id)
        if node is None:
            raise ValueError(f"事件引用不存在的元件 {node_id}")
        component_id = node["component_id"]
        if parameter not in EVENT_PARAMETERS.get(component_id, ()) or "value" not in event:
            raise ValueError(f"不支持的事件参数 {node_id}:{parameter} 或未指定值")
        value = _event_value(parameter, event["value"], components[component_id])
        repeat = event.get("repeat_interval_s")
        period = None if repeat is None else Decimal(str(_number(repeat, "事件周期", 0.1)))
        timestamp = Decimal(str(time))
        while timestamp <= end:
            key = (float(timestamp), node_id, parameter)
            if key in schedule:
                raise ValueError(f"重复事件 {key[0]:g} 秒 {node_id}:{parameter}")
            schedule[key] = value
            if len(schedule) > MAX_EVENTS:
                raise ValueError(f"展开周期后事件超过 {MAX_EVENTS} 项，请延长周期或缩短时长")
            if period is None:
                break
            timestamp += period
    return [{"time_s": time, "component_id": node, "parameter": parameter, "value": value}
            for (time, node, parameter), value in sorted(schedule.items())]


def _quality_options(raw, nodes):
    if raw is None:
        return None
    settings = _mapping(raw, "动态水质设置")
    enabled = settings.get("enabled", False)
    if type(enabled) is not bool:
        raise ValueError("水质仿真的启用状态须为布尔值")
    if not enabled:
        return None
    fill = settings.get("initial_fill", "full")
    if fill not in ("full", "empty"):
        raise ValueError("管路初始状态须为空管或满管")
    faucet_id = settings.get("faucet_id")
    faucet_ids = {node_id for node_id, node in nodes.items() if node["component_id"] == "faucet"}
    if faucet_id is not None and _identifier(faucet_id, "水质观测龙头 ID") not in faucet_ids:
        raise ValueError("水质观测龙头须存在于当前方案")
    options = {"enabled": True, "initial_fill": fill, "faucet_id": faucet_id}
    for key, label, default, lower, upper in (
        ("idle_s", "预先停机时间（秒）", 0, 0, 30 * MAX_DURATION_S),
        ("feed_volume_l", "膜进水侧滞留容积（L）", 0.08, 0.000001, 20),
        ("product_volume_l", "膜纯水侧滞留容积（L）", 0.018, 0.000001, 20),
        ("schematic_pipe_volume_l", "原理图纯水支路估算容积（L）", 0.025, 0, 100),
        ("diffusion_lps", "停机扩散系数（L/s）", 0.00002, 0, 1),
        ("first_cup_l", "首杯水体积（L）", 0.25, 0.0001, 20),
        ("target_tds_ppm", "水质分析目标 TDS（ppm）", 50, 0, 100000),
    ):
        options[key] = _number(settings.get(key, default), label, lower, upper)
    for key, label in (("initial_product_tds_ppm", "初始纯水侧 TDS"),
                       ("initial_feed_tds_ppm", "初始进水侧 TDS")):
        if key in settings:
            value = settings[key]
            options[key] = None if value is None else _number(value, f"{label}（ppm）", 0, 100000)
    return options


def prepare(request, lib):
    """Return an independent graph snapshot, tank/control state and event schedule."""
    request = _mapping(request, "动态仿真请求")
    try:
        snapshot = json.dumps(request, sort_keys=True, ensure_ascii=True, allow_nan=False,
                              separators=(",", ":"))
    except (ValueError, TypeError, OverflowError, RecursionError):
        raise ValueError("动态仿真请求包含无效的 JSON 或非有限数值") from None
    fingerprint = hashlib.sha256(snapshot.encode("ascii")).hexdigest()
    mode = request.get("mode", "schematic")
    if mode not in ("schematic", "assembly"):
        raise ValueError("动态仿真模式必须为原理图或三维装配")
    capture_edge_flows = request.get('capture_edge_flows', False)
    if not isinstance(capture_edge_flows, bool):
        raise ValueError('采集管路流量必须使用布尔值')
    duration = _number(request.get("duration_s"), "仿真时长（秒）", 0.1, MAX_DURATION_S)
    options = _mapping(request.get("integrator_options", {}), "积分设置")
    max_step = _number(options.get("max_step_s", 5), "积分步长上限（秒）", 0.1, 60)
    default_interval = max(10, math.ceil(duration / (MAX_SAMPLES - 2)))
    interval = _number(options.get("sample_interval_s", default_interval), "采样间隔（秒）", 0.01)
    if math.ceil(Decimal(str(duration)) / Decimal(str(interval))) + 1 > MAX_SAMPLES:
        raise ValueError(f"采样点超过 {MAX_SAMPLES}，请增大采样间隔")

    graph = deepcopy(_mapping(request.get("graph"), "动态仿真方案"))
    components = {component["id"]: component for component in lib["components"]}
    nodes, tank_id = _validate_graph(graph, components, mode)
    initial = _mapping(request.get("initial_state", {}), "仿真初始状态")
    model, state, assumptions = _initial_tank(nodes[tank_id]["params"], initial,
                                               _defaults(components["tank"]))
    contacts = _initial_contacts(nodes, initial, components)
    schedule = _prepare_schedule(request.get("events", []), duration, nodes, components)
    quality = _quality_options(request.get("quality"), nodes)
    if quality is None:
        assumptions.append("采用逐时稳态求解。膜壳滞留、水锤和设备实测校准不在此模型范围内。")
    else:
        assumptions.extend([
            "水质为仿真估计。膜两侧按混合容积计算，停机期间用等效扩散系数估算浓度回升。",
            "开机后用每个水力时间段的实际流向计算输运。空管蓄水采用准稳态近似，未模拟空气压力或水锤。",
            "TDS 是溶解性固体的单一浓度指标。仿真不代替现场水质检测或压力容器认证。",
        ])
    if (any(node["component_id"] == "inlet" and node["params"]["tds_in"] is None for node in nodes.values())
            or any(event["parameter"] == "tds_in" and event["value"] is None for event in schedule)):
        assumptions.append("存在进水 TDS 未知工况。膜通量的渗透压估算只使用已知水源，浓度均未知时省略渗透压项。")
    if mode == "schematic":
        assumptions.append("原理图结果使用方案元件参数，未计入三维装配的实际管长和高差。")
    else:
        assumptions.append("三维装配结果使用布管的实际长度、内径和端点高差。")
    return (graph, tank_id, model, state, contacts, duration, max_step, interval,
            schedule, mode, fingerprint, assumptions, quality, capture_edge_flows)
