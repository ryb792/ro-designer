"""Local measurement comparison and bounded calibration for an RO design."""

from collections import defaultdict
from copy import deepcopy
from math import isfinite
from numbers import Real
from statistics import median

import numpy as np
from scipy.optimize import least_squares

import dynamics
import solver
from tank_physics import LITERS_PER_US_GALLON, TankModel


VERSION = '1.0'
DEVICE_FIELDS = {
    'tank': {'tank_capacity_l': 'capacity_l', 'tank_precharge_bar': 'p_pre', 'tank_rated_bar': 'rated_bar'},
    'high_switch': {'high_cutout_bar': 'p_off', 'high_restart_bar': 'p_on'},
    'low_switch': {'low_cutout_bar': 'p_off', 'low_restart_bar': 'p_on'},
}
FLOW_FIELDS = ('permeate_lmin', 'waste_lmin', 'permeate_tds_ppm')
DYNAMIC_FIELDS = ('fill_time_s', 'draw_time_s', 'usable_l')
NUMERIC_FIELDS = {
    'feed_pressure_bar', 'temperature_c', 'feed_tds_ppm', 'tank_pressure_bar', 'faucet_open_pct',
    *FLOW_FIELDS, *DYNAMIC_FIELDS, *(name for fields in DEVICE_FIELDS.values() for name in fields),
}


def _valid_number(value):
    if isinstance(value, bool) or not isinstance(value, Real):
        return False
    try:
        return isfinite(value)
    except OverflowError:
        return False


def _rows(measurements, warn):
    if not isinstance(measurements, list) or len(measurements) > 100:
        raise ValueError('实测数据必须为列表，每次最多比较 100 组工况')
    ids = set()
    result = []
    for index, entry in enumerate(measurements, 1):
        if not isinstance(entry, dict):
            raise ValueError(f'实测第 {index} 行必须为对象')
        row = {key: entry.get(key, default) for key, default in
               (('id', str(index)), ('name', f'工况 {index}'), ('source', ''), ('use', 'calibration'))}
        if not isinstance(row['id'], str) or not row['id'].strip() or row['id'] in ids:
            raise ValueError(f'实测第 {index} 行 ID 为空或重复')
        if any(not isinstance(row[key], str) for key in ('name', 'source')):
            raise ValueError(f'实测第 {index} 行的名称和来源必须为文本')
        if row['use'] not in ('calibration', 'validation'):
            raise ValueError(f'实测第 {index} 行的分组必须为校准或验证')
        ids.add(row['id'])
        for key in sorted(NUMERIC_FIELDS):
            value = entry.get(key)
            if value is None or value == '':
                continue
            if (not _valid_number(value) or value < 0 or value > 1_000_000
                    or key in {'temperature_c', 'faucet_open_pct'} and value > 100
                    or key in {'tank_capacity_l', 'tank_rated_bar', 'fill_time_s', 'draw_time_s'} and value == 0):
                warn(f'{row["name"]}：{key} 数值异常，已排除该项。')
                continue
            row[key] = float(value)
        result.append(row)
    return result


