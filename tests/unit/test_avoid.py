"""Avoid list: parsing, resolution to per-system effects, and routing."""

import math

from src.constants import METERS_PER_LY
from src.pathfinder import find_route
from src.schemas.system import SystemInfo
from src.services.avoid import AvoidEntry, hop_cost, parse_avoid, resolve_avoid
from src.services.route_service import RouteService

ORIGIN, SHORT_MID, LONG_MID, DEST = 1, 2, 3, 4
DIAG_LY = math.sqrt(5.0**2 + 3.0**2)

REGION_A, REGION_B = 10000001, 10000002
CONST_A, CONST_B = 20000001, 20000002
ALLIANCE = 99000001


def _sys(sid, name, x_ly, y_ly=0.0, region=REGION_A, const=CONST_A, alliance=0):
    return SystemInfo(
        system_id=sid,
        name=name,
        security=-0.5,
        x=x_ly * METERS_PER_LY,
        y=y_ly * METERS_PER_LY,
        z=0.0,
        region_id=region,
        constellation_id=const,
        sov_alliance_id=alliance,
        sov_alliance_name="Hostiles" if alliance else "",
    )


def _fixture():
    """Diamond, all null-sec: the short midpoint (5 LY per hop) sits in
    region B / constellation B under ALLIANCE sov; the detour midpoint
    (5.83 LY per hop) is neutral."""
    systems = {
        ORIGIN: _sys(ORIGIN, "Origin", 0.0),
        SHORT_MID: _sys(
            SHORT_MID,
            "ShortMid",
            5.0,
            region=REGION_B,
            const=CONST_B,
            alliance=ALLIANCE,
        ),
        LONG_MID: _sys(LONG_MID, "LongMid", 5.0, 3.0),
        DEST: _sys(DEST, "Dest", 10.0),
    }
    graph = {
        ORIGIN: [(SHORT_MID, 5.0), (LONG_MID, DIAG_LY), (DEST, 10.0)],
        SHORT_MID: [(ORIGIN, 5.0), (DEST, 5.0), (LONG_MID, 3.0)],
        LONG_MID: [(ORIGIN, DIAG_LY), (DEST, DIAG_LY), (SHORT_MID, 3.0)],
        DEST: [(SHORT_MID, 5.0), (LONG_MID, DIAG_LY), (ORIGIN, 10.0)],
    }
    return systems, graph


def _route_ids(systems, graph, penalty=None, exclude=None):
    steps = find_route(
        origin_id=ORIGIN,
        dest_id=DEST,
        systems=systems,
        graph=graph,
        base_range_ly=7.0,
        jdc_level=0,
        fatigue_multiplier=1.0,
        fuel_per_ly=1000,
        system_penalty=penalty,
        exclude_systems=exclude,
    )
    return [s.system_id for s in steps]


class TestParse:
    def test_parses_all_kinds_and_hard(self):
        assert parse_avoid("s:1:2,c:20000001:5,r:10000001:0.5,a:99000001:hard") == [
            AvoidEntry("s", 1, 2.0),
            AvoidEntry("c", 20000001, 5.0),
            AvoidEntry("r", 10000001, 0.5),
            AvoidEntry("a", 99000001, None),
        ]

    def test_drops_malformed_tokens(self):
        raw = "x:1:2,s:abc:2,s:1,s:1:-3,s:1:0,s:1:nan,s:1:inf,,r:5:1"
        assert parse_avoid(raw) == [AvoidEntry("r", 5, 1.0)]

    def test_empty(self):
        assert parse_avoid("") == []


class TestResolve:
    def test_each_kind_matches_its_systems(self):
        systems, _ = _fixture()
        for entry in (
            AvoidEntry("s", SHORT_MID, 3.0),
            AvoidEntry("c", CONST_B, 3.0),
            AvoidEntry("r", REGION_B, 3.0),
            AvoidEntry("a", ALLIANCE, 3.0),
        ):
            out = resolve_avoid([entry], systems, set(), unit_cost=10.0)
            assert out.penalty == {SHORT_MID: 30.0}, entry
            assert out.excluded == set()
            assert out.matched == {SHORT_MID}

    def test_hard_entry_excludes(self):
        systems, _ = _fixture()
        out = resolve_avoid([AvoidEntry("r", REGION_B, None)], systems, set(), 10.0)
        assert out.excluded == {SHORT_MID}
        assert out.penalty == {}

    def test_overlap_takes_max_not_sum(self):
        systems, _ = _fixture()
        entries = [AvoidEntry("r", REGION_B, 2.0), AvoidEntry("a", ALLIANCE, 5.0)]
        out = resolve_avoid(entries, systems, set(), 10.0)
        assert out.penalty == {SHORT_MID: 50.0}

    def test_hard_wins_over_weighted(self):
        systems, _ = _fixture()
        entries = [AvoidEntry("r", REGION_B, 2.0), AvoidEntry("s", SHORT_MID, None)]
        out = resolve_avoid(entries, systems, set(), 10.0)
        assert out.excluded == {SHORT_MID}
        assert SHORT_MID not in out.penalty

    def test_endpoints_are_carved_out_but_still_matched(self):
        systems, _ = _fixture()
        out = resolve_avoid(
            [AvoidEntry("r", REGION_A, None)], systems, {ORIGIN, DEST}, 1.0
        )
        assert out.excluded == {LONG_MID}
        assert out.matched == {ORIGIN, LONG_MID, DEST}

    def test_alliance_zero_never_matches_unclaimed_space(self):
        systems, _ = _fixture()
        out = resolve_avoid([AvoidEntry("a", 0, None)], systems, set(), 1.0)
        assert out.matched == set()


