"""Conservative dissolved-solids transport on signed hydraulic snapshots."""

from collections import defaultdict, deque
from dataclasses import dataclass
import math
import warnings

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import MatrixRankWarning, lsmr, spsolve

from tank_physics import TankState


VOLUME_EPS = 1e-12
FLOW_EPS = 1e-9
STEP_S = 2.0
PIPE_CELLS = 3
TANK = ("tank",)


@dataclass(frozen=True)
class Link:
    source: object
    destination: object
    flow_lmin: float
    transmission: float = 1.0
    meter: str | None = None
    component: str | None = None


@dataclass(frozen=True)
class Frame:
    links: dict
    sources: dict


@dataclass
class Transfer:
    cells: dict
    tank: TankState
    volumes: dict
    salts: dict
    tank_in_mg: float | None
    tank_out_mg: float | None


def _add_mass(current, added):
    return None if current is None or added is None else current + added


def _sum_mass(values):
    total = 0.0
    for value in values:
        total = _add_mass(total, value)
    return total


def _ppm(volume, salt):
    return salt / volume if volume > VOLUME_EPS and salt is not None else None


def _mixed_outflow(capacity, incoming_l, leaving_l, soluble_l):
    """Return constant and incoming-mass terms of exact mixed-cell outflow."""
    if soluble_l <= VOLUME_EPS:
        return 0.0, 0.0
    if capacity == 0:
        return 0.0, 1.0
    turnover = soluble_l / capacity
    released = -math.expm1(-turnover)
    shared = (turnover * (0.5 - turnover / 6) if turnover < 1e-5
              else 1 - released / turnover)
    fill = max(0.0, incoming_l - leaving_l)
    fraction = (fill * released + leaving_l * shared) / max(incoming_l, VOLUME_EPS)
    return released, min(1.0, max(0.0, fraction))


