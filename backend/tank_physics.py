"""Isothermal bladder tank and conservative water/salt state updates."""

import math
from dataclasses import dataclass
from numbers import Real


LITERS_PER_US_GALLON = 3.785411784


def _finite(value):
    return isinstance(value, Real) and not isinstance(value, bool) and math.isfinite(value)


@dataclass(frozen=True)
class TankModel:
    """Effective gas/water volume and gauge pressures, all in liters or bar."""

    capacity_l: float
    precharge_bar: float
    ambient_bar: float = 1.01325
    rated_bar: float | None = None

    def __post_init__(self):
        if not _finite(self.capacity_l) or self.capacity_l <= 0:
            raise ValueError("压力桶有效总容积必须大于零")
        if not _finite(self.precharge_bar) or self.precharge_bar < 0:
            raise ValueError("压力桶预充表压必须为非负数")
        if not _finite(self.ambient_bar) or self.ambient_bar <= 0:
            raise ValueError("环境绝压必须大于零")
        if self.rated_bar is not None and (not _finite(self.rated_bar) or
                                           self.rated_bar <= self.precharge_bar):
            raise ValueError("压力桶额定表压必须高于预充表压")

    def pressure(self, volume_l: float) -> float:
        """Convert water volume to gauge pressure by the absolute-pressure gas law."""
        if not _finite(volume_l) or not 0 <= volume_l < self.capacity_l:
            raise ValueError("压力桶水量必须在零与有效总容积之间（不含总容积）")
        gas_ratio = volume_l / (self.capacity_l - volume_l)
        pressure_bar = self.precharge_bar + (self.precharge_bar + self.ambient_bar) * gas_ratio
        if not math.isfinite(pressure_bar):
            raise ValueError("压力桶水量过于接近有效总容积")
        return pressure_bar

    def volume(self, pressure_bar: float) -> float:
        """Convert gauge pressure to water volume. Check the rated limit separately."""
        if not _finite(pressure_bar) or pressure_bar < self.precharge_bar:
            raise ValueError("压力桶初始表压必须不低于预充表压")
        fraction = (pressure_bar - self.precharge_bar) / (pressure_bar + self.ambient_bar)
        volume_l = self.capacity_l * fraction
        if volume_l >= self.capacity_l:
            raise ValueError("压力桶表压对应的水量过于接近有效总容积")
        return volume_l

    @property
    def max_volume_l(self) -> float:
        """Water volume at the rated pressure, or below the gas-law singularity."""
        if self.rated_bar is not None:
            return self.volume(self.rated_bar)
        return math.nextafter(self.capacity_l, 0.0)


@dataclass(frozen=True)
class TankState:
    """Stored water and its dissolved salt mass in liters and mg, respectively."""

    volume_l: float
    salt_mg: float | None

    def __post_init__(self):
        if not _finite(self.volume_l) or self.volume_l < 0:
            raise ValueError("压力桶水量必须为非负数")
        if self.salt_mg is not None and (not _finite(self.salt_mg) or self.salt_mg < 0):
            raise ValueError("压力桶内盐质量必须为非负数或未知")
        if self.volume_l == 0 and self.salt_mg != 0:
            raise ValueError("空桶的盐质量必须为零")

    @classmethod
    def from_tds(cls, volume_l: float, tds_ppm: float | None):
        if not _finite(volume_l) or volume_l < 0:
            raise ValueError("压力桶水量必须为非负数")
        if tds_ppm is not None and (not _finite(tds_ppm) or tds_ppm < 0):
            raise ValueError("压力桶 TDS 必须为非负数或未知")
        if volume_l == 0:
            return cls(volume_l, 0.0)
        return cls(volume_l, None if tds_ppm is None else volume_l * tds_ppm)

    @property
    def tds(self) -> float | None:
        if self.salt_mg is None or self.volume_l == 0:
            return None
        return self.salt_mg / self.volume_l


@dataclass(frozen=True)
class TankRate:
    volume_lps: float
    salt_mgps: float | None


def tank_rate(state: TankState, flow_lmin: float, inlet_tds_ppm: float | None = None,
              *, empty_outlet_tds_ppm: float | None = None) -> TankRate:
    """Convert a signed hydraulic net flow to water and dissolved-salt rates.

    For the left limit of an emptying event, pass the approaching tank TDS as
    ``empty_outlet_tds_ppm``. The hydraulic solve after the event must stop outflow.
    """
    if not _finite(flow_lmin):
        raise ValueError("压力桶净流量必须为有效数值")
    flow_lps = flow_lmin / 60
    if flow_lps == 0:
        return TankRate(0.0, 0.0)
    if flow_lps > 0:
        tds = inlet_tds_ppm
    elif state.volume_l > 0:
        tds = state.tds
    else:
        tds = empty_outlet_tds_ppm
    if tds is not None and (not _finite(tds) or tds < 0):
        raise ValueError("水流 TDS 必须为非负数或未知")
    return TankRate(flow_lps, None if tds is None else flow_lps * tds)


def advance_tank(state: TankState, seconds: float, start_rate: TankRate,
                 end_rate: TankRate | None = None, *, empty_tolerance_l: float = 0.0) -> TankState:
    """Euler predictor or Heun corrector using the same quadrature for water and salt.

    Use a positive ``empty_tolerance_l`` only at a located emptying event. An
    overshoot larger than the specified roundoff allowance raises an error.
    """
    if not _finite(seconds) or seconds < 0:
        raise ValueError("积分时间必须为非负数")
    if not _finite(empty_tolerance_l) or empty_tolerance_l < 0:
        raise ValueError("排空事件容差必须为非负数")
    if seconds == 0:
        return state
    if end_rate is None:
        end_rate = start_rate
    delta_volume = (start_rate.volume_lps + end_rate.volume_lps) * (seconds / 2)
    volume = state.volume_l + delta_volume
    if (state.salt_mg is None or start_rate.salt_mgps is None or end_rate.salt_mgps is None):
        salt = None
    else:
        delta_salt = (start_rate.salt_mgps + end_rate.salt_mgps) * (seconds / 2)
        salt = state.salt_mg + delta_salt
    if delta_volume < 0 and abs(volume) <= empty_tolerance_l:
        if salt is not None:
            salt_tolerance = empty_tolerance_l * (state.tds or 0) + 8 * math.ulp(state.salt_mg)
            if abs(salt) > salt_tolerance:
                raise ValueError("排空试步未守恒，请缩小积分步长")
        return TankState(0.0, 0.0)
    return TankState(volume, salt)
