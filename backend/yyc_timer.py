"""Time-domain reference for the 32 YYC-2S modes listed in the Chinese manual."""

from dataclasses import dataclass
from math import floor

from hydraulic_models import number


SUPPORTED_MODES = tuple(f'P-{group}{index}' for group in range(1, 5) for index in range(1, 9))
TIME_TOL = 1e-7
TIME_SCALES = ((0.01, 9.99, 0.01), (0.1, 99.9, 0.1), (1, 999, 1), (60, 999 * 60, 60))
POWER_MODES = ('P-18', 'P-28', 'P-31', 'P-34', 'P-44')
FALL_MODES = ('P-23', 'P-41', 'P-42', 'P-43')
COUNT_MODES = ('P-46', 'P-47', 'P-48')
B_TIME_MODES = tuple(f'P-3{index}' for index in range(1, 9)) + (
    'P-42', 'P-43', 'P-44', 'P-45', 'P-47', 'P-48',
)


@dataclass(frozen=True)
class Timings:
    a_s: float = 0
    b_s: float = 0
    c_s: float = 0
    a_count: int = 0
    c_count: int = 0


@dataclass(frozen=True)
class Input:
    t: float
    power_on: float
    signal: bool
    last: dict

    @property
    def rising(self):
        return self.signal and not self.last.get('signal', False)

    @property
    def falling(self):
        return not self.signal and self.last.get('signal', False)


@dataclass(frozen=True)
class Output:
    energized: bool = False
    due_s: float | None = None
    next_energized: bool | None = None
    start_s: float | None = None
    pulse_count: int = 0
    recent_pulses: tuple = ()


def _valid_duration(value):
    return number(value) and any(low <= value <= high and abs(value - round(value / step) * step) <= TIME_TOL
                                 for low, high, step in TIME_SCALES)


def _valid_count(value):
    return number(value) and 1 <= value <= 999 and value == round(value)


def _timings(mode, params):
    times = []
    for letter, used in (('a', mode not in ('P-11', 'P-12') + COUNT_MODES),
                         ('b', mode in B_TIME_MODES), ('c', mode == 'P-48')):
        value = params.get(f'yyc_{letter}_s', 1.0) if used else 0
        if used and not _valid_duration(value):
            return None
        times.append(float(value))
    counts = []
    for letter, used in (('a', mode in COUNT_MODES), ('c', mode in ('P-44', 'P-45'))):
        value = params.get(f'yyc_{letter}_count', 1) if used else 0
        if used and not _valid_count(value):
            return None
        counts.append(int(value))
    return Timings(*times, *counts)


def _state(mode, powered, signal, timing, output):
    input_active = not signal if mode in FALL_MODES else signal
    return {'mode': mode, 'condition': powered and (mode in POWER_MODES or input_active),
            'energized': output.energized, 'delay_s': timing.a_s, 'due_s': output.due_s,
            'next_energized': output.next_energized}


def _pending(deadline, now):
    return deadline is not None and deadline > now + TIME_TOL


def _pulse(mode, inp, timing):
    now = inp.t
    deadline = inp.last.get('due_s')
    active = _pending(deadline, now)
    trigger = inp.falling if mode == 'P-41' else inp.rising or (mode == 'P-26' and inp.falling)
    if trigger:
        if not active or mode in ('P-14', 'P-26'):
            deadline, active = now + timing.a_s, True
        elif mode == 'P-15':
            deadline += timing.a_s
        elif mode == 'P-16':
            active = False
    return Output(True, deadline, False) if active else Output()


def _level_delay(mode, inp, timing):
    target = not inp.signal if mode == 'P-23' else inp.signal
    if (mode == 'P-17' and target) or (mode in ('P-22', 'P-23') and not target):
        return Output(target)
    old = inp.last.get('energized', False)
    if old == target:
        return Output(old)
    deadline = inp.last.get('due_s') if inp.signal == inp.last.get('signal') else None
    if deadline is None:
        deadline = inp.t + timing.a_s
    return Output(old, deadline, target) if _pending(deadline, inp.t) else Output(target)