class Design:
    def __init__(self, graph, lib, mode):
        if not isinstance(graph, dict) or not isinstance(graph.get('nodes'), list) or not isinstance(graph.get('edges'), list):
            raise ValueError('校准需要有效的当前方案图')
        self.lib = lib
        self.mode = mode
        self.graph = deepcopy(graph)
        self._components = {item['id']: item for item in lib['components']}
        self.params = defaultdict(dict)
        ids = set()
        for node in self.graph['nodes']:
            if not isinstance(node, dict) or not isinstance(node.get('id'), str) or node['id'] in ids:
                raise ValueError('校准方案包含缺少 ID 或重复 ID 的元件')
            ids.add(node['id'])
            component_id = node.get('component_id') or node.get('type')
            component = self._components.get(component_id)
            if component is None or not isinstance(node.get('params', {}), dict):
                raise ValueError(f'校准方案包含未知元件或无效参数：{node["id"]}')
            node['component_id'] = component_id
            node['params'] = {**{item['key']: item.get('default') for item in component.get('params', ())},
                              **node.get('params', {})}
            self.params[component_id][node['id']] = node['params']
        for edge in self.graph['edges']:
            if not isinstance(edge, dict) or edge.get('from_node') not in ids or edge.get('to_node') not in ids:
                raise ValueError('校准方案包含无效连线')

    def sole(self, kind):
        entries = self.params.get(kind, {})
        return next(iter(entries.items())) if len(entries) == 1 else (None, {})

    def with_patches(self, patches):
        graph = deepcopy(self.graph)
        by_id = {item['component_id']: item['params'] for item in patches}
        for node in graph['nodes']:
            node['params'].update(by_id.get(node['id'], {}))
        return Design(graph, self.lib, self.mode)

    def conditions(self, row, warn, *, dynamic=False):
        feed_id, _ = self.sole('inlet')
        tank_id, tank = self.sole('tank')
        tap_id, _ = self.sole('faucet')
        if feed_id is None or not {'feed_pressure_bar', 'feed_tds_ppm'} <= row.keys():
            warn(f'{row["name"]}：需要唯一进水口、实测进水压力和 TDS 才能逐组比较水路预测。')
            return None
        if not dynamic and tank_id is not None and tank.get('mode', 'charging') == 'charging' and 'tank_pressure_bar' not in row:
            warn(f'{row["name"]}：压力桶已接入，稳态对比需要同工况的实测桶压。')
            return None
        changes = {feed_id: {'p_in': row['feed_pressure_bar'], 'tds_in': row['feed_tds_ppm']}}
        if 'temperature_c' in row:
            changes[feed_id]['temperature_c'] = row['temperature_c']
        if tank_id and 'tank_pressure_bar' in row:
            rated = tank.get('rated_bar')
            if _valid_number(rated) and rated > 0 and row['tank_pressure_bar'] > rated:
                warn(f'{row["name"]}：测得桶压超出方案记录的额定表压，无法选择该工况作为有效校准条件。')
                return None
            changes[tank_id] = {'p_now': row['tank_pressure_bar']}
        if tap_id and 'faucet_open_pct' in row:
            changes[tap_id] = {'open_pct': row['faucet_open_pct']}
        return {**self.graph, 'nodes': [
            {**node, 'params': {**node['params'], **changes[node['id']]}}
            if node['id'] in changes else node for node in self.graph['nodes']
        ]}

    def flow(self, graph, warn, name):
        if graph is None:
            return {}
        try:
            result = solver.solve(graph, self.lib)
        except (ArithmeticError, KeyError, ValueError) as exc:
            warn(f'{name}：稳态求解不可用。{exc}')
            return {}
        if not result.get('ok') or any('12 轮未稳定' in warning for warning in result.get('warnings', ())):
            warn(f'{name}：稳态求解失败或控制状态振荡。{result.get("error", "")}'.strip())
            return {}
        summary = result.get('summary', {})
        membrane_flow = summary.get('perm_flow_lmin')
        if membrane_flow is not None and membrane_flow < 0:
            warn(f'{name}：当前工况膜产水支路为逆流，不与正向产水实测混用。')
            membrane_flow = None
        waste = [item['q_lmin'] for item in result.get('elements', ())
                 if item['path'] == 'orifice' and item['comp_id'] != 'faucet']
        has_waste_model = any(self.params.get(kind) for kind in ('ratio_valve', 'flush_kit', 'drain_saddle', 'drain_outlet'))
        return {'permeate_lmin': membrane_flow if self.params.get('ro_mem') else None,
                'waste_lmin': float(sum(waste)) if has_waste_model else None,
                'permeate_tds_ppm': summary.get('perm_tds_ppm')}

    def direct(self):
        predicted = {}
        for kind, fields in DEVICE_FIELDS.items():
            node_id, params = self.sole(kind)
            if node_id is None:
                continue
            for field, key in fields.items():
                value = params.get(key)
                if field == 'tank_capacity_l' and value is None and _valid_number(params.get('volume_g')):
                    predicted[field] = (params['volume_g'] * LITERS_PER_US_GALLON, '标称加仑换算')
                elif _valid_number(value):
                    predicted[field] = (value, '方案元件参数')
        return predicted

    def tank_trials(self, row, warn, cache):
        if not any(key in row for key in DYNAMIC_FIELDS):
            return {}
        tank_id, _ = self.sole('tank')
        hp_id, _ = self.sole('high_switch')
        lp_id, _ = self.sole('low_switch')
        tap_id, _ = self.sole('faucet')
        pump_id, _ = self.sole('pump')
        if not all((tank_id, hp_id, tap_id, pump_id)):
            warn(f'{row["name"]}：充放时间需要唯一压力桶、高压开关、水泵与龙头。')
            return {}
        graph = self.conditions(row, warn, dynamic=True)
        if graph is None:
            return {}
        predicted = {}
        for scenario, required in (('fill', {'fill_time_s'}), ('draw', {'draw_time_s', 'usable_l'})):
            if not required & row.keys():
                continue
            if scenario == 'draw' and (row.get('faucet_open_pct', 0) <= 0 or 'tank_pressure_bar' not in row):
                warn(f'{row["name"]}：放水对比需要满桶起始压力及龙头开度。')
                continue
            target = 'fill_time_s' if scenario == 'fill' else 'draw_time_s'
            duration = min(86400, max(60, row.get(target, 900) * 2 + 60))
            opening = 0 if scenario == 'fill' else row['faucet_open_pct']
            contacts = {hp_id: scenario == 'fill'}
            if lp_id:
                contacts[lp_id] = True
            state = {'contacts': contacts}
            state.update({'volume_l': 0} if scenario == 'fill' else {'pressure_bar': row['tank_pressure_bar']})
            request = {'graph': graph, 'mode': self.mode, 'duration_s': duration, 'initial_state': state,
                       'events': [{'time_s': 0, 'component_id': tap_id, 'parameter': 'open_pct', 'value': opening}],
                       'integrator_options': {'max_step_s': 12, 'sample_interval_s': min(15, max(1, duration / 1000))}}
            cache_key = (scenario, duration, opening, *(row.get(key) for key in
                         ('feed_pressure_bar', 'feed_tds_ppm', 'temperature_c', 'tank_pressure_bar')))
            if cache_key not in cache:
                cache[cache_key] = dynamics.simulate(request, self.lib)
            response = cache[cache_key]
            totals = response.get('totals', {})
            if scenario == 'fill' and _valid_number(totals.get('first_full_s')):
                predicted[target] = (totals['first_full_s'], '从空桶至停机的动态仿真')
                continue
            if scenario == 'draw':
                predicted.update(_draw_predictions(response, pump_id, hp_id))
                if target in predicted:
                    if 'usable_l' in row and 'usable_l' not in predicted:
                        warn(f'{row["name"]}：放水时有其他水源或排水支路参与，无法用桶存量差估计可用水量。')
                    continue
            details = response.get('diagnostics', [])
            reason = details[0].get('message', '') if details else '在仿真时限内未识别到对应的泵启停事件。'
            warn(f'{row["name"]}：{target} 无预测值。{reason}')
        return predicted


