"""Read-only manufacturer profiles plus a local, user-editable model catalog."""

from functools import cached_property
import json
from math import isfinite
from pathlib import Path
import re
from threading import Lock
from urllib.parse import urlparse
from uuid import uuid4

from hydraulic_models import PerformanceCurve


VERSION = 1
CURVES = {'pump_curve', 'loss_curve'}
NUMERIC = {'test_temperature_c', 'test_recovery_pct', 'loss_reference_length_m',
           'roughness_mm', 'minor_loss_k'}
SOURCE_KINDS = {'manufacturer', 'measured', 'estimate'}
LOSS_MODELS = {'kq2', 'orifice', 'check', 'pipe', 'merge', 'regulator'}
PIPE_PARAMS = {'loss_reference_length_m', 'roughness_mm', 'minor_loss_k'}
MEMBRANE_PARAMS = {'test_temperature_c', 'test_recovery_pct'}
KEY = re.compile(r'[a-z][a-z0-9_]{0,63}')
IDENTIFIER = re.compile(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,95}')


def _text(value, label, limit=240, *, optional=False):
    if not isinstance(value, str) or len(value) > limit or (not optional and not value.strip()):
        raise ValueError(f'{label}缺失或超过 {limit} 个字符')
    return value.strip()


def _number(value):
    return type(value) in (int, float) and abs(value) <= 1e9 and isfinite(value)


def _dictionary(value, label, limit=60):
    if not isinstance(value, dict) or len(value) > limit or any(not KEY.fullmatch(key) for key in value):
        raise ValueError(f'{label}应为参数名和值的映射')
    return value


def _curve(value, name):
    PerformanceCurve.read(value, pump=name == 'pump_curve')
    if any(not _number(x) for row in value for x in row):
        raise ValueError(f'{name}测点超出数值范围')
    return value


def _params(raw, definition):
    values = _dictionary(raw, '模型参数')
    if not values:
        raise ValueError('至少填写一项模型参数')
    fields = {field['key']: field for field in definition.get('params', [])}
    params = {}
    for name, value in values.items():
        if name in CURVES:
            if name == 'pump_curve' and definition['id'] != 'pump':
                raise ValueError('水泵曲线只适用于增压泵')
            if name == 'loss_curve' and definition['model'] not in LOSS_MODELS:
                raise ValueError('阻力曲线只适用于滤芯、管道、接头和阀')
            params[name] = _curve(value, name)
        elif name == 'temperature_model' and definition['id'] == 'ro_mem' and value == 'filmtec':
            params[name] = value
        elif name in NUMERIC or name in fields:
            if (name in PIPE_PARAMS and definition['model'] != 'pipe' or
                    name in MEMBRANE_PARAMS and definition['model'] != 'ro_mem'):
                raise ValueError(f'{definition["name"]}不支持参数 {name}')
            field = fields.get(name, {})
            sample = field.get('default')
            numeric = sample is None or type(sample) in (int, float)
            if type(sample) is bool and type(value) is bool:
                params[name] = value
            elif isinstance(sample, str) and value in [option['value'] for option in field.get('options', [])]:
                params[name] = value
            elif numeric and _number(value) and field.get('min', -1e9) <= value <= field.get('max', 1e9):
                params[name] = value
            else:
                raise ValueError(f'{name}数值或类型超出范围')
        else:
            raise ValueError(f'{definition["name"]}不支持参数 {name}')
    for name in ('capacity_l', 'rated_bar', 'gpd', 'p_test', 'loss_reference_length_m'):
        if name in params and params[name] <= 0:
            raise ValueError(f'{name}应大于零')
    for name in ('p_pre', 'test_tds_ppm', 'roughness_mm', 'minor_loss_k'):
        if name in params and params[name] < 0:
            raise ValueError(f'{name}不能为负值')
    if 'rated_bar' in params and params.get('p_pre', -1) >= params['rated_bar']:
        raise ValueError('压力桶预充表压应低于额定表压')
    if 'test_recovery_pct' in params and not 0 <= params['test_recovery_pct'] < 100:
        raise ValueError('额定回收率应在 0% 至小于 100% 之间')
    if 'test_temperature_c' in params and not 0 <= params['test_temperature_c'] <= 100:
        raise ValueError('额定水温应在 0°C 至 100°C 之间')
    return params