def _latch(mode, inp, timing):
    old = inp.last.get('energized', False)
    if mode == 'P-12':
        return Output(old != inp.rising)
    deadline = inp.last.get('due_s')
    if mode == 'P-21':
        if old:
            return Output(True)
        if deadline is None and inp.rising:
            deadline = inp.t + timing.a_s
        if deadline is None:
            return Output()
        return Output(False, deadline, True) if _pending(deadline, inp.t) else Output(True)
    # P-25 requires a new sustained signal after each completed toggle.
    if not inp.signal:
        return Output(old)
    if inp.rising:
        deadline = inp.t + timing.a_s
    if deadline is None:
        return Output(old)
    return Output(old, deadline, not old) if _pending(deadline, inp.t) else Output(not old)


def _watchdog(inp, timing):
    # A sustained high or low is not a pulse train. Each rising edge rearms the watchdog.
    deadline = inp.t + timing.a_s if inp.rising else inp.last.get('due_s', inp.power_on + timing.a_s)
    if _pending(deadline, inp.t):
        return Output(False, deadline, True)
    return Output(True)


def _cycles(mode, inp, timing):
    start = inp.last.get('start_s')
    period = timing.a_s + timing.b_s
    count = timing.c_count
    if start is not None and count and not _pending(start + period * count, inp.t):
        start = None
    if mode in ('P-31', 'P-44'):
        start = inp.power_on
    elif mode == 'P-32':
        start = (inp.t if start is None else start) if inp.signal else None
    elif mode == 'P-33' and inp.rising:
        start = inp.t if start is None else None
    elif mode == 'P-45' and start is None and inp.rising:
        start = inp.t
    if start is None:
        return Output()

    # Derive phase boundaries from the initial start to avoid cycle-to-cycle drift.
    index = floor((inp.t - start + TIME_TOL) / period)
    if count and index >= count:
        return Output()
    off_at = start + index * period + timing.a_s
    if _pending(off_at, inp.t):
        return Output(True, off_at, False, start)
    return Output(False, start + (index + 1) * period, True if not count or index + 1 < count else None, start)


def _sequence(mode, inp, timing):
    a_s, b_s = timing.a_s, timing.b_s
    start = inp.last.get('start_s')
    if mode == 'P-37':
        phases = ((a_s, True), (b_s, False))
    elif mode == 'P-38':
        phases = ((a_s, True), (b_s, False), (a_s, True))
    else:
        phases = ((a_s, False), (b_s, True))
    if start is not None and not _pending(start + sum(duration for duration, _ in phases), inp.t):
        start = None
    if mode == 'P-34':
        start = inp.power_on
    elif start is None:
        trigger = inp.falling if mode in ('P-42', 'P-43') else inp.rising
        if trigger:
            start = inp.t
    if start is None or (mode == 'P-36' and not inp.signal):
        return Output()
    if mode == 'P-43' and inp.signal and inp.t <= start + a_s + TIME_TOL:
        return Output()

    # Retriggers during an existing sequence are ignored. The final released
    # phase can still have a deadline because it prevents another trigger.
    deadline = start
    for index, (duration, energized) in enumerate(phases):
        deadline += duration
        if _pending(deadline, inp.t):
            closing = phases[index + 1][1] if index + 1 < len(phases) else False
            return Output(energized, deadline, None if energized == closing else closing, start)
    return Output()