def _draw_predictions(response, pump_id, high_switch_id):
    event = next((entry for entry in response.get('events', ())
                  if entry.get('kind') == 'pump_start' and entry.get('component_id') == pump_id), None)
    if event is None or event['time_s'] <= 0:
        return {}
    end = event['time_s']
    contact = next((entry['after']['contact'] for entry in reversed(response.get('events', ()))
                    if entry.get('kind') == 'contact_change' and entry.get('component_id') == high_switch_id and
                    entry['time_s'] <= end), None)
    if contact is not True:
        return {}
    predictions = {'draw_time_s': (end, '从满桶开龙头至泵重新启动的动态仿真')}
    samples = [row for row in response.get('samples', ())
               if 0 <= row['time_s'] <= end and not (row['time_s'] == end and row.get('phase') == 'after')]
    if (len(samples) >= 2 and samples[-1]['time_s'] == end and
            all(abs(row['flows_lmin'][key]) <= 1e-6 for row in samples for key in ('inlet', 'waste', 'membrane'))):
        volume = samples[0]['tank_volume_l'] - samples[-1]['tank_volume_l']
        if volume >= 0:
            predictions['usable_l'] = (volume, '独立放水至泵重新启动的桶存量差')
    return predictions


def _patch(component_id, params, source_ids):
    return {'component_id': component_id, 'params': params, 'source_ids': sorted(set(source_ids))}


