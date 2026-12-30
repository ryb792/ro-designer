"""Event-driven, quasi-steady simulation of a single RO bladder tank."""

import math
from dataclasses import dataclass
from decimal import Decimal

from dynamic_input import MAX_EVENTS, prepare
from solver import dynamic_hydraulics, edge_flows
from tank_physics import TankRate, TankState, advance_tank, tank_rate
from water_quality import Frame, QualityTransport, STEP_S, Transfer


TIME_TOL = 1e-7
EMPTY_TOL_L = 1e-8
FLOW_TOL = 1e-9
PRESSURE_TOL = 1e-8
FLOW_KEYS = ("inlet", "faucet", "waste", "membrane", "flush", "tank")


class StopSimulation(ValueError):
    def __init__(self, code, message, component_id=None):
        super().__init__(message)
        self.code = code
        self.component_id = component_id


@dataclass
class Trial:
    volume_l: float
    state: TankState | None
    endpoint: dict
    quadrature_end: dict
    start_rate: TankRate
    end_rate: TankRate
    error_l: float
    crossing: str | None
    quality: Transfer | None = None
    quality_frame: Frame | None = None
    quality_direction_change: bool = False


def next_contact(sense, previous):
    p = sense["pressure_bar"]
    if p is None:
        return previous
    lower_bound = sense.get("pressure_lower_bound", False)
    if sense["type"] == "high_switch":
        if p >= sense["p_off"] - PRESSURE_TOL:
            return False
        if p <= sense["p_on"] + PRESSURE_TOL and not lower_bound:
            return True
    else:
        if p <= sense["p_off"] + PRESSURE_TOL and not lower_bound:
            return False
        if p >= sense["p_on"] - PRESSURE_TOL:
            return True
    return previous


def _state_summary(snapshot, contacts):
    electrical = snapshot['electrical']
    devices = electrical['electrical_status']
    groups = electrical['supply_capacity']
    limit = groups[0]['limit_a'] if len(groups) == 1 and len(groups[0]['sources']) == 1 else None
    return {
        "switches": {cid: {**sense, "contact": contacts[cid]}
                     for cid, sense in snapshot["switches"].items()},
        "pumps": snapshot["pumps"], "valves": snapshot["valves"],
        "relay_closed": electrical["relay_closed"], "controller": electrical["controller"],
        "control_rules": electrical["rule_states"], "electrical_status": devices,
        **({'electrical_capacity': {'draw_a': electrical['total_current_a'], 'limit_a': limit, 'groups': groups}} if groups else {}),
    }