def _count_pulses(mode, inp, timing):
    if mode == 'P-46' and inp.last.get('energized', False):
        return Output(True)
    deadline = inp.last.get('due_s')
    if inp.last.get('energized', False) and _pending(deadline, inp.t):
        return Output(True, deadline, False)

    if mode == 'P-48':
        # Keep a sliding window. A pulse at the expiration timestamp belongs
        # to the new window, and one sustained level contributes only one edge.
        pulses = tuple(at for at in inp.last.get('recent_pulses', ()) if _pending(at + timing.c_s, inp.t))
        if inp.rising:
            pulses += (inp.t,)
        if len(pulses) > timing.a_count:
            return Output(True, inp.t + timing.b_s, False)
        window_end = pulses[0] + timing.c_s if pulses else None
        return Output(due_s=window_end, recent_pulses=pulses)

    count = inp.last.get('pulse_count', 0) + int(inp.rising)
    if count > timing.a_count:
        if mode == 'P-46':
            return Output(True)
        return Output(True, inp.t + timing.b_s, False)
    return Output(pulse_count=count)


def _step(mode, inp, timing):
    if mode in ('P-12', 'P-21', 'P-25'):
        return _latch(mode, inp, timing)
    if mode in ('P-13', 'P-14', 'P-15', 'P-16', 'P-26', 'P-41'):
        return _pulse(mode, inp, timing)
    if mode in ('P-17', 'P-22', 'P-23', 'P-24'):
        return _level_delay(mode, inp, timing)
    if mode == 'P-27':
        return _watchdog(inp, timing)
    if mode in ('P-18', 'P-28'):
        deadline = inp.power_on + timing.a_s
        if _pending(deadline, inp.t):
            return Output(mode == 'P-18', deadline, mode == 'P-28')
        return Output(mode == 'P-28')
    if mode in ('P-31', 'P-32', 'P-33', 'P-44', 'P-45'):
        return _cycles(mode, inp, timing)
    if mode in COUNT_MODES:
        return _count_pulses(mode, inp, timing)
    return _sequence(mode, inp, timing)


def _steady(mode, signal):
    if mode in ('P-31', 'P-33') or (mode == 'P-32' and signal):
        return Output(), '循环状态不能由稳态确定，稳态按触点释放显示。请用动态仿真查看。'
    if mode in ('P-12', 'P-21', 'P-25', 'P-46'):
        return Output(), '输出取决于触发历史，稳态按触点释放显示。请用动态仿真查看。'
    if mode in ('P-28', 'P-27') or (mode == 'P-23' and not signal):
        return Output(True), None
    return Output(mode in ('P-11', 'P-17', 'P-22', 'P-24') and signal), None


def evaluate_timer(params, powered, signal, time_s=None, previous=None):
    """Return contact state, next event memory, and any warning.

    NC is the complement of energized. The caller commits memory only once
    power and signal have settled. Initial power-up treats a high input as
    a new trigger. Omitting time_s evaluates the settled contact position.
    """
    mode = params.get('yyc_mode', 'P-11')
    if not isinstance(mode, str) or mode not in SUPPORTED_MODES:
        return _state('未支持', False, False, Timings(), Output()), None, '模式无法仿真，采用触点释放状态。'
    timing = _timings(mode, params)
    if timing is None:
        warning = '定时或计数参数超出面板可设档位，采用触点释放状态。'
        return _state(mode, False, False, Timings(), Output()), None, warning
    if not powered:
        return _state(mode, False, False, timing, Output()), None, None
    if mode == 'P-11':
        return _state(mode, True, signal, timing, Output(signal)), None, None
    if time_s is None:
        output, warning = _steady(mode, signal)
        return _state(mode, True, signal, timing, output), None, warning

    settings = mode, timing.a_s, timing.b_s, timing.c_s, timing.a_count, timing.c_count
    if not previous or previous.get('settings') != settings:
        previous = {'power_on': time_s}
    inp = Input(time_s, previous['power_on'], signal, previous)
    output = _step(mode, inp, timing)
    memory = {'settings': settings, 'power_on': inp.power_on, 'signal': signal,
              'energized': output.energized, 'due_s': output.due_s, 'start_s': output.start_s,
              'pulse_count': output.pulse_count, 'recent_pulses': output.recent_pulses}
    return _state(mode, True, signal, timing, output), memory, None