def validate_profile(raw, definitions, *, builtin=False):
    if not isinstance(raw, dict):
        raise ValueError('每个元件模型应为一个对象')
    identifier = _text(raw.get('id'), '模型编号', 96)
    if not IDENTIFIER.fullmatch(identifier):
        raise ValueError('模型编号只能包含英文字母、数字、下划线、连字符和点')
    kind = _text(raw.get('component_type'), '元件类型', 64)
    if kind not in definitions:
        raise ValueError(f'无法识别元件类型 {kind}')
    source_kind = _text(raw.get('source_kind'), '来源类型', 64)
    if source_kind not in SOURCE_KINDS:
        raise ValueError('来源类型应为厂家文档、实测或估计')
    source = _text(raw.get('source'), '参数来源', 2000)
    if source_kind == 'manufacturer':
        url = urlparse(source)
        if url.scheme not in ('https', 'http') or not url.hostname or url.username or url.password:
            raise ValueError('厂家资料应填写可核查的 http 或 https 文档链接')
    units = {key: _text(unit, '单位', 80) for key, unit in _dictionary(raw.get('units', {}), '单位').items()}
    ranges = _dictionary(raw.get('ranges', {}), '有效范围')
    for name, limits in ranges.items():
        if (not isinstance(limits, list) or len(limits) != 2 or all(x is None for x in limits)
                or any(x is not None and not _number(x) for x in limits)
                or (None not in limits and limits[0] > limits[1])):
            raise ValueError(f'{name}的范围需要有效的 [最小值, 最大值]，未知端点可填 null')
    return {'id': identifier, 'component_type': kind, 'model': _text(raw.get('model'), '型号'),
            'manufacturer': _text(raw.get('manufacturer', ''), '厂家', optional=source_kind != 'manufacturer'),
            'version': _text(raw.get('version'), '数据版本', 100), 'source_kind': source_kind,
            'source': source, 'units': units, 'ranges': ranges, 'params': _params(raw.get('params'), definitions[kind]),
            'notes': _text(raw.get('notes', ''), '说明', 3000, optional=True), 'builtin': builtin}


class ModelCatalog:
    def __init__(self, builtin_path: Path, user_path: Path, library):
        self.builtin_path = builtin_path
        self.user_path = user_path
        self.definitions = {definition['id']: definition for definition in library['components']}
        self.lock = Lock()

    @cached_property
    def _builtin(self):
        return self._read(self.builtin_path, builtin=True)

    def _read(self, path, *, builtin=False):
        try:
            document = json.loads(path.read_text(encoding='utf-8'))
        except FileNotFoundError:
            if builtin:
                raise
            return {}
        return self._profiles(document.get('models') if isinstance(document, dict) else None, builtin=builtin)

    def _profiles(self, rows, *, builtin=False):
        if not isinstance(rows, list) or len(rows) > 500:
            raise ValueError('模型列表最多可包含 500 项')
        records = {}
        for row in rows:
            profile = validate_profile(row, self.definitions, builtin=builtin)
            if profile['id'] in records:
                raise ValueError(f'模型编号重复：{profile["id"]}')
            records[profile['id']] = profile
        return records

    def _document(self, users):
        return {'version': VERSION, 'models': [*self._builtin.values(), *users.values()]}

    def _save(self, users):
        if len(users) > 500:
            raise ValueError('本机最多可保存 500 个自定义模型')
        temp = self.user_path.with_name(f'.component-models-{uuid4().hex}.tmp')
        try:
            with temp.open('x', encoding='utf-8') as file:
                json.dump({'version': VERSION, 'models': list(users.values())}, file,
                          ensure_ascii=False, indent=2, allow_nan=False)
            temp.replace(self.user_path)
        finally:
            temp.unlink(missing_ok=True)

    def list(self):
        with self.lock:
            return self._document(self._read(self.user_path))

    def upsert(self, rows):
        additions = self._profiles(rows)
        if self._builtin.keys() & additions.keys():
            raise ValueError('内置资料应先复制为自定义型号，再修改或导入')
        with self.lock:
            users = {**self._read(self.user_path), **additions}
            self._save(users)
            return self._document(users)

    def delete(self, identifier):
        if identifier in self._builtin:
            raise ValueError('内置资料不能删除')
        with self.lock:
            users = self._read(self.user_path)
            if identifier in users:
                del users[identifier]
                self._save(users)
            return self._document(users)