class Simulation:
    def __init__(self, prepared, lib, cancel):
        (self.graph, self.tank_id, self.model, self.state, self.contacts,
         self.duration, self.max_step, self.sample_interval, self.schedule,
         self.mode, self.fingerprint, self.assumptions, self.quality_settings, self.capture_edge_flows) = prepared
        self.lib, self.cancel = lib, cancel
        self.nodes = {node["id"]: node for node in self.graph["nodes"]}
        self.initial = self.state
        self.time = 0.0
        self.samples, self.events, self.diagnostics = [], [], []
        self.integrals = dict.fromkeys(FLOW_KEYS, 0.0)
        self.salt_in = self.salt_out = 0.0
        self.pump_runtime = 0.0
        self.pump_starts = self.pump_stops = 0
        self.first_full = self.recovery_start = self.recovery = None
        self.was_full = False
        self.snapshot = None
        self.warnings = set()
        self.max_residual = 0.0
        self.quality = None
        self.electrical_timers = {}
        self.timer_events = 0

    def _check_cancel(self):
        if self.cancel and self.cancel():
            raise StopSimulation("cancelled", "已取消，保留最后一个有效时间点之前的结果")

    def _event(self, kind, component_id, reason, before=None, after=None):
        self.events.append({"kind": kind, "time_s": self.time, "component_id": component_id,
                            "before": before, "after": after, "reason": reason})

    def _sample(self, phase=None):
        if self.snapshot is None:
            return
        if (phase is None and self.samples and self.samples[-1]["time_s"] == self.time
                and self.samples[-1]["phase"] == "after"):
            return  # The event already sampled the state at this time.
        snapshot = self.snapshot
        row = {
            "time_s": self.time, "phase": phase,
            "tank_volume_l": self.state.volume_l, "tank_pressure_bar": self.model.pressure(self.state.volume_l),
            "tank_tds_ppm": self.state.tds, "tank_salt_mg": self.state.salt_mg,
            "tank_port_pressure_bar": snapshot["tank_port_pressure_bar"],
            "flows_lmin": snapshot["flows_lmin"], "component_flows_lmin": snapshot["component_flows_lmin"],
            "flush_source_tds_ppm": snapshot["flush_source_tds_ppm"], "residual_max": snapshot["residual_max"],
            **_state_summary(snapshot, self.contacts),
        }
        if self.quality is not None:
            row["quality"] = self.quality.sample(snapshot, self.state)
        if self.capture_edge_flows:
            if 'edge_flows_lmin' not in snapshot:
                snapshot['edge_flows_lmin'] = edge_flows(*snapshot['_edge_flow_state'])
            row['edge_flows_lmin'] = snapshot['edge_flows_lmin']
        if self.samples and self.samples[-1]["time_s"] == self.time and self.samples[-1]["phase"] == phase:
            self.samples[-1] = row
        else:
            self.samples.append(row)

    def _fixed(self, state, contacts, warm=None, *, left_empty=False, left_tds=None):
        self._check_cancel()
        tank_params = self.nodes[self.tank_id]["params"]
        tank_params.update(mode="charging", p_now=self.model.pressure(state.volume_l),
                           tds_tank=left_tds if left_empty else state.tds)
        try:
            drive_contacts = {cid: value if value is not None else True for cid, value in contacts.items()}
            transport = self.quality_settings is not None
            # Only committed snapshots retain pressure. Predictor and event
            # localization probes may inspect pressures that were never reached.
            previous_pressure = self.snapshot["warm_start"][0] if self.snapshot else None
            snapshot = dynamic_hydraulics(self.graph, self.lib, drive_contacts, self.tank_id, warm,
                                          transport=transport, capture_edge_flows=self.capture_edge_flows,
                                          time_s=self.time, timer_started=self.electrical_timers,
                                          previous_pressure=previous_pressure)
            if state.volume_l == 0 and not left_empty and snapshot["flows_lmin"]["tank"] <= FLOW_TOL:
                # The collapsed bladder can absorb water above its precharge pressure,
                # but it cannot supply the negative flow of this pressure-boundary probe.
                tank_params["mode"] = "closed"
                snapshot = dynamic_hydraulics(self.graph, self.lib, drive_contacts, self.tank_id,
                                              snapshot["warm_start"], transport=transport,
                                              capture_edge_flows=self.capture_edge_flows,
                                              time_s=self.time, timer_started=self.electrical_timers,
                                              previous_pressure=previous_pressure)
                port_pressure = snapshot["tank_port_pressure_bar"]
                if port_pressure is not None and port_pressure > self.model.precharge_bar + PRESSURE_TOL:
                    raise StopSimulation("tank_boundary", "空桶入口压力高于预充表压，但没有可行的充水解", self.tank_id)
        except (ValueError, ArithmeticError) as exc:
            if isinstance(exc, StopSimulation):
                raise
            raise StopSimulation("hydraulic_failure", str(exc)) from exc
        snapshot["flows_lmin"] = {name: 0.0 if abs(flow) <= FLOW_TOL else flow
                                  for name, flow in snapshot["flows_lmin"].items()}
        return snapshot

    def _track_snapshot(self):
        self.warnings.update(self.snapshot["warnings"])
        self.max_residual = max(self.max_residual, self.snapshot["residual_max"])

    def _settle(self):
        old_snapshot = self.snapshot
        old_contacts = dict(self.contacts)
        warm = old_snapshot["warm_start"] if old_snapshot else None
        contacts = dict(old_contacts)
        for _ in range(12):
            snapshot = self._fixed(self.state, contacts, warm)
            following = {cid: next_contact(sense, contacts[cid]) for cid, sense in snapshot["switches"].items()}
            unknown = next((cid for cid in following if following[cid] is None), None)
            if unknown is not None:
                raise StopSimulation("contact_initial_state", f"开关 {unknown} 的感压不足以判断初始状态，请指定初始触点", unknown)
            if contacts == following:
                break
            contacts = following
            warm = snapshot["warm_start"]
        else:
            raise StopSimulation("control_oscillation", "切换后的水电耦合状态在 12 轮内没有稳定，已停止积分")
        self.contacts, self.snapshot = contacts, snapshot
        self.electrical_timers = snapshot["electrical"]["timer_started"]
        if self.quality_settings is not None and self.quality is None:
            self.quality = QualityTransport(self.quality_settings, self.mode, snapshot, self.state, self.graph)
        self._track_snapshot()
        self._control_events(old_snapshot, old_contacts)
        if self.state.volume_l == 0 and snapshot["flows_lmin"]["tank"] > FLOW_TOL:
            if old_snapshot is None or old_snapshot["flows_lmin"]["tank"] <= FLOW_TOL:
                self._event("tank_charging", self.tank_id, "空桶开始接收来水", "空桶", "充水")

    def _control_events(self, old_snapshot, old_contacts):
        old_electrical = old_snapshot['electrical'] if old_snapshot else {}
        electrical = self.snapshot['electrical']
        self._electrical_events(old_electrical, electrical)
        for cid, closed in electrical['relay_closed'].items():
            previous = old_electrical.get('relay_closed', {}).get(cid, False)
            if previous != closed:
                contact = electrical['electrical_status'][cid]['contact']
                reason = {'no': '继电器吸合，COM 接通 NO', 'nc': '继电器释放，COM 接通 NC',
                          'open': '继电器释放，COM 与 NO 断开'}[contact]
                self._event('relay_change', cid, reason, previous, closed)
        channel_labels = {'o_pump': '泵', 'o_inlet': '进水阀', 'o_flush': '冲洗阀'}
        for cid, board in electrical['controller'].items():
            previous = old_electrical.get('controller', {}).get(cid, {}).get('outputs_on', [])
            for channel, label in channel_labels.items():
                was_on, on = channel in previous, channel in board['outputs_on']
                if was_on != on:
                    self._event('control_output_change', cid, f'电脑板{label}输出{"开启" if on else "关闭"}', was_on, on)
        high_open, high_close = False, False
        for cid, sense in self.snapshot["switches"].items():
            contact = self.contacts[cid]
            old = old_contacts[cid]
            if old == contact:
                continue
            high = sense["type"] == "high_switch"
            high_open |= high and not contact
            high_close |= high and contact and old is False
            # Hydraulic pressure can be different or unknown once the circuit opens.
            before_sense = old_snapshot["switches"].get(cid, {}) if old_snapshot else {}
            self._event("contact_change", cid, "感压点到达恢复阈值" if contact else "感压点到达断开阈值",
                        {"contact": old, "pressure_bar": before_sense.get("pressure_bar")},
                        {"contact": contact, "pressure_bar": sense["pressure_bar"]})
        old_pumps = old_snapshot["pumps"] if old_snapshot else {}
        start, stop = False, False
        for cid, running in self.snapshot["pumps"].items():
            previous = old_pumps.get(cid, False)
            if previous == running:
                continue
            if running:
                start = True
                self.pump_starts += 1
                self._event("pump_start", cid, "泵按当前驱动进入运行", False, True)
            else:
                stop = True
                self.pump_stops += 1
                self._event("pump_stop", cid, "泵按当前驱动停止", True, False)
        if stop and high_open:
            self.was_full = True
            if self.first_full is None:
                self.first_full = self.time
            if self.recovery_start is not None and self.recovery is None:
                self.recovery = self.time - self.recovery_start
            self.recovery_start = None
        if start and high_close and self.was_full:
            self.recovery_start = self.time
        if old_snapshot is None and not any(self.snapshot["pumps"].values()):
            self.was_full = any(sense["type"] == "high_switch" and not self.contacts[cid]
                                and sense["pressure_bar"] is not None
                                and sense["pressure_bar"] >= sense["p_off"] - PRESSURE_TOL
                                for cid, sense in self.snapshot["switches"].items())
        if old_snapshot:
            for cid, opened in self.snapshot["valves"].items():
                previous = old_snapshot["valves"].get(cid)
                if opened != previous:
                    self._event("valve_change", cid, "阀门按当前驱动切换", previous, opened)

    def _electrical_events(self, old, current):
        fields = (('powered', 'electrical_power_change', '供电接通', '供电断开'),
                  ('signal', 'electrical_signal_change', 'IN 信号有效', 'IN 信号撤销'),
                  ('coil', 'relay_coil_change', '线圈通电', '线圈断电'))
        for cid, status in current['electrical_status'].items():
            if 'circuit_controlled' in status:
                continue  # Pump and valve transitions already have their own events.
            before = old.get('electrical_status', {}).get(cid, {})
            for field, kind, on, off in fields:
                active = status.get(field)
                previous = before.get(field, False)
                if isinstance(active, bool) and previous != active:
                    self._event(kind, cid, on if active else off, previous, active)

    def _trial(self, seconds):
        if self.quality is not None:
            return self._quality_trial(seconds)
        state, current, contacts = self.state, self.snapshot, self.contacts
        rate = tank_rate(state, current["flows_lmin"]["tank"], current["tank_tds_ppm"])
        euler_volume = state.volume_l + seconds * rate.volume_lps
        upper = self.model.max_volume_l
        if euler_volume <= 0 and rate.volume_lps < 0:
            predicted = TankState(0.0, 0.0)
            probe = self._fixed(predicted, contacts, current["warm_start"], left_empty=True, left_tds=state.tds)
        else:
            predicted = (TankState.from_tds(upper, state.tds) if euler_volume > upper
                         else advance_tank(state, seconds, rate))
            probe = self._fixed(predicted, contacts, current["warm_start"])
        predicted_rate = tank_rate(predicted, probe["flows_lmin"]["tank"], probe["tank_tds_ppm"],
                                   empty_outlet_tds_ppm=state.tds)
        volume = state.volume_l + seconds * (rate.volume_lps + predicted_rate.volume_lps) / 2
        error = abs(volume - euler_volume)
        if volume <= 0 and rate.volume_lps < 0:
            return Trial(volume, None, probe, probe, rate, predicted_rate, error, "empty")
        if volume >= upper and rate.volume_lps > 0:
            return Trial(volume, None, probe, probe, rate, predicted_rate, error, "limit")
        corrected = advance_tank(state, seconds, rate, predicted_rate)
        endpoint = (probe if corrected == predicted else self._fixed(corrected, contacts, probe["warm_start"]))
        crossing = "contact" if any(next_contact(sense, contacts[cid]) != contacts[cid]
                                    for cid, sense in endpoint["switches"].items()) else None
        return Trial(volume, corrected, endpoint, probe, rate, predicted_rate, error, crossing)

    def _quality_trial(self, seconds):
        quality, state, current = self.quality, self.state, self.snapshot
        start = quality.frame(current)
        predictor = quality.step(quality.cells, state, start, seconds)
        upper = self.model.max_volume_l
        predicted = predictor.tank if predictor.tank.volume_l <= upper else TankState.from_tds(upper, predictor.tank.tds)
        left_empty = predicted.volume_l == 0 and current["flows_lmin"]["tank"] < -FLOW_TOL
        probe = self._fixed(predicted, self.contacts, current["warm_start"],
                            left_empty=left_empty, left_tds=state.tds)
        finish = quality.frame(probe)
        average = quality.blend(start, finish)
        result = quality.step(quality.cells, state, average, seconds)
        volume = result.tank.volume_l
        error = abs(volume - predictor.tank.volume_l)
        rate = TankRate(0.0, 0.0)
        crossing = None
        endpoint = probe
        if volume == 0 and state.volume_l > 0 and current["flows_lmin"]["tank"] < -FLOW_TOL:
            crossing = "empty"
        elif volume >= upper and current["flows_lmin"]["tank"] > FLOW_TOL:
            crossing = "limit"
        else:
            if result.tank != predicted:
                endpoint = self._fixed(result.tank, self.contacts, probe["warm_start"])
            if any(next_contact(sense, self.contacts[cid]) != self.contacts[cid]
                   for cid, sense in endpoint["switches"].items()):
                crossing = "contact"
        return Trial(volume, result.tank, endpoint, probe, rate, rate, error, crossing, result, average,
                     quality.changes_direction(start, finish))

    def _locate(self, seconds, trial):
        low, high = 0.0, seconds
        left, right = None, trial
        # Always locate the earliest discontinuity, including a threshold that
        # precedes a volume limit within the same original proposed step.
        for _ in range(56):
            if high - low <= TIME_TOL and (right.crossing != "empty" or abs(right.volume_l) <= EMPTY_TOL_L):
                break
            mid = (low + high) / 2
            middle = self._trial(mid)
            if middle.crossing:
                high, right = mid, middle
            else:
                low, left = mid, middle
        if right.crossing == "limit":
            return low, left, "limit"
        return high, right, right.crossing

    def _accumulate(self, seconds, end, start_rate, end_rate):
        initial = self.snapshot
        for key in FLOW_KEYS:
            self.integrals[key] += (initial["flows_lmin"][key] + end["flows_lmin"][key]) * seconds / 120
        if any(initial["pumps"].values()):
            self.pump_runtime += seconds
        for rate in (start_rate, end_rate):
            if rate.volume_lps > 0:
                self.salt_in = (self.salt_in + rate.salt_mgps * seconds / 2
                                if self.salt_in is not None and rate.salt_mgps is not None else None)
            elif rate.volume_lps < 0:
                self.salt_out = (self.salt_out - rate.salt_mgps * seconds / 2
                                 if self.salt_out is not None and rate.salt_mgps is not None else None)

    def _commit(self, seconds, trial, crossing, *, scheduled_at_end=False):
        if trial is not None:
            # Integrate every reported stream with the same endpoint weights as
            # the tank. Corrected hydraulics is the next interval's initial state.
            if trial.quality is not None:
                self.quality.commit(trial.quality, self.time, seconds, trial.quality_frame, self.state)
                self.state = trial.quality.tank
                if any(self.snapshot["pumps"].values()):
                    self.pump_runtime += seconds
            elif crossing == "empty":
                self.state = advance_tank(self.state, seconds, trial.start_rate, trial.end_rate,
                                          empty_tolerance_l=EMPTY_TOL_L)
            else:
                self.state = trial.state
            if trial.quality is None:
                self._accumulate(seconds, trial.quadrature_end, trial.start_rate, trial.end_rate)
            self.time += seconds
            self.snapshot = trial.endpoint
            self._track_snapshot()
        if crossing == "empty":
            self._event("tank_empty", self.tank_id, "储水耗尽，桶停止供水")
        if crossing in ("empty", "contact") and not scheduled_at_end:
            self._sample("before")
            self._settle()
            self._sample("after")
        elif crossing == "limit":
            raise StopSimulation("tank_pressure_limit", "压力桶达到输入的额定压力或有效容积计算上限", self.tank_id)

    def _settle_due_timer(self):
        deadline = self.snapshot['electrical']['next_timer_s']
        if deadline is not None and deadline <= self.time + TIME_TOL:
            if self.timer_events >= MAX_EVENTS:
                raise StopSimulation('timer_event_limit', f'定时切换已达 {MAX_EVENTS} 次，请缩短仿真时长或加长循环周期')
            self.timer_events += 1
            self._sample('before')
            self._settle()
            self._sample('after')

    def _advance_to(self, end_time, *, scheduled_at_end=False):
        while end_time - self.time > TIME_TOL:
            self._check_cancel()
            self._settle_due_timer()
            deadline = self.snapshot['electrical']['next_timer_s']
            stop_time = min(end_time, deadline) if deadline is not None else end_time
            span = stop_time - self.time
            flow = self.snapshot["flows_lmin"]["tank"]
            rate = tank_rate(self.state, flow, self.snapshot["tank_tds_ppm"])
            if abs(flow) <= FLOW_TOL:
                if self.quality is not None:
                    frame = self.quality.frame(self.snapshot)
                    seconds = min(span, self.max_step, STEP_S) if any(
                        abs(link.flow_lmin) > FLOW_TOL for link in frame.links.values()) else span
                    result = self.quality.step(self.quality.cells, self.state, frame, seconds)
                    self.quality.commit(result, self.time, seconds, frame, self.state)
                    self.state = result.tank
                    if any(self.snapshot["pumps"].values()):
                        self.pump_runtime += seconds
                    self.time += seconds
                    continue
                self._accumulate(span, self.snapshot, rate, rate)
                self.time = stop_time
                continue
            p_now = self.model.pressure(self.state.volume_l)
            p_next = max(self.model.precharge_bar, p_now + math.copysign(0.025, flow))
            pressure_step = abs(self.model.volume(p_next) - self.state.volume_l) / abs(rate.volume_lps)
            seconds = min(span, self.max_step, max(pressure_step, 0.01))
            if self.quality is not None:
                seconds = min(seconds, STEP_S)
            for _ in range(32):
                trial = self._trial(seconds)
                if trial.quality_direction_change and seconds > 0.05:
                    seconds /= 2
                    continue
                if trial.crossing or trial.error_l <= max(1e-6, abs(trial.volume_l - self.state.volume_l) * 0.003):
                    break
                seconds /= 2
            else:
                raise StopSimulation("integration_failure", "缩小时间步后，预测与修正水量仍不收敛", self.tank_id)
            crossing = trial.crossing
            if crossing:
                seconds, trial, crossing = self._locate(seconds, trial)
            coincident = scheduled_at_end and abs(self.time + seconds - end_time) <= TIME_TOL
            self._commit(seconds, trial, crossing, scheduled_at_end=coincident)
        self.time = end_time
        # At coincident times the scheduled external changes take effect first.
        if not scheduled_at_end:
            self._settle_due_timer()

    def _apply_events(self, events):
        self._sample("before")
        for event in events:
            cid, key, value = (event[field] for field in ("component_id", "parameter", "value"))
            params = self.nodes[cid]["params"]
            old = params.get(key)
            params[key] = value
            reason = '按计划切换电源' if key == 'enabled' else f'按计划更改 {key}'
            self._event("external_change", cid, reason, old, value)
        self._settle()
        self._sample("after")

    def run(self):
        status = "completed"
        try:
            pending = {}
            for entry in self.schedule:
                pending.setdefault(entry["time_s"], []).append(entry)
            if 0 in pending:
                self._apply_events(pending.pop(0))
            else:
                self._settle()
                self._sample()
            if self.model.rated_bar is not None and self.state.volume_l >= self.model.max_volume_l:
                if self.snapshot["flows_lmin"]["tank"] > FLOW_TOL:
                    raise StopSimulation("tank_pressure_limit", "压力桶已达额定压力且仍在充水", self.tank_id)
            # External event periods are expanded as decimals, so the regular
            # samples must use the same clock to share timestamps with events.
            interval = Decimal(str(self.sample_interval))
            duration = Decimal(str(self.duration))
            regular_times = (float(index * interval) for index in range(1, math.ceil(duration / interval)))
            for at in sorted({*regular_times, *pending, self.duration}):
                self._advance_to(at, scheduled_at_end=at in pending)
                if at in pending:
                    self._apply_events(pending[at])
                else:
                    self._sample()
        except StopSimulation as exc:
            status = "cancelled" if exc.code == "cancelled" else "stopped"
            if exc.code == "tank_pressure_limit":
                self._event("rated_pressure", exc.component_id, str(exc))
            self.diagnostics.append({"code": exc.code, "message": str(exc), "component_id": exc.component_id,
                                     "time_s": self.time})
            if self.snapshot is not None and (not self.samples or self.samples[-1]["time_s"] != self.time):
                self._sample()
        except (ValueError, ArithmeticError) as exc:
            status = "stopped"
            self.diagnostics.append({"code": "integration_failure", "message": str(exc), "time_s": self.time})
            if self.snapshot is not None and (not self.samples or self.samples[-1]["time_s"] != self.time):
                self._sample()
        return self._result(status)

    def _result(self, status):
        quality_result = self.quality.summary(self.state) if self.quality is not None else None
        balance = self.integrals["inlet"] - self.integrals["faucet"] - self.integrals["waste"]
        balance -= self.state.volume_l - self.initial.volume_l
        if quality_result is not None:
            v = self.quality.volumes
            self.integrals.update(inlet=v["inlet"] - v["return"], faucet=v["faucet"], waste=v["waste"],
                                  membrane=v["membrane"], flush=v["flush"],
                                  tank=self.state.volume_l - self.initial.volume_l)
            self.salt_in, self.salt_out = self.quality.tank_in, self.quality.tank_out
            balance = quality_result["water_balance_error_l"]
        salt = (self.initial.salt_mg, self.state.salt_mg, self.salt_in, self.salt_out)
        salt_balance = salt[0] + salt[2] - salt[3] - salt[1] if all(x is not None for x in salt) else None
        if abs(balance) > max(0.001, abs(self.integrals["inlet"]) * 0.001):
            self.diagnostics.append({"code": "water_balance", "message": "全周期水量守恒误差超过容差", "time_s": self.time})
            if status == "completed":
                status = "stopped"
        if salt_balance is not None and abs(salt_balance) > max(1e-4, abs(self.salt_in) * 0.001):
            self.diagnostics.append({"code": "salt_balance", "message": "桶内盐质量守恒误差超过容差", "time_s": self.time})
            if status == "completed":
                status = "stopped"
        if quality_result is not None:
            mass_error = quality_result["solute_balance_error_mg"]
            initial_mass = quality_result["ledger"]["initial_solute_mg"]
            incoming_mass = quality_result["ledger"]["inlet_solute_mg"]
            if mass_error is not None and abs(mass_error) > max(1e-4, (initial_mass + incoming_mass) * 0.001):
                self.diagnostics.append({"code": "quality_solute_balance", "message": "全网络溶质守恒误差超过容差",
                                         "time_s": self.time})
                if status == "completed":
                    status = "stopped"
        result = {
            "ok": status == "completed", "status": status, "mode": self.mode,
            "duration_s": self.duration, "elapsed_s": self.time,
            "samples": self.samples, "events": self.events,
            "totals": {**{f"{key}_l": value for key, value in self.integrals.items()},
                       "first_full_s": self.first_full, "recovery_s": self.recovery,
                       "pump_runtime_s": self.pump_runtime, "pump_starts": self.pump_starts, "pump_stops": self.pump_stops,
                       "water_balance_error_l": balance, "tank_salt_balance_error_mg": salt_balance,
                       "tank_salt_in_mg": self.salt_in, "tank_salt_out_mg": self.salt_out,
                       "max_hydraulic_residual": self.max_residual},
            "diagnostics": self.diagnostics,
            "warnings": sorted(self.warnings), "assumptions": self.assumptions,
            "input_fingerprint": self.fingerprint,
        }
        if quality_result is not None:
            result["quality"] = quality_result
        return result


def simulate(request, lib, cancel=None):
    """Run against a private copy of the input. Cancel returns a valid partial result."""
    try:
        prepared = prepare(request, lib)
    except (ValueError, ArithmeticError) as exc:
        return {"ok": False, "status": "stopped", "samples": [], "events": [], "totals": {},
                "diagnostics": [{"code": "invalid_input", "message": str(exc), "time_s": 0}],
                "assumptions": [], "input_fingerprint": None}
    return Simulation(prepared, lib, cancel).run()