def transfer(caps, cells, tank, frame, seconds, faucet_id=None):
    """Move liquid and solute for one step. A dry cell intercepts its fill volume."""
    edges, nominal = [], []
    incoming, outgoing = defaultdict(list), defaultdict(list)
    for link in frame.links.values():
        if abs(link.flow_lmin) <= FLOW_EPS:
            continue
        forward = link.flow_lmin > 0
        start, end = ((link.source, link.destination) if forward
                      else (link.destination, link.source))
        if start == end:
            continue
        index = len(edges)
        # RO rejection acts only in the feed-to-permeate direction.
        edges.append((start, end, link.transmission if forward else 1.0, link))
        nominal.append(abs(link.flow_lmin) * seconds / 60)
        incoming[end].append(index)
        outgoing[start].append(index)

    nodes = tuple(dict.fromkeys([*incoming, *outgoing]))
    supply = {**frame.sources, TANK: tank.tds}
    actual = nominal.copy()
    budgets = {node: sum(nominal[i] for i in ids) for node, ids in outgoing.items()}
    if TANK in outgoing and budgets[TANK] > tank.volume_l:
        factor = tank.volume_l / budgets[TANK]
        for i in outgoing[TANK]:
            actual[i] *= factor
    # Start at requested volume and propagate shortages downstream. This
    # retains established recirculation in filled loops and stops dry loops.
    unresolved = deque(node for node in outgoing if node not in supply)
    queued = set(unresolved)
    updates = 0
    while unresolved:
        node = unresolved.popleft()
        queued.remove(node)
        fill = caps.get(node, 0.0) - cells.get(node, (0.0, 0.0))[0]
        available = max(0.0, sum(actual[i] for i in incoming[node]) - max(0.0, fill))
        ratio = min(1.0, available / budgets[node])
        for i in outgoing[node]:
            volume = nominal[i] * ratio
            if actual[i] - volume > VOLUME_EPS:
                actual[i] = volume
                downstream = edges[i][1]
                if downstream in budgets and downstream not in supply and downstream not in queued:
                    unresolved.append(downstream)
                    queued.add(downstream)
        updates += 1
        if updates > max(1000, len(edges) * 100):
            raise ValueError("滞留水体积分配未收敛，请缩小积分步长")

    index = {node: i for i, node in enumerate(nodes)}
    incoming_volume = {node: sum(actual[i] for i in incoming[node]) for node in nodes}
    outgoing_volume = {node: sum(actual[i] for i in outgoing[node]) for node in nodes}
    branch_weight = [0.0] * len(edges)
    constants = np.zeros(len(nodes))
    fractions = {}
    unknown = set()
    for node in nodes:
        out_l = outgoing_volume[node]
        if node in supply:
            value = supply[node]
            if value is None and out_l > VOLUME_EPS:
                unknown.add(node)
            constants[index[node]] = out_l * (value or 0.0)
            for i in outgoing[node]:
                branch_weight[i] = actual[i] / out_l if out_l > VOLUME_EPS else 0.0
            continue
        soluble = sum(actual[i] * edges[i][2] for i in outgoing[node])
        if soluble <= VOLUME_EPS:
            continue
        old = cells.get(node, (0.0, 0.0))
        released, fraction = _mixed_outflow(caps.get(node, 0.0), incoming_volume[node], out_l, soluble)
        constants[index[node]] = (old[1] or 0.0) * released
        if old[1] is None and released > 0:
            unknown.add(node)
        fractions[node] = fraction
        for i in outgoing[node]:
            branch_weight[i] = actual[i] * edges[i][2] / soluble

    rows, cols, values = list(range(len(nodes))), list(range(len(nodes))), [1.0] * len(nodes)
    dependent = defaultdict(list)
    for i, (start, end, _, _) in enumerate(edges):
        coefficient = fractions.get(end, 0.0) * branch_weight[i]
        if coefficient:
            rows.append(index[end])
            cols.append(index[start])
            values.append(-coefficient)
            dependent[start].append(end)
    queue = deque(unknown)
    while queue:
        for end in dependent[queue.popleft()]:
            if end not in unknown:
                unknown.add(end)
                queue.append(end)
    if nodes:
        matrix = coo_matrix((values, (rows, cols)), shape=(len(nodes), len(nodes))).tocsc()
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", MatrixRankWarning)
            moved = spsolve(matrix, constants)
        if not np.isfinite(moved).all():
            # A sealed loop of only ideal junctions has no inventory or
            # prescribed TDS. The minimum mass solution sets that loop to zero.
            moved = lsmr(matrix, constants, atol=1e-12, btol=1e-12)[0]
        if np.max(np.abs(matrix @ moved - constants)) > 1e-7 or np.min(moved) < -1e-7:
            raise ValueError("水路溶质混合方程未收敛")
    edge_mass = [None if start in unknown and branch_weight[i] > 0 else
                 max(0.0, float(moved[index[start]]) * branch_weight[i])
                 for i, (start, _, _, _) in enumerate(edges)]

    def mass(indices):
        return _sum_mass(edge_mass[i] for i in indices)

    following = cells.copy()
    for node in caps.keys() & index.keys():
        old_l, old_salt = cells[node]
        volume = min(caps[node], max(0.0, old_l + incoming_volume[node] - outgoing_volume[node]))
        salt = _add_mass(old_salt, mass(incoming[node]))
        out_salt = mass(outgoing[node])
        salt = None if salt is None or out_salt is None else max(0.0, salt - out_salt)
        following[node] = (volume, salt if volume > VOLUME_EPS else 0.0)
    tank_in, tank_out = mass(incoming[TANK]), mass(outgoing[TANK])
    tank_volume = max(0.0, tank.volume_l + incoming_volume.get(TANK, 0.0) - outgoing_volume.get(TANK, 0.0))
    tank_salt = _add_mass(tank.salt_mg, tank_in)
    tank_salt = None if tank_salt is None or tank_out is None else max(0.0, tank_salt - tank_out)
    final_tank = TankState(tank_volume, tank_salt if tank_volume > VOLUME_EPS else 0.0)

    volumes = dict.fromkeys(("inlet", "return", "waste", "faucet", "selected", "flush", "membrane"), 0.0)
    salts = volumes.copy()
    for i, (start, end, _, link) in enumerate(edges):
        meter = link.meter
        if meter == "inlet" and start not in frame.sources:
            meter = "return"
        if meter == "membrane" and link.flow_lmin < 0:
            volumes[meter] -= actual[i]
            continue
        if meter in ("faucet", "waste") and link.flow_lmin < 0:
            continue
        if meter is not None:
            volumes[meter] += actual[i]
            salts[meter] = _add_mass(salts[meter], edge_mass[i])
        if meter == "faucet" and (faucet_id is None or link.component == faucet_id):
            volumes["selected"] += actual[i]
            salts["selected"] = _add_mass(salts["selected"], edge_mass[i])
    return Transfer(following, final_tank, volumes, salts, tank_in, tank_out)


