"""Route planning service.

Owns the loaded in-memory state (systems, JD graph, gate graph, ship
classes) and exposes the high-level operations the controllers need:
plan a route, swap a hop on an existing route, find alternative systems
to swap *to*.
"""

import logging
import os
from itertools import pairwise
from typing import Iterator

from src.schemas.route import RouteStep
from src.schemas.ship import ShipClass
from src.schemas.system import SystemInfo
from src.services.avoid import ResolvedAvoid, hop_cost, parse_avoid, resolve_avoid
from src.pathfinder import find_route
from src.pathfinder.graph_builder import build_jump_graph
from src.pathfinder.single_criterion import _simulate_route
from src.stores.celestial_store import load_celestials
from src.stores.gate_store import build_gate_graph
from src.stores.intel_cache_store import (
    is_esi_cache_stale,
    load_cached_safe_spots,
    load_sovereignty,
    mark_esi_updated,
    save_cached_safe_spots,
    save_esi_activity,
    save_esi_jumps,
    save_esi_kills,
    save_sovereignty,
)
from src.stores.ship_store import get_effective_range, load_ship_classes
from src.stores.system_store import load_systems
from src.services.system_service import precompute_safety_scores

logger = logging.getLogger(__name__)

MAX_WAYPOINTS = 12


class RouteService:
    """Owns the loaded routing state and orchestrates the pathfinder.

    Construct once at startup, then call `initialize(app)` to populate.
    Handlers read it via `current_app.extensions["evecapnav"]["route_service"]`.
    """

    def __init__(self) -> None:
        self.systems: dict[int, SystemInfo] = {}
        self.graph: dict[int, list[tuple[int, float]]] = {}
        self.gate_graph: dict[int, list[tuple[int, bool, bool]]] = {}
        self.ship_classes: dict[str, ShipClass] = {}
        self.instance_path: str = ""
        self.region_names: dict[int, str] = {}
        self.constellation_names: dict[int, str] = {}

    def initialize(self, app) -> None:
        """Load SDE data, build graphs, fetch ESI on startup if stale, load sov."""
        self.instance_path = app.instance_path
        with app.app_context():
            logger.info("Loading systems from SDE...")
            self.systems.update(load_systems())
            logger.info("Loaded %d low/null-sec systems", len(self.systems))

            logger.info("Loading ship classes from SDE...")
            self.ship_classes.update(load_ship_classes())
            logger.info("Loaded %d ship classes", len(self.ship_classes))

            # Max possible range: JF @ JDC V = 5 * (1 + 0.20*5) = 10 LY
            max_range = max(
                get_effective_range(sc.base_range_ly, 5)
                for sc in self.ship_classes.values()
            )

            logger.info("Building jump graph (max range %.1f LY)...", max_range)
            self.graph.update(build_jump_graph(self.systems, max_range))

            logger.info("Building stargate graph...")
            self.gate_graph.update(build_gate_graph(self.systems))
            total_gate_edges = sum(len(v) for v in self.gate_graph.values())
            systems_with_gates = sum(1 for v in self.gate_graph.values() if v)
            print(
                f"[evecapnav] Gate graph ready: {systems_with_gates} systems with edges, "
                f"{total_gate_edges} directed edges",
                flush=True,
            )
            logger.info(
                "Gate graph: %d systems with edges, %d total directed edges",
                systems_with_gates,
                total_gate_edges,
            )
            if total_gate_edges == 0:
                print(
                    "[evecapnav] WARNING: Gate graph is EMPTY — gate routing will not work.",
                    flush=True,
                )
                logger.error(
                    "Gate graph is EMPTY — gate routing will not work. "
                    "Check that the SDE has 'mapStargate' and 'StargateDestination' tables."
                )

            logger.info("Loading safety scores...")
            scores = load_cached_safe_spots(app.instance_path)
            if scores is None:
                logger.info(
                    "No cache found, computing safety scores (this may take a minute)..."
                )
                celestials = load_celestials()
                scores = precompute_safety_scores(set(self.systems.keys()), celestials)
                save_cached_safe_spots(app.instance_path, scores)

            for sid, result in scores.items():
                if sid in self.systems:
                    self.systems[sid].safe_spot_au = round(result.nearest_au, 1)
                    self.systems[sid].safe_spot_warp = result.warp_between
                    self.systems[sid].safe_spot_nearest = result.nearest_label

            self._load_area_names()
            self._startup_esi_fetch(app.instance_path)
            logger.info("Route data initialization complete")

    def _startup_esi_fetch(self, instance_path: str) -> None:
        """ESI fetch on startup if cache is missing or stale (>1 hour).
        Uses a file lock to prevent concurrent writes from multiple processes.
        `fcntl` is Unix-only; on Windows we skip the lock (tests + dev only).
        """
        from typing import Any

        try:
            import fcntl as _fcntl_mod  # type: ignore[import-not-found]

            fcntl: Any = _fcntl_mod
        except ImportError:
            fcntl = None

        from src.clients.esi_client import (
            fetch_names_batch,
            fetch_sovereignty,
            fetch_system_jumps,
            fetch_system_jumps_from_api,
            fetch_system_kills,
            fetch_weekly_hourly_jumps,
        )
        from src.models.models import db
        from sqlalchemy import text

        lock_path = os.path.join(instance_path, ".esi_fetch.lock")
        try:
            lock_fd = open(lock_path, "w")
            if fcntl is not None:
                fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)

            if is_esi_cache_stale(instance_path):
                logger.info("ESI cache is stale or missing, fetching from ESI...")
                try:
                    kills = fetch_system_kills()
                    if kills:
                        save_esi_kills(instance_path, kills)
                    source = os.environ.get("JUMP_DATA_SOURCE", "esi")
                    if source == "fastapi":
                        api_url = os.environ.get(
                            "JUMP_API_URL", "http://localhost:8001"
                        )
                        jumps = fetch_system_jumps_from_api(api_url)
                    else:
                        jumps = fetch_system_jumps()
                    if jumps:
                        save_esi_jumps(instance_path, jumps)
                    if source == "fastapi":
                        api_url = os.environ.get(
                            "JUMP_API_URL", "http://localhost:8001"
                        )
                        activity = fetch_weekly_hourly_jumps(api_url)
                        if activity:
                            save_esi_activity(instance_path, activity)
                    sov = fetch_sovereignty()
                    if sov:
                        alliance_ids = [
                            v["alliance_id"] for v in sov.values() if v["alliance_id"]
                        ]
                        alliance_names = fetch_names_batch(list(set(alliance_ids)))
                        faction_names = {}
                        with db.engine.connect() as conn:
                            for row in conn.execute(
                                text(
                                    "SELECT parentTypeId, en FROM FactionName WHERE parentTypeCategory = ''"
                                )
                            ):
                                faction_names[row[0]] = row[1]
                        sov_rows = [
                            (
                                sid,
                                v["alliance_id"],
                                alliance_names.get(v["alliance_id"], ""),
                                v["faction_id"],
                                faction_names.get(v["faction_id"], ""),
                            )
                            for sid, v in sov.items()
                        ]
                        save_sovereignty(instance_path, sov_rows)
                    mark_esi_updated(instance_path)
                except Exception as e:
                    logger.warning("Failed to fetch ESI data on startup: %s", e)
            else:
                logger.info("ESI cache is fresh, skipping fetch")

            sov_data = load_sovereignty(instance_path)
            for sid, sov_info in sov_data.items():
                if sid in self.systems:
                    self.systems[sid].sov_alliance_id = sov_info["alliance_id"] or 0
                    self.systems[sid].sov_alliance_name = sov_info["alliance_name"]
                    self.systems[sid].sov_faction_name = sov_info["faction_name"]

            if fcntl is not None:
                fcntl.flock(lock_fd, fcntl.LOCK_UN)
            lock_fd.close()
        except OSError:
            logger.info("Another process is fetching ESI data, skipping")

    def _load_area_names(self) -> None:
        """Region/constellation names for the avoid picker. Older SDE dumps
        (and the test seed) may lack ConstellationName; those stay unnamed."""
        from sqlalchemy import text
        from sqlalchemy.exc import OperationalError

        from src.models.models import db

        for table, target in (
            ("RegionName", self.region_names),
            ("ConstellationName", self.constellation_names),
        ):
            try:
                with db.engine.connect() as conn:
                    rows = conn.execute(
                        text(
                            f"SELECT parentTypeId, en FROM {table} "
                            "WHERE parentTypeCategory = ''"
                        )
                    ).fetchall()
            except OperationalError:
                logger.warning("SDE has no %s table; names unavailable", table)
                continue
            target.update({r[0]: r[1] for r in rows if r[1]})

    def _system_name(self, system_id: int) -> str:
        s = self.systems.get(system_id)
        return s.name if s else str(system_id)

    def resolve_avoid_param(self, params: dict, allowed_ids: set[int]) -> ResolvedAvoid:
        unit = hop_cost(
            params["mode"],
            params["base_system_cost"],
            params["distance_exponent"],
            params["wait_weight"],
        )
        return resolve_avoid(
            parse_avoid(params.get("avoid", "")), self.systems, allowed_ids, unit
        )

    def search_avoid(self, q: str, limit: int = 12) -> list[dict]:
        """Typeahead across everything avoidable: regions, sov-holding
        alliances, constellations and systems. Prefix matches rank first."""
        q = q.strip().lower()
        if len(q) < 2:
            return []
        regions: dict[int, int] = {}
        constellations: dict[int, int] = {}
        alliances: dict[int, tuple[str, int]] = {}
        hits: list[tuple[int, int, str, dict]] = []

        def consider(kind: str, order: int, eid: int, name: str, detail: str) -> None:
            pos = name.lower().find(q)
            if pos < 0:
                return
            row = {"type": kind, "id": eid, "name": name, "detail": detail}
            hits.append((0 if pos == 0 else 1, order, name, row))

        for s in self.systems.values():
            regions[s.region_id] = regions.get(s.region_id, 0) + 1
            constellations[s.constellation_id] = (
                constellations.get(s.constellation_id, 0) + 1
            )
            if s.sov_alliance_id:
                _, n = alliances.get(s.sov_alliance_id, ("", 0))
                alliances[s.sov_alliance_id] = (s.sov_alliance_name, n + 1)
        for rid, n in regions.items():
            consider("r", 0, rid, self.region_names.get(rid, ""), f"{n} systems")
        for aid, (name, n) in alliances.items():
            consider("a", 1, aid, name, f"sov in {n} systems")
        for cid, n in constellations.items():
            consider("c", 2, cid, self.constellation_names.get(cid, ""), f"{n} systems")
        for s in self.systems.values():
            consider(
                "s", 3, s.system_id, s.name, self.region_names.get(s.region_id, "")
            )
        hits.sort(key=lambda h: h[:3])
        return [h[3] for h in hits[:limit]]

    def lowsec_exclusions(self, allowed_ids: set[int]) -> set[int]:
        """System IDs to exclude when routing with avoid_lowsec.

        Low-sec = stored sec >= 0.0 (the systems dict only holds sec < 0.5,
        so everything non-negative here is low-sec). `allowed_ids` carve out
        the route endpoints so low-sec staging systems still route.
        """
        return {
            sid
            for sid, s in self.systems.items()
            if s.security >= 0.0 and sid not in allowed_ids
        }

    def find_alternatives(
        self,
        prev_id: int,
        route_ids: set[int],
        eff_range: float,
        limit: int = 10,
        avoid_lowsec: bool = False,
        avoid: ResolvedAvoid | None = None,
    ) -> list[dict]:
        """Find candidate systems reachable from prev_id by JD at the
        given effective range, excluding any system already on the route.
        Returned sorted by ascending distance, capped at `limit`.
        Consolidates logic that was duplicated across plan_route and
        swap_hop in the legacy controller.
        """
        alts: list[dict] = []
        for neighbor_id, dist_ly in self.graph.get(prev_id, []):
            if dist_ly > eff_range or neighbor_id in route_ids:
                continue
            ns = self.systems.get(neighbor_id)
            if not ns:
                continue
            if avoid_lowsec and ns.security >= 0.0:
                continue
            if avoid and neighbor_id in avoid.excluded:
                continue
            alts.append(
                {
                    "id": neighbor_id,
                    "name": ns.name,
                    "distance_ly": round(dist_ly, 2),
                    "security": round(ns.security, 1),
                    "sov_owner": ns.sov_alliance_name or ns.sov_faction_name,
                    "moon_count": ns.moon_count,
                    "safe_spot_au": ns.safe_spot_au,
                    "avoided": bool(avoid and neighbor_id in avoid.matched),
                }
            )
        alts.sort(key=lambda a: a["distance_ly"])
        return alts[:limit]

    def list_ship_classes_serialized(self) -> list[dict]:
        """Serialize ship classes for /api/ship-classes."""
        return [
            {
                "label": label,
                "base_range_ly": sc.base_range_ly,
                "fatigue_multiplier": sc.fatigue_multiplier,
                "max_range_ly": round(get_effective_range(sc.base_range_ly, 5), 1),
            }
            for label, sc in self.ship_classes.items()
        ]

    def list_cap_ships_serialized(self) -> list[dict]:
        """Per-type list of jump-capable cap ships for the typeahead picker."""
        from src.stores.ship_store import load_cap_ship_types

        return load_cap_ship_types(self.ship_classes)

    @staticmethod
    def compute_risk_score(
        steps: list, avoided_ids: set[int] | None = None
    ) -> tuple[int, dict]:
        """Aggregate per-route risk into a 0–100 score plus a breakdown.

        Formula:
            total_kills     = Σ step.kills_per_hour
            peak_jumps      = Σ max(step.hourly_jumps)   (peak-hour traffic across the route)
            dead_end_count  = Σ 1 where step.gate_count == 1
            hostile_systems = Σ 1 where step.system_id is hit by an avoid entry

            raw = 2.0 * total_kills + 0.05 * peak_jumps
                  + 10 * dead_end_count + 15 * hostile_systems
            risk = min(100, raw / max(1, len(steps)))

        Per-hop normalization keeps long routes from auto-scoring high.
        """
        avoided = avoided_ids or set()
        total_kills = sum(getattr(s, "kills_per_hour", 0) or 0 for s in steps)
        peak_jumps = 0.0
        for s in steps:
            hourly = getattr(s, "hourly_jumps", None) or []
            if hourly:
                peak_jumps += max(hourly)
        dead_end_count = sum(
            1 for s in steps if (getattr(s, "gate_count", 0) or 0) == 1
        )
        hostile_systems = sum(
            1 for s in steps if getattr(s, "system_id", None) in avoided
        )
        raw = (
            2.0 * total_kills
            + 0.05 * peak_jumps
            + 10.0 * dead_end_count
            + 15.0 * hostile_systems
        )
        n_hops = max(1, len(steps))
        risk = min(100, int(round(raw / n_hops)))
        return risk, {
            "kills": int(total_kills),
            "peak_jumps": int(round(peak_jumps)),
            "dead_ends": dead_end_count,
            "hostile_systems": hostile_systems,
        }

    def plan_route(
        self, params: dict, intel_service, danger_data: dict
    ) -> Iterator[tuple[str, dict | str]]:
        """Generator yielding (event_name, payload) tuples for SSE.

        Validates the request, runs the pathfinder, fetches threat intel
        via `intel_service`, computes alternatives, and assembles the
        final result payload. Controllers wrap each tuple in SSE format.
        """
        waypoints: list[int] = params["waypoints"]
        ship_class_label = params["ship_class"]
        jdc_level = params["jdc_level"]
        initial_fatigue = params["initial_fatigue"]
        avoid_lowsec = params["avoid_lowsec"]
        gate_mode = params["gate_mode"]
        gate_equivalent_jumps = params["gate_equivalent_jumps"]

        if len(waypoints) < 2 or not ship_class_label:
            yield (
                "error",
                {"error": "origin_id, destination_id, and ship_class are required"},
            )
            return

        if len(waypoints) > MAX_WAYPOINTS:
            yield ("error", {"error": f"At most {MAX_WAYPOINTS} stops per route"})
            return

        if any(a == b for a, b in pairwise(waypoints)):
            yield ("error", {"error": "Two consecutive stops are the same system"})
            return

        if ship_class_label not in self.ship_classes:
            yield ("error", {"error": f"Unknown ship class: {ship_class_label}"})
            return

        jdc = max(0, min(5, jdc_level))
        sc = self.ship_classes[ship_class_label]

        # Echo the gate config to stdout so we can confirm requests are
        # reaching the latest code at runtime.
        if gate_mode != "off":
            print(
                f"[evecapnav] /api/route gate_mode={gate_mode} "
                f"gate_equiv_jumps={gate_equivalent_jumps} "
                f"gate_graph_edges={sum(len(v) for v in self.gate_graph.values())}",
                flush=True,
            )

        yield ("progress", "Searching for route...")

        stop_ids = set(waypoints)
        avoid = self.resolve_avoid_param(params, stop_ids)
        excluded = set(avoid.excluded)
        if avoid_lowsec:
            excluded |= self.lowsec_exclusions(stop_ids)

        # Each leg is searched on its own; fatigue left at the end of one leg
        # is the starting fatigue of the next.
        steps: list[RouteStep] = []
        n_legs = len(waypoints) - 1
        fatigue = initial_fatigue
        for leg, (leg_origin, leg_dest) in enumerate(pairwise(waypoints), 1):
            if n_legs > 1:
                leg_name = (
                    f"{self._system_name(leg_origin)} → {self._system_name(leg_dest)}"
                )
                yield ("progress", f"Leg {leg}/{n_legs}: {leg_name}")
            progress_messages: list[str] = []
            leg_steps = find_route(
                origin_id=leg_origin,
                dest_id=leg_dest,
                systems=self.systems,
                graph=self.graph,
                base_range_ly=sc.base_range_ly,
                jdc_level=jdc,
                fatigue_multiplier=sc.fatigue_multiplier,
                fuel_per_ly=sc.fuel_per_ly,
                initial_fatigue_min=fatigue,
                jfc_level=params["jfc_level"],
                danger_data=danger_data,
                on_progress=progress_messages.append,
                mode=params["mode"],
                system_penalty=avoid.penalty,
                exclude_systems=excluded,
                base_system_cost=params["base_system_cost"],
                distance_exponent=params["distance_exponent"],
                danger_weight=params["danger_weight"],
                jumps_weight=params["jumps_weight"],
                activity_weight=params["activity_weight"],
                dead_end_penalty=params["dead_end_penalty"],
                pos_moon_bonus=params["pos_moon_bonus"],
                gate_graph=self.gate_graph if self.gate_graph else None,
                gate_mode=gate_mode,
                gate_equivalent_jumps=gate_equivalent_jumps,
                wait_weight=params["wait_weight"],
            )
            for msg in progress_messages:
                yield ("progress", msg)

            if not leg_steps:
                error = "No route found"
                if n_legs > 1:
                    error += (
                        f" from {self._system_name(leg_origin)} to "
                        f"{self._system_name(leg_dest)}"
                    )
                yield ("result", {"error": error, "steps": []})
                return

            if steps:
                # The search may wait at a leg's start to shed fatigue; that
                # wait happens at the stop, so fold it into the stop's row.
                stop, start = steps[-1], leg_steps[0]
                stop.wait_minutes = round(stop.wait_minutes + start.wait_minutes, 1)
                stop.wait_cooldown_minutes = round(
                    stop.wait_cooldown_minutes + start.wait_cooldown_minutes, 1
                )
                stop.wait_decay_minutes = round(
                    stop.wait_decay_minutes + start.wait_decay_minutes, 1
                )
                stop.fatigue_after_minutes = start.fatigue_after_minutes
                leg_steps = leg_steps[1:]
            else:
                leg_steps[0].is_waypoint = True
            leg_steps[-1].is_waypoint = True
            steps.extend(leg_steps)
            fatigue = steps[-1].fatigue_after_minutes

        total_fuel = sum(s.fuel_cost for s in steps)
        total_wait = sum(s.wait_minutes for s in steps)

        # `find_optimal_wait` is now a no-op shim (the multi-label search
        # picks waits implicitly), so just return zero-extra-wait results
        # to keep the wire shape compatible with the existing FE.
        optimized_steps = None
        optimal_extra_wait = 0.0
        optimized_fuel = 0
        optimized_wait = 0.0

        yield ("progress", "Fetching threat intel...")
        step_ids = [s.system_id for s in steps]
        zkill_data, aggregate_hourly = intel_service.fetch_route_zkill(step_ids)
        quiet_start, quiet_end = intel_service.compute_quiet_hours(aggregate_hourly)
        (jump_quiet_start, jump_quiet_end), jump_hourly = (
            intel_service.compute_route_quiet_jumps(step_ids)
        )

        eff_range = get_effective_range(sc.base_range_ly, jdc)
        route_ids = {s.system_id for s in steps}
        alternatives: dict[str, list[dict]] = {}
        # Keyed by row index: a system can appear in more than one leg.
        for idx in range(1, len(steps)):
            if steps[idx].is_waypoint:
                continue
            prev_id = steps[idx - 1].system_id
            alternatives[str(idx)] = self.find_alternatives(
                prev_id, route_ids, eff_range, avoid_lowsec=avoid_lowsec, avoid=avoid
            )

        jump_hops = sum(1 for s in steps if s.edge_type == "jump")
        gate_hops = sum(1 for s in steps if s.edge_type == "gate")
        risk_score, risk_breakdown = self.compute_risk_score(steps, avoid.matched)

        # Convert fuel units → ISK using cached prices. Helium is the proxy
        # isotope until per-race fuel accounting lands (B3 scope note).
        from src.clients.esi_client import FUEL_TYPE_IDS  # noqa: F401 (id docs)
        from src.stores.intel_cache_store import load_fuel_prices

        prices = load_fuel_prices(self.instance_path)
        HELIUM = 16274
        unit_price = prices.get(HELIUM, 0.0)
        total_fuel_isk = int(round(total_fuel * unit_price)) if unit_price > 0 else 0

        result_data: dict = {
            "steps": [s.to_dict() for s in steps],
            "total_jumps": jump_hops,
            "total_gate_hops": gate_hops,
            "total_fuel": total_fuel,
            "total_wait_minutes": round(total_wait, 1),
            "alternatives": alternatives,
            "zkill": {
                sid: zkill_data.get(sid, {}) for sid in [s.system_id for s in steps]
            },
            "quiet_hours": {
                "start": quiet_start,
                "end": quiet_end,
            },
            "quiet_jumps": {
                "start": jump_quiet_start,
                "end": jump_quiet_end,
                "hourly": [round(v, 1) for v in jump_hourly],
            },
            "risk_score": risk_score,
            "risk_breakdown": risk_breakdown,
            "total_fuel_isk": total_fuel_isk,
        }
        if optimized_steps:
            result_data["optimized"] = {
                "steps": [s.to_dict() for s in optimized_steps],
                "extra_wait_minutes": optimal_extra_wait,
                "total_fuel": optimized_fuel,
                "total_wait_minutes": round(optimized_wait, 1),
            }
        yield ("result", result_data)

    def swap_hop(self, params: dict, danger_data: dict) -> dict | tuple[dict, int]:
        """Swap a system at a given hop with an alternative, re-route the rest.

        Returns either a JSON-ready dict, or `(dict, http_status)` for
        error responses.
        """
        path_str = params["path"]
        hop_index = params["hop"]
        alt_system_id = params["alt_id"]
        ship_class_label = params["ship_class"]
        jdc_level = params["jdc_level"]
        jfc_level = params["jfc_level"]
        initial_fatigue = params["initial_fatigue"]
        mode = params["mode"]
        avoid_lowsec = params["avoid_lowsec"]
        base_system_cost = params["base_system_cost"]
        distance_exponent = params["distance_exponent"]
        danger_weight = params["danger_weight"]
        jumps_weight = params["jumps_weight"]
        activity_weight = params["activity_weight"]
        dead_end_penalty = params["dead_end_penalty"]
        pos_moon_bonus = params["pos_moon_bonus"]
        wait_weight = params["wait_weight"]

        if (
            not path_str
            or hop_index is None
            or not alt_system_id
            or not ship_class_label
        ):
            return ({"error": "path, hop, alt_id, and ship_class required"}, 400)

        if ship_class_label not in self.ship_classes:
            return ({"error": f"Unknown ship class: {ship_class_label}"}, 400)

        current_path = [int(x) for x in path_str.split(",") if x.strip()]
        if hop_index < 1 or hop_index >= len(current_path):
            return ({"error": "Invalid hop index"}, 400)

        # Optional per-row edge types ("g" = gate) and stop row indices; a
        # caller that sends neither gets a plain origin-to-destination JD path.
        edge_codes = params.get("edges", "").split(",")
        edges = [
            "gate" if i < len(edge_codes) and edge_codes[i] == "g" else "jump"
            for i in range(len(current_path))
        ]
        last = len(current_path) - 1
        stops = sorted(
            {0, last}
            | {
                int(x)
                for x in params.get("stops", "").split(",")
                if x.strip().isdigit() and int(x) <= last
            }
        )
        if hop_index in stops:
            return ({"error": "A stop cannot be swapped out"}, 400)

        sc = self.ship_classes[ship_class_label]
        jdc = max(0, min(5, jdc_level))

        replaced_id = current_path[hop_index]
        leg_end = next(i for i in stops if i > hop_index)
        dest_id = current_path[leg_end]

        allowed = {alt_system_id} | {current_path[i] for i in stops}
        avoid = self.resolve_avoid_param(params, allowed)
        excluded = {replaced_id} | avoid.excluded
        if avoid_lowsec:
            excluded |= self.lowsec_exclusions(allowed)

        suffix_steps = find_route(
            origin_id=alt_system_id,
            dest_id=dest_id,
            systems=self.systems,
            graph=self.graph,
            base_range_ly=sc.base_range_ly,
            jdc_level=jdc,
            fatigue_multiplier=sc.fatigue_multiplier,
            fuel_per_ly=sc.fuel_per_ly,
            danger_data=danger_data,
            mode=mode,
            system_penalty=avoid.penalty,
            exclude_systems=excluded,
            base_system_cost=base_system_cost,
            distance_exponent=distance_exponent,
            danger_weight=danger_weight,
            jumps_weight=jumps_weight,
            activity_weight=activity_weight,
            dead_end_penalty=dead_end_penalty,
            pos_moon_bonus=pos_moon_bonus,
            wait_weight=wait_weight,
        )

        if not suffix_steps:
            error = "No route from alternative to "
            error += "destination" if leg_end == last else "the next stop"
            return ({"error": error}, 200)

        # Only the rest of this leg is re-routed; later legs are kept as they were.
        full_path = (
            list(zip(current_path[:hop_index], edges[:hop_index]))
            + [(s.system_id, s.edge_type or "jump") for s in suffix_steps]
            + list(zip(current_path[leg_end + 1 :], edges[leg_end + 1 :]))
        )
        shift = hop_index + len(suffix_steps) - 1 - leg_end
        new_stops = {i if i < hop_index else i + shift for i in stops}

        steps = _simulate_route(
            full_path,
            self.systems,
            sc.fatigue_multiplier,
            sc.fuel_per_ly,
            initial_fatigue,
            danger_data,
            jfc_level=jfc_level,
        )
        for i in new_stops:
            steps[i].is_waypoint = True

        total_fuel = sum(s.fuel_cost for s in steps)
        total_wait = sum(s.wait_minutes for s in steps)

        eff_range = get_effective_range(sc.base_range_ly, jdc)
        route_ids = {s.system_id for s in steps}
        alternatives: dict[str, list[dict]] = {}
        # Keyed by row index: a system can appear in more than one leg.
        for idx in range(1, len(steps)):
            if steps[idx].is_waypoint:
                continue
            prev_id = steps[idx - 1].system_id
            alternatives[str(idx)] = self.find_alternatives(
                prev_id, route_ids, eff_range, avoid_lowsec=avoid_lowsec, avoid=avoid
            )

        return {
            "steps": [s.to_dict() for s in steps],
            "total_jumps": sum(1 for s in steps if s.edge_type == "jump"),
            "total_gate_hops": sum(1 for s in steps if s.edge_type == "gate"),
            "total_fuel": total_fuel,
            "total_wait_minutes": round(total_wait, 1),
            "alternatives": alternatives,
        }
