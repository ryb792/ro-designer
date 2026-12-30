"""Measured hydraulic curves and the optional FilmTec flux correction."""

from bisect import bisect_right
from dataclasses import dataclass
from math import exp, isfinite
from numbers import Real


def number(value):
    if isinstance(value, bool) or not isinstance(value, Real):
        return False
    try:
        return isfinite(value)
    except OverflowError:
        return False


def validate_water_parameters(params):
    # These are physical limits. Catalog ranges can be narrower and are
    # reported separately, so custom or legacy designs can still extrapolate.
    for field in ('gpd', 'q_work', 'p_test', 'inner_diameter_mm'):
        value = params.get(field)
        if value is None and (field not in params or field == 'inner_diameter_mm'):
            continue
        if not number(value) or value <= 0:
            raise ValueError(f'参数 {field} 必须为正数')
    for field in ('q_rated', 'dp_rated', 'crack_p', 'membrane_dp', 'k_local', 'h0', 'p_work',
                  'p_set', 'p_max_bar', 'length_m'):
        if field in params and (not number(params[field]) or params[field] < 0):
            raise ValueError(f'参数 {field} 必须为非负数')
    for field, maximum in (('open_pct', 100), ('rejection', 100), ('clog', 1)):
        if field in params and (not number(params[field]) or not 0 <= params[field] <= maximum):
            raise ValueError(f'参数 {field} 须在 0–{maximum} 之间')
    for field in ('on', 'open'):
        if field in params and (type(params[field]) not in (bool, int) or params[field] not in (0, 1)):
            raise ValueError(f'参数 {field} 必须为开关状态')


@dataclass(frozen=True)
class PerformanceCurve:
    flows: tuple
    pressures: tuple

    @classmethod
    def read(cls, points, *, pump=False):
        if not isinstance(points, (list, tuple)) or not 2 <= len(points) <= 100:
            raise ValueError('性能曲线须提供 2–100 个流量、压力点')
        if any(not isinstance(point, (list, tuple)) or len(point) != 2 or
               any(not number(value) or value < 0 for value in point) for point in points):
            raise ValueError('性能曲线的流量和压力须为非负有限数值')
        flows, pressures = zip(*points, strict=True)
        if any(first >= second for first, second in zip(flows, flows[1:])):
            raise ValueError('性能曲线的流量须按严格递增顺序输入')
        if pump:
            if pressures[0] <= pressures[-1] or any(first < second for first, second in zip(pressures, pressures[1:])):
                raise ValueError('水泵扬程曲线须单调不增且整体下降')
        elif (flows[0] == 0 and pressures[0] != 0 or flows[0] > 0 and pressures[0] == 0 or
              any(first >= second for first, second in zip(pressures, pressures[1:]))):
            raise ValueError('流阻曲线须从零流量、零压降起递增')
        return cls(flows, pressures)

    def value(self, flow, *, pump=False):
        if not pump and 0 <= flow < self.flows[0]:
            return self.pressures[0] * flow / self.flows[0]
        upper = max(1, min(len(self.flows) - 1, bisect_right(self.flows, flow)))
        lower = upper - 1
        slope = (self.pressures[upper] - self.pressures[lower]) / (self.flows[upper] - self.flows[lower])
        return self.pressures[lower] + slope * (flow - self.flows[lower])

    def includes(self, flow):
        return self.flows[0] - 1e-8 <= flow <= self.flows[-1] + 1e-8


def filmtec_temperature_factor(temperature):
    # DuPont FilmTec RO/NF Technical Manual 45-D01504-en, equations 73–74.
    exponent = 2640 if temperature >= 25 else 3020
    return exp(exponent * (1 / 298 - 1 / (273 + temperature)))


def filmtec_osmotic_bar(tds, temperature, rejection, recovery):
    # For low-recovery single elements use the arithmetic mean feed-side TDS.
    # Qf*Cf = Qp*Cp + Qc*Cc, with observed rejection referenced to inlet TDS.
    concentrate = tds * (1 + rejection * recovery / (1 - recovery))
    permeate = tds * (1 - rejection)
    return 0.00084 * ((tds + concentrate) / 2 - permeate) * (temperature + 273) / 298