class TestHopCost:
    def test_direct_mode_omits_base_system_cost(self):
        safe = hop_cost("safe", 200, 1.5, 0.2)
        direct = hop_cost("direct", 200, 1.5, 0.2)
        assert safe - direct == 200
        assert direct > 0


class TestRouting:
    def test_default_route_takes_short_midpoint(self):
        systems, graph = _fixture()
        assert _route_ids(systems, graph) == [ORIGIN, SHORT_MID, DEST]

    def test_weighted_region_gets_detoured(self):
        systems, graph = _fixture()
        unit = hop_cost("safe", 200, 1.5, 0.2)
        out = resolve_avoid(
            [AvoidEntry("r", REGION_B, 1.0)], systems, {ORIGIN, DEST}, unit
        )
        assert _route_ids(systems, graph, penalty=out.penalty) == [
            ORIGIN,
            LONG_MID,
            DEST,
        ]

    def test_tiny_weight_does_not_force_a_detour(self):
        systems, graph = _fixture()
        assert _route_ids(systems, graph, penalty={SHORT_MID: 0.01}) == [
            ORIGIN,
            SHORT_MID,
            DEST,
        ]

    def test_weighted_avoid_still_routes_when_no_alternative(self):
        systems, graph = _fixture()
        del systems[LONG_MID]
        assert _route_ids(systems, graph, penalty={SHORT_MID: 1e6}) == [
            ORIGIN,
            SHORT_MID,
            DEST,
        ]

    def test_hard_alliance_gets_detoured(self):
        systems, graph = _fixture()
        out = resolve_avoid(
            [AvoidEntry("a", ALLIANCE, None)], systems, {ORIGIN, DEST}, 1.0
        )
        assert _route_ids(systems, graph, exclude=out.excluded) == [
            ORIGIN,
            LONG_MID,
            DEST,
        ]


class TestService:
    def _svc(self):
        systems, graph = _fixture()
        svc = RouteService()
        svc.systems.update(systems)
        svc.graph.update(graph)
        svc.region_names.update({REGION_A: "Alpha Reach", REGION_B: "Beta Expanse"})
        svc.constellation_names.update({CONST_A: "A-Const", CONST_B: "B-Const"})
        return svc

    def test_alternatives_drop_hard_and_flag_weighted(self):
        svc = self._svc()
        hard = resolve_avoid(
            [AvoidEntry("s", SHORT_MID, None)], svc.systems, set(), 1.0
        )
        assert SHORT_MID not in {
            a["id"] for a in svc.find_alternatives(ORIGIN, set(), 7.0, avoid=hard)
        }
        soft = resolve_avoid([AvoidEntry("s", SHORT_MID, 2.0)], svc.systems, set(), 1.0)
        flags = {
            a["id"]: a["avoided"]
            for a in svc.find_alternatives(ORIGIN, set(), 7.0, avoid=soft)
        }
        assert flags == {SHORT_MID: True, LONG_MID: False}

    def test_search_covers_every_kind(self):
        svc = self._svc()
        assert [(r["type"], r["id"]) for r in svc.search_avoid("beta")] == [
            ("r", REGION_B)
        ]
        assert [(r["type"], r["id"]) for r in svc.search_avoid("hostil")] == [
            ("a", ALLIANCE)
        ]
        assert [(r["type"], r["id"]) for r in svc.search_avoid("b-con")] == [
            ("c", CONST_B)
        ]
        assert [(r["type"], r["id"]) for r in svc.search_avoid("shortm")] == [
            ("s", SHORT_MID)
        ]

    def test_search_needs_two_chars(self):
        assert self._svc().search_avoid("b") == []
