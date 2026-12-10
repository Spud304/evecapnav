"""Multi-stop routes: leg chaining, stop flags, and leg-aware hop swaps."""

import pytest

from src.schemas.ship import ShipClass
from src.services.route_service import MAX_WAYPOINTS, RouteService
from tests.unit.test_avoid import DEST, LONG_MID, ORIGIN, SHORT_MID, _fixture, _sys

FAR = 5
SHIP = "Carrier"


class _NoIntel:
    def fetch_route_zkill(self, ids):
        return {}, [0.0] * 24

    def compute_quiet_hours(self, hourly):
        return 0, 4

    def compute_route_quiet_jumps(self, ids):
        return (0, 4), [0.0] * 24


@pytest.fixture
def svc(tmp_path):
    systems, graph = _fixture()
    systems[FAR] = _sys(FAR, "Far", 60.0)
    graph[FAR] = []
    s = RouteService()
    s.systems.update(systems)
    s.graph.update(graph)
    s.ship_classes[SHIP] = ShipClass(SHIP, [547], 3.5, 1000.0, 1.0)
    s.instance_path = str(tmp_path)
    return s


def _params(**over):
    return {
        "ship_class": SHIP,
        "jdc_level": 5,
        "jfc_level": 0,
        "initial_fatigue": 0.0,
        "mode": "direct",
        "avoid": "",
        "avoid_lowsec": False,
        "base_system_cost": 200,
        "distance_exponent": 1.5,
        "danger_weight": 600,
        "jumps_weight": 60,
        "activity_weight": 30,
        "dead_end_penalty": 100,
        "pos_moon_bonus": 5,
        "gate_mode": "off",
        "gate_equivalent_jumps": 5.0,
        "wait_weight": 0.2,
        **over,
    }


def _plan(svc, waypoints, **over):
    events = list(svc.plan_route(_params(waypoints=waypoints, **over), _NoIntel(), {}))
    return events, events[-1][1]


def _ids(result):
    return [s["system_id"] for s in result["steps"]]


def _stop_rows(result):
    return [i for i, s in enumerate(result["steps"]) if s["is_waypoint"]]


class TestPlan:
    def test_visits_stops_in_order_and_flags_them(self, svc):
        _, result = _plan(svc, [ORIGIN, DEST, ORIGIN])
        assert _ids(result) == [ORIGIN, SHORT_MID, DEST, SHORT_MID, ORIGIN]
        assert _stop_rows(result) == [0, 2, 4]
        assert result["total_jumps"] == 4

    def test_alternatives_keyed_by_row_and_skip_stops(self, svc):
        _, result = _plan(svc, [ORIGIN, DEST, ORIGIN])
        alts = result["alternatives"]
        assert set(alts) == {"1", "3"}
        assert [a["id"] for a in alts["1"]] == [LONG_MID]

    def test_stop_on_the_natural_path_changes_no_timers(self, svc):
        """Fatigue from leg 1 carries into leg 2, so a stop the route would
        pass through anyway gives the same waits and fatigue as no stop."""
        _, chained = _plan(svc, [ORIGIN, SHORT_MID, DEST])
        _, unbroken = _plan(svc, [ORIGIN, DEST])
        _, fresh = _plan(svc, [SHORT_MID, DEST])
        assert _ids(chained) == _ids(unbroken) == [ORIGIN, SHORT_MID, DEST]
        for key in ("wait_minutes", "fatigue_after_minutes", "fuel_cost"):
            assert [s[key] for s in chained["steps"]] == [
                s[key] for s in unbroken["steps"]
            ]
        assert chained["total_wait_minutes"] > (
            chained["steps"][1]["wait_cooldown_minutes"] + fresh["total_wait_minutes"]
        )

    def test_stop_is_exempt_from_hard_avoid(self, svc):
        _, blocked = _plan(svc, [ORIGIN, DEST], avoid=f"s:{SHORT_MID}:hard")
        assert SHORT_MID not in _ids(blocked)
        _, result = _plan(svc, [ORIGIN, SHORT_MID, DEST], avoid=f"s:{SHORT_MID}:hard")
        assert _ids(result) == [ORIGIN, SHORT_MID, DEST]

    def test_unreachable_leg_is_named(self, svc):
        events, result = _plan(svc, [ORIGIN, DEST, FAR])
        assert result == {"error": "No route found from Dest to Far", "steps": []}
        assert ("progress", "Leg 2/2: Dest → Far") in events

    def test_two_stop_no_route_keeps_plain_message(self, svc):
        _, result = _plan(svc, [ORIGIN, FAR])
        assert result["error"] == "No route found"

    def test_rejects_consecutive_duplicates_and_too_many_stops(self, svc):
        events, _ = _plan(svc, [ORIGIN, DEST, DEST])
        assert events[-1][0] == "error"
        events, _ = _plan(svc, [ORIGIN, DEST] * MAX_WAYPOINTS)
        assert events[-1][0] == "error"


class TestSwap:
    PATH = [ORIGIN, SHORT_MID, DEST, SHORT_MID, ORIGIN]

    def _swap(self, svc, hop, alt, **over):
        params = _params(
            path=",".join(map(str, self.PATH)),
            hop=hop,
            alt_id=alt,
            **{"stops": "0,2,4", "edges": "", **over},
        )
        return svc.swap_hop(params, {})

    def test_swap_in_first_leg_keeps_later_legs(self, svc):
        result = self._swap(svc, 1, LONG_MID)
        assert _ids(result) == [ORIGIN, LONG_MID, DEST, SHORT_MID, ORIGIN]
        assert _stop_rows(result) == [0, 2, 4]
        assert set(result["alternatives"]) == {"1", "3"}

    def test_swap_in_last_leg_keeps_earlier_legs(self, svc):
        result = self._swap(svc, 3, LONG_MID)
        assert _ids(result) == [ORIGIN, SHORT_MID, DEST, LONG_MID, ORIGIN]
        assert _stop_rows(result) == [0, 2, 4]

    def test_stop_cannot_be_swapped(self, svc):
        body, status = self._swap(svc, 2, LONG_MID)
        assert status == 400 and "stop" in body["error"]

    def test_gate_edges_outside_the_swapped_leg_survive(self, svc):
        result = self._swap(svc, 1, LONG_MID, edges=",j,j,g,j")
        assert [s["edge_type"] for s in result["steps"]] == [
            "",
            "jump",
            "jump",
            "gate",
            "jump",
        ]
        assert result["total_jumps"] == 3 and result["total_gate_hops"] == 1

    def test_without_stops_param_reroutes_to_the_end(self, svc):
        params = _params(path=f"{ORIGIN},{SHORT_MID},{DEST}", hop=1, alt_id=LONG_MID)
        assert _ids(svc.swap_hop(params, {})) == [ORIGIN, LONG_MID, DEST]