class QualityTransport:
    def __init__(self, cfg, mode, snapshot, tank, graph):
        net = snapshot["_transport"]
        self.settings = cfg
        self.mode = mode
        self.tank_junction = next(e.junc_of_port["in"] for e in net.elems.values() if e.comp_id == "tank")
        self.caps = {}
        self.membranes = {}
        self.pipe_cells = {}
        pipe_paths = {}
        for element in net.elems.values():
            ports = element.junc_of_port
            if element.comp_id == "ro_mem":
                self.membranes[element.id] = (ports["in"], ports["perm"], ports["conc"])
                self.caps[(element.id, "feed")] = cfg["feed_volume_l"]
                self.caps[(element.id, "product")] = cfg["product_volume_l"]
        for path in net.transport_paths:
            if path.kind == "pipe":
                # Diameter and length use the same dimensions as hydraulic resistance.
                capacity = math.pi * path.params["d"] ** 2 * path.params["L"] * 250
                if capacity > VOLUME_EPS:
                    cells = tuple((path.id, "pipe", index) for index in range(PIPE_CELLS))
                    self.pipe_cells[path.id] = cells
                    self.caps.update(dict.fromkeys(cells, capacity / PIPE_CELLS))
                    pipe_paths[path.id] = path
        adjacency = defaultdict(set)
        for element in net.elems.values():
            if element.comp_id not in ("ro_mem", "flush_kit", "flush_valve_2way", "faucet",
                                       "inlet", "drain_outlet", "inline_restrictor", "ratio_valve"):
                for port in element.junc_of_port.values():
                    adjacency[port].update(element.junc_of_port.values())
        product = {ports[1] for ports in self.membranes.values()}
        queue = deque(product)
        while queue:
            for node in adjacency[queue.popleft()] - product:
                product.add(node)
                queue.append(node)
        if mode == "schematic" and cfg["schematic_pipe_volume_l"] > 0:
            # The inherited schematic merges ideal wires. Hold the missing
            # volumes in its corresponding mixed junctions.
            pipe_ids = {path_id.split(":", 1)[0] for path_id in self.pipe_cells}
            missing = [ji for ji in sorted(product) if len(net.junctions[ji].members) > 1 and
                       not any(eid in pipe_ids for eid, _ in net.junctions[ji].members)]
            if missing:
                pooled_capacity = cfg["schematic_pipe_volume_l"] / len(missing)
                self.caps.update(dict.fromkeys(missing, pooled_capacity))
        feed_tds = cfg.get("initial_feed_tds_ppm")
        if "initial_feed_tds_ppm" not in cfg:
            known = [node["params"].get("tds_in") for node in graph["nodes"] if node["component_id"] == "inlet"]
            feed_tds = max(known) if known and all(tds is not None for tds in known) else None
        self.cells = {}
        for cell, capacity in self.caps.items():
            is_product = ((isinstance(cell, int) and cell in product) or
                          (isinstance(cell, tuple) and cell[1] == "product"))
            if isinstance(cell, tuple) and cell[1] == "pipe":
                pipe = pipe_paths[cell[0]]
                is_product = pipe.j_from in product and pipe.j_to in product
            tds = cfg.get("initial_product_tds_ppm", 12.0) if is_product else feed_tds
            volume = capacity if cfg["initial_fill"] == "full" else 0.0
            self.cells[cell] = (volume, volume * tds if volume and tds is not None else
                                (None if volume else 0.0))
        self.cells = self._diffuse(self.cells, cfg["idle_s"], ())
        self.initial_volume, self.initial_mass = self._inventory(self.cells, tank)
        keys = ("inlet", "return", "faucet", "selected", "waste", "flush", "membrane")
        self.volumes = dict.fromkeys(keys, 0.0)
        self.salts = dict.fromkeys(keys, 0.0)
        self.tank_in = self.tank_out = 0.0
        self.cup_l = self.cup_mass = 0.0
        self.cup_peak = self.flush_start = self.flush_end = None
        self.flush_feed_start = self.flush_feed_end = None
        self.flush_seen = False
        self.draw_start = self.target = None
        self.draw_finished = False

    def _inventory(self, cells, tank):
        return (tank.volume_l + sum(v for v, _ in cells.values()),
                _add_mass(tank.salt_mg, _sum_mass(s for _, s in cells.values())))

    def _diffuse(self, cells, seconds, active):
        rate = self.settings["diffusion_lps"]
        if not (seconds > 0 and rate > 0):
            return cells
        result = cells.copy()
        for eid in self.membranes.keys() - set(active):
            feed, product = (eid, "feed"), (eid, "product")
            vf, mf = cells[feed]
            vp, mp = cells[product]
            if vf <= VOLUME_EPS or vp <= VOLUME_EPS:
                continue
            if mf is None or mp is None:
                result[feed], result[product] = (vf, None), (vp, None)
                continue
            equilibrium = (mf + mp) / (vf + vp)
            share = -math.expm1(-rate * seconds * (1 / vf + 1 / vp))
            new_product_mass = mp + share * (vp * equilibrium - mp)
            result[feed], result[product] = (vf, mf + mp - new_product_mass), (vp, new_product_mass)
        return result

    def frame(self, snapshot):
        net = snapshot["_transport"]
        signed = snapshot["component_flows_lmin"]
        sources, links = {}, {}
        for element in net.elems.values():
            if element.comp_id == "inlet":
                source = ("inlet", element.id)
                sources[source] = element.params.get("tds_in")
                links[source] = Link(source, element.junc_of_port["out"], signed.get(element.id, 0),
                                     meter="inlet", component=element.id)
        links[TANK] = Link(self.tank_junction, TANK, snapshot["flows_lmin"]["tank"])
        for eid, (j_feed, j_product, j_conc) in self.membranes.items():
            feed, product = (eid, "feed"), (eid, "product")
            q_product = signed.get(f"{eid}:perm", 0)
            q_conc = signed.get(f"{eid}:chan", 0)
            rejection = float(net.elems[eid].params.get("rejection", 97)) / 100
            links[(eid, "charge")] = Link(j_feed, feed, q_product + q_conc)
            links[(eid, "permeation")] = Link(feed, product, q_product,
                                               min(1.0, max(0.0, 1 - rejection)), "membrane")
            links[(eid, "permeate")] = Link(product, j_product, q_product)
            links[(eid, "concentrate")] = Link(feed, j_conc, q_conc)
        for path in net.paths:
            if path.kind in ("ro_perm", "ro_channel"):
                continue
            q = signed[path.id]
            eid = path.id.split(":", 1)[0]
            comp = net.elems[eid].comp_id
            start, end = path.j_from, path.j_to
            meter = "flush" if comp in ("flush_kit", "flush_valve_2way") else None
            if end == net.atm:
                end = ("outlet", path.id)
                # A negative pressure at an exterior outlet does not supply liquid.
                q = max(0.0, q)
                if meter == "flush":
                    split = ("flush discharge", path.id)
                    links[(path.id, "flush")] = Link(start, split, q, meter="flush")
                    start = split
                meter = "faucet" if comp == "faucet" else "waste"
            if path.id in self.pipe_cells:
                for cell in self.pipe_cells[path.id]:
                    links[cell] = Link(start, cell, q)
                    start = cell
            links[path.id] = Link(start, end, q, meter=meter, component=eid)
        return Frame(links, sources)

    @staticmethod
    def blend(start, finish):
        links = {}
        for key in dict.fromkeys([*start.links, *finish.links]):
            left, right = start.links.get(key), finish.links.get(key)
            proto = left or right
            q = ((left.flow_lmin if left else 0.0) + (right.flow_lmin if right else 0.0)) / 2
            links[key] = Link(proto.source, proto.destination, q, proto.transmission, proto.meter, proto.component)
        return Frame(links, start.sources)

    @staticmethod
    def changes_direction(start, finish):
        tolerance = 1e-6
        return any(abs(link.flow_lmin) > tolerance and abs(other.flow_lmin) > tolerance and
                   link.flow_lmin * other.flow_lmin < 0
                   for key, link in start.links.items() if (other := finish.links.get(key)) is not None)

    def step(self, cells, tank, frame, seconds):
        result = transfer(self.caps, cells, tank, frame, seconds, self.settings.get("faucet_id"))
        active = {eid for eid in self.membranes if any(
            abs(frame.links[(eid, name)].flow_lmin) > FLOW_EPS
            for name in ("charge", "permeation", "concentrate"))}
        result.cells = self._diffuse(result.cells, seconds, active)
        return result

    def _membrane_content(self, field, cells):
        states = [cells[(eid, field)] for eid in self.membranes if cells[(eid, field)][0] > VOLUME_EPS]
        volume = sum(v for v, _ in states)
        return volume, _ppm(volume, _sum_mass(s for _, s in states))

    def commit(self, result, start_time, seconds, frame, tank):
        v, m = result.volumes, result.salts
        if v["flush"] > VOLUME_EPS:
            if not self.flush_seen:
                _, self.flush_start = self._membrane_content("product", self.cells)
                _, self.flush_feed_start = self._membrane_content("feed", self.cells)
                self.flush_seen = True
            _, self.flush_end = self._membrane_content("product", result.cells)
            _, self.flush_feed_end = self._membrane_content("feed", result.cells)
        if v["selected"] > VOLUME_EPS:
            delivery_offset = 0.0
            beginning = None
            if self.draw_start is None:
                front = self._observe(self.cells, tank, frame, min(0.001, seconds))
                if front.volumes["selected"] <= VOLUME_EPS:
                    delivery_offset, beginning = self._delivery_prefix(tank, frame, seconds, VOLUME_EPS, result)
                self.draw_start = start_time + delivery_offset
            needed = min(v["selected"], max(0.0, self.settings["first_cup_l"] - self.cup_l))
            if not self.draw_finished and needed > VOLUME_EPS:
                # Integrate only the portion that reached the cup. The average
                # of the remaining discharge can be very different during washout.
                cup_seconds, filled = ((seconds, result) if needed == v["selected"] else
                                       self._delivery_prefix(tank, frame, seconds, needed, result))
                cup_tds = _ppm(filled.volumes["selected"], filled.salts["selected"])
                self.cup_l += needed
                self.cup_mass = _add_mass(self.cup_mass, None if cup_tds is None else needed * cup_tds)
                if cup_tds is not None:
                    instant = min(0.001, max(0.0, cup_seconds - delivery_offset))
                    front_tds = self._observed_tds(tank, frame, beginning, instant)
                    before_end = self._observe(self.cells, tank, frame, cup_seconds - instant)
                    back_tds = self._observed_tds(tank, frame, before_end, instant)
                    candidates = [self.cup_peak or 0.0, cup_tds,
                                  front_tds, back_tds]
                    self.cup_peak = max(value for value in candidates if value is not None)
            if not self.draw_finished:
                self._track_target(tank, frame, seconds, result, start_time, delivery_offset, beginning)
        elif self.draw_start is not None:
            self.draw_finished = True
        self.cells = result.cells
        for key in self.volumes:
            self.volumes[key] += v[key]
            self.salts[key] = _add_mass(self.salts[key], m[key])
        self.tank_in = _add_mass(self.tank_in, result.tank_in_mg)
        self.tank_out = _add_mass(self.tank_out, result.tank_out_mg)

    def sample(self, snapshot, tank):
        # A small observation interval measures actual delivery through wet
        # passages; it does not modify state or any accumulated metric.
        interval = 0.001
        obs = self._observe(self.cells, tank, self.frame(snapshot), interval)
        volume, product_tds = self._membrane_content("product", self.cells)
        _, feed_tds = self._membrane_content("feed", self.cells)
        return {"faucet_tds_ppm": _ppm(obs.volumes["selected"], obs.salts["selected"]),
                "permeate_tds_ppm": product_tds, "feed_tds_ppm": feed_tds,
                "flush_tds_ppm": _ppm(obs.volumes["flush"], obs.salts["flush"]),
                "faucet_flow_lmin": obs.volumes["selected"] * 60 / interval,
                "flush_flow_lmin": obs.volumes["flush"] * 60 / interval,
                "product_volume_l": volume}

    def _observe(self, cells, tank, frame, seconds):
        return transfer(self.caps, cells, tank, frame, seconds, self.settings.get("faucet_id"))

    def _observed_tds(self, tank, frame, prefix, seconds):
        observation = (self._observe(self.cells, tank, frame, seconds) if prefix is None else
                       self._observe(prefix.cells, prefix.tank, frame, seconds))
        return _ppm(observation.volumes["selected"], observation.salts["selected"])

    def _track_target(self, tank, frame, seconds, result, start_time, delivery_offset, beginning):
        threshold = self.settings["target_tds_ppm"]
        instant = min(0.001, seconds - delivery_offset)
        before_end = self._observe(self.cells, tank, frame, seconds - instant)
        end = self._observed_tds(tank, frame, before_end, instant)
        if end is None or end > threshold:
            self.target = None
            return
        front = self._observed_tds(tank, frame, beginning, instant)
        average = _ppm(result.volumes["selected"], result.salts["selected"])
        if front is not None and front <= threshold and average is not None and average <= threshold:
            if self.target is not None:
                return
            elapsed, prefix = delivery_offset, beginning
        else:
            # Locate the last observed transition into range within the step.
            # A whole-step average can hide high TDS at the beginning of a draw.
            low, elapsed, prefix = delivery_offset, seconds - instant, before_end
            while elapsed - low > max(instant / 4, 1e-8):
                mid = (low + elapsed) / 2
                probe = self._observe(self.cells, tank, frame, mid)
                value = self._observed_tds(tank, frame, probe, instant)
                if value is None or value > threshold:
                    low = mid
                else:
                    elapsed, prefix = mid, probe
        previous = prefix.volumes if prefix else {"waste": 0.0, "selected": 0.0}
        self.target = (start_time + elapsed - self.draw_start,
                       self.volumes["waste"] + previous["waste"], self.volumes["selected"] + previous["selected"])

    def _delivery_prefix(self, tank, frame, seconds, volume, result):
        """Locate where a fixed-flow substep first delivers the requested volume."""
        low, high = 0.0, seconds
        while high - low > 1e-8:
            middle = (low + high) / 2
            prefix = self._observe(self.cells, tank, frame, middle)
            if prefix.volumes["selected"] < volume:
                low = middle
            else:
                high, result = middle, prefix
        return high, result

    def summary(self, tank):
        volume, salt = self._inventory(self.cells, tank)
        v, m = self.volumes, self.salts
        water_error = self.initial_volume + v["inlet"] - v["return"] - v["waste"] - v["faucet"] - volume
        salt_values = (self.initial_mass, m["inlet"], m["return"], m["waste"], m["faucet"], salt)
        salt_error = (None if any(x is None for x in salt_values) else
                      self.initial_mass + m["inlet"] - m["return"] - m["waste"] - m["faucet"] - salt)
        time, drain, draw = self.target or (None, None, None)
        return {"settings": self.settings, "estimated": True,
                "first_cup_avg_tds_ppm": _ppm(self.cup_l, self.cup_mass),
                "first_cup_peak_tds_ppm": self.cup_peak if self.cup_mass is not None else None,
                "first_cup_l": self.settings["first_cup_l"], "first_cup_collected_l": self.cup_l,
                "first_cup_complete": self.cup_l >= self.settings["first_cup_l"] - VOLUME_EPS,
                "target_tds_ppm": self.settings["target_tds_ppm"],
                "time_to_target_s": time, "drain_to_target_l": drain, "draw_to_target_l": draw,
                "flush_l": v["flush"], "flush_start_tds_ppm": self.flush_start, "flush_end_tds_ppm": self.flush_end,
                "flush_feed_start_tds_ppm": self.flush_feed_start, "flush_feed_end_tds_ppm": self.flush_feed_end,
                "water_balance_error_l": water_error, "solute_balance_error_mg": salt_error,
                "ledger": {"initial_storage_l": self.initial_volume, "final_storage_l": volume,
                           "initial_solute_mg": self.initial_mass, "final_solute_mg": salt,
                           **{f"{key}_l": v[key] for key in ("inlet", "return", "faucet", "waste")},
                           **{f"{key}_solute_mg": m[key] for key in ("inlet", "return", "faucet", "waste")}}}