def _direct_fit(design, training, warn):
    patches = []
    for kind, fields in DEVICE_FIELDS.items():
        node_id, original = design.sole(kind)
        proposal, sources = {}, []
        candidates = [row for row in training if any(field in row for field in fields)]
        if node_id is None:
            if candidates:
                warn(f'{kind}：方案缺少唯一对应元件，实测参数仅保留记录。')
            continue
        if kind in ('low_switch', 'high_switch'):
            cutoff, restart = fields.keys()
            sign = 1 if kind == 'high_switch' else -1
            conflicts = [row for row in candidates if cutoff in row and restart in row
                         and sign * (row[cutoff] - row[restart]) <= 0]
            for row in conflicts:
                warn(f'{row["name"]}：开关断开与恢复压力顺序异常，已排除该组开关数据。')
            candidates = [row for row in candidates if row not in conflicts]
        for field, key in fields.items():
            observations = [(row['id'], row[field]) for row in candidates if field in row]
            if not observations:
                continue
            central = median(value for _, value in observations)
            dev = median(abs(central - value) for _, value in observations)
            threshold = max(5 * dev, 0.05 * abs(central), 1e-5)
            if len(observations) >= 3 and any(abs(value - central) > threshold for _, value in observations):
                warn(f'{kind}：{field} 有可疑离群值，参数采用中位数，请核对实测记录。')
            proposal[key] = central
            sources.extend(row_id for row_id, _ in observations)
        if not proposal:
            continue
        combined = {**original, **proposal}
        if kind == 'tank':
            try:
                capacity = combined.get('capacity_l')
                if capacity is None:
                    capacity = combined['volume_g'] * LITERS_PER_US_GALLON
                TankModel(capacity, combined['p_pre'], rated_bar=combined.get('rated_bar'))
            except ValueError as exc:
                warn(f'压力桶拟合参数冲突，已略过。{exc}')
                continue
        elif sign * (combined['p_off'] - combined['p_on']) <= 0:
            warn(f'{kind}：与现有设定组合后不满足压力迟滞顺序，已略过。')
            continue
        patches.append(_patch(node_id, proposal, sources))
    return patches


def _membrane_fit(design, training, warn):
    membrane_id, defaults = design.sole('ro_mem')
    desired = [row for row in training if any(key in row for key in ('permeate_lmin', 'permeate_tds_ppm'))]
    if not desired:
        return None
    if membrane_id is None:
        warn('方案没有唯一的 RO 膜，产水数据无法辨识单个膜参数。')
        return None
    settings = [item for item in design._components['ro_mem']['params'] if item['key'] in ('gpd', 'rejection')]
    fields = {'gpd': 'permeate_lmin', 'rejection': 'permeate_tds_ppm'}
    runs = []
    for row in desired:
        graph = design.conditions(row, warn)
        baseline = design.flow(graph, warn, row['name'])
        if baseline.get('permeate_lmin') is None or baseline['permeate_lmin'] <= 1e-6:
            continue
        runs.append((row, graph, baseline))
    if not runs:
        warn('缺少可求解的正向制水工况，膜性能不可辨识。')
        return None
    selected, observations = [], []
    for item in settings:
        key = fields[item['key']]
        matching = [(idx, row[key]) for idx, (row, _, baseline) in enumerate(runs)
                    if key in row and _valid_number(baseline.get(key))]
        if len(matching) < 2:
            if any(key in row for row in desired):
                warn(f'{key} 至少需要两组可比较的校准工况，膜参数暂不辨识。')
            continue
        selected.append(item)
        scale = max(0.05 if key == 'permeate_lmin' else 1, median(value for _, value in matching))
        observations.extend((idx, key, value, scale) for idx, value in matching)
    if not selected:
        return None
    keys = [item['key'] for item in selected]
    lower = np.array([item['min'] for item in selected], float)
    upper = np.array([item['max'] for item in selected], float)
    span = upper - lower
    start = np.clip(1 + (np.array([defaults[key] for key in keys]) - lower) / span, 1.00001, 1.99999)
    called = {}

    def objective(scaled):
        point = tuple(scaled)
        if point in called:
            return called[point]
        params = dict(zip(keys, (lower + (scaled - 1) * span).tolist(), strict=True))
        predictions = []
        for row, graph, _ in runs:
            updated = {**graph, 'nodes': [{**node, 'params': {**node['params'], **params}}
                                        if node['id'] == membrane_id else node for node in graph['nodes']]}
            predictions.append(design.flow(updated, lambda _: None, row['name']))
        errors = []
        for idx, key, seen, scale in observations:
            value = predictions[idx].get(key)
            errors.append((value - seen) / scale if _valid_number(value) else 10.0)
        called[point] = np.array(errors)
        return called[point]

    # The steady-state API rounds reported observations. Scale parameters to a
    # common range and use finite differences above that reporting resolution.
    fit = least_squares(objective, start, bounds=(1, 2), diff_step=0.012,
                        max_nfev=20, loss='soft_l1', f_scale=0.06)
    singular = np.linalg.svd(fit.jac, compute_uv=False)
    if len(singular) < len(keys) or singular[-1] <= max(1e-6, singular[0] * 1e-5):
        warn('产水观测对膜额定通量或脱盐率的敏感度不足，参数不可辨识。请选择不同工况重新测量。')
        return None
    baseline_cost = np.sum(0.06 ** 2 * (np.sqrt(1 + (objective(start) / 0.06) ** 2) - 1))
    if not fit.success or fit.cost > baseline_cost + 1e-9:
        warn('受约束拟合未找到优于当前参数的解，未生成膜参数建议。')
        return None
    if any(not 1.0001 < value < 1.9999 for value in fit.x):
        warn('膜拟合触及参数边界；请核对膜规格、实测点位和工况。')
    if any(abs(error) > 0.25 for error in fit.fun):
        warn('部分产水观测与拟合曲线偏差较大，可能存在异常值或简化模型不适用。')
    params = dict(zip(keys, (lower + (fit.x - 1) * span).tolist(), strict=True))
    return _patch(membrane_id, params, [runs[idx][0]['id'] for idx, _, _, _ in observations])


