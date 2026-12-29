"""Time-domain reference behavior for the pictured YYC-2S module."""

from math import floor

from hydraulic_models import number


SUPPORTED_MODES = ('P-11', 'P-13', 'P-14', 'P-17', 'P-18', 'P-22', 'P-24', 'P-28', 'P-31')
TIME_TOL = 1e-7
TIME_SCALES = ((0.01, 9.99, 0.01), (0.1, 99.9, 0.1), (1, 999, 1), (60, 999 * 60, 60))


def _valid_duration(value):
    return number(value) and any(low <= value <= high and abs(value - round(value / step) * step) <= TIME_TOL
                                 for low, high, step in TIME_SCALES)


def _state(mode, powered, signal, energized=False, delay_s=0, due_s=None):
    condition = powered and (mode in ('P-18', 'P-28', 'P-31') or signal)
    return {'mode': mode, 'condition': condition, 'energized': energized,
            'delay_s': delay_s, 'due_s': due_s,
            'next_energized': None if due_s is None else not energized}


def _pending(deadline, now):
    return deadline is not None and deadline > now + TIME_TOL


def _pulse(mode, signal, now, previous, duration):
    deadline = previous.get('due_s')
    active = _pending(deadline, now)
    rising = signal and not previous.get('signal', False)
    if rising and (not active or mode == 'P-14'):
        deadline = now + duration
        active = True
    return active, deadline if active else None


def _delayed_signal(mode, signal, now, previous, duration):
    energized = previous.get('energized', False)
    if mode == 'P-17':
        if signal:
            return True, None
    elif mode == 'P-22' and not signal:
        return False, None

    if energized == signal:
        return energized, None
    deadline = previous.get('due_s') if signal == previous.get('signal') else None
    if deadline is None:
        deadline = now + duration
    return (energized, deadline) if _pending(deadline, now) else (signal, None)


def _power_mode(mode, now, power_on, a_s, b_s):
    if mode in ('P-18', 'P-28'):
        deadline = power_on + a_s
        pending = _pending(deadline, now)
        energized = pending if mode == 'P-18' else not pending
        return energized, deadline if pending else None

    period = a_s + b_s
    started_cycle = power_on + floor((now - power_on + TIME_TOL) / period) * period
    energized = _pending(started_cycle + a_s, now)
    return energized, started_cycle + (a_s if energized else period)


def evaluate_timer(params, powered, signal, time_s=None, previous=None):
    """Return contact state, next event memory, and any warning.

    NC is the complement of energized. The caller commits memory only once
    power and signal have settled. Initial power-up treats a high input as
    a new trigger. Omitting time_s evaluates the settled contact position.
    """
    mode = params.get('yyc_mode', 'P-11')
    if not isinstance(mode, str) or mode not in SUPPORTED_MODES:
        return _state('未支持', False, False), None, 'YYC-2S 模式无法仿真，采用触点释放状态。'
    a_s = 0 if mode == 'P-11' else params.get('yyc_a_s', 1.0)
    b_s = params.get('yyc_b_s', 1.0) if mode == 'P-31' else 0
    values = (a_s, b_s) if mode == 'P-31' else (a_s,)
    if mode != 'P-11' and not all(_valid_duration(value) for value in values):
        warning = 'YYC-2S 定时参数超出面板可设档位，采用触点释放状态。'
        return _state(mode, False, False), None, warning
    if not powered:
        return _state(mode, False, False, delay_s=a_s), None, None
    if mode == 'P-11':
        return _state(mode, True, signal, signal), None, None
    if time_s is None:
        if mode == 'P-31':
            warning = 'YYC-2S P-31 持续循环，没有固定稳态，稳态结果采用触点释放状态。请用动态仿真查看。'
            return _state(mode, True, signal, delay_s=a_s), None, warning
        energized = mode == 'P-28' or (mode in ('P-17', 'P-22', 'P-24') and signal)
        return _state(mode, True, signal, energized, a_s), None, None

    settings = (mode, a_s, b_s)
    if not previous or previous.get('settings') != settings:
        previous = {'power_on': time_s}
    power_on = previous['power_on']
    if mode in ('P-13', 'P-14'):
        energized, deadline = _pulse(mode, signal, time_s, previous, a_s)
    elif mode in ('P-17', 'P-22', 'P-24'):
        energized, deadline = _delayed_signal(mode, signal, time_s, previous, a_s)
    else:
        energized, deadline = _power_mode(mode, time_s, power_on, a_s, b_s)
    memory = {'settings': settings, 'power_on': power_on, 'signal': signal,
              'energized': energized, 'due_s': deadline}
    return _state(mode, True, signal, energized, a_s, deadline), memory, None