def _comparison(row, predicted):
    metrics = {}
    for key in sorted(NUMERIC_FIELDS):
        if key not in row or key in ('feed_pressure_bar', 'temperature_c', 'feed_tds_ppm', 'tank_pressure_bar', 'faucet_open_pct'):
            continue
        measured = row[key]
        projection, basis = predicted.get(key, (None, None))
        projection = float(projection) if _valid_number(projection) else None
        absolute = abs(projection - measured) if projection is not None else None
        metrics[key] = {'measured': measured, 'predicted': projection, 'absolute_error': absolute,
                        'relative_error_pct': 100 * absolute / measured if absolute is not None and measured else None,
                        'basis': basis}
    return {'id': row['id'], 'name': row['name'], 'use': row['use'], 'metrics': metrics}


def evaluate(payload, lib):
    """Compare predictions or propose a fit without persisting or applying it."""
    if not isinstance(payload, dict) or payload.get('mode', 'schematic') not in ('schematic', 'assembly'):
        raise ValueError('校准需要原理图或三维装配输入')
    action = payload.get('action', 'compare')
    if action not in ('compare', 'fit'):
        raise ValueError('校准操作必须为 compare 或 fit')
    diagnostics = {}
    warn = lambda message: diagnostics.setdefault(message, None)
    rows = _rows(payload.get('measurements', []), warn)
    design = Design(payload.get('graph'), lib, payload.get('mode', 'schematic'))
    training = [row for row in rows if row['use'] == 'calibration']
    validation = [row for row in rows if row['use'] == 'validation']
    patches = []
    if not rows:
        warn('未校准：尚无实测工况。')
    elif action == 'fit':
        if not validation:
            warn('缺少独立验证工况；应用候选参数前，建议单独采集验证数据。')
        if not training:
            warn('未校准：独立验证数据不参与参数拟合，请添加校准组。')
        patches = _direct_fit(design, training, warn)
        membrane = _membrane_fit(design.with_patches(patches), training, warn)
        if membrane is not None:
            patches.append(membrane)
        if not patches and training:
            warn('未校准：数据不足、参数不可辨识，或当前参数已达到本次数据可支持的范围。')
    fitted = design.with_patches(patches) if patches else design
    cache = {}
    comparisons = []
    for row in rows:
        predicted = fitted.direct()
        if any(key in row for key in FLOW_FIELDS):
            flow = fitted.flow(fitted.conditions(row, warn), warn, row['name'])
            predicted.update({key: (value, '当前方案的稳态水力仿真') for key, value in flow.items()})
            if 'temperature_c' in row and not any('temperature_model' in params for params in fitted.params.get('ro_mem', {}).values()):
                warn('水温已记录，当前通用模型没有来源明确的温度修正；跨水温误差应分别查看。')
        predicted.update(fitted.tank_trials(row, warn, cache))
        comparisons.append(_comparison(row, predicted))

    conditions = {}
    for key in ('feed_pressure_bar', 'temperature_c', 'feed_tds_ppm', 'tank_pressure_bar', 'faucet_open_pct'):
        values = [row[key] for row in training if key in row]
        if values:
            conditions[key] = {'min': min(values), 'max': max(values)}
    return {'ok': True, 'status': 'candidate' if patches else 'compared' if rows and action == 'compare' else 'uncalibrated',
            'version': VERSION, 'diagnostics': list(diagnostics), 'comparisons': comparisons, 'patches': patches,
            'training_ids': [row['id'] for row in training], 'validation_ids': [row['id'] for row in validation],
            'sources': list(dict.fromkeys(row['source'] for row in training if row['source'])),
            'applicable_conditions': conditions, 'source_mode': design.mode,
            'target_note': '流量、充桶时间与可用水量的 10% 仅为后续实机校准目标。'}
