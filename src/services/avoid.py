"""Avoid list: parse the wire format and resolve entries to per-system effects.

Wire format (one query param, comma-separated): `<kind>:<id>:<weight>`
  kind   s=system, c=constellation, r=region, a=sov-holding alliance
  weight a number of "jumps of detour", or `hard` for a hard exclusion
e.g. `r:10000060:5,a:99003581:hard`
"""

from dataclasses import dataclass, field

from src.constants import GATE_JUMP_REFERENCE_LY, HOP_OVERHEAD_FACTOR
from src.schemas.system import SystemInfo

KINDS = ("s", "c", "r", "a")
MAX_ENTRIES = 100


@dataclass(frozen=True)
class AvoidEntry:
    kind: str
    id: int
    weight: float | None  # None = hard exclusion


@dataclass
class ResolvedAvoid:
    """`matched` is every system an entry hits; `penalty` and `excluded`
    leave out the carved-out endpoints."""

    penalty: dict[int, float] = field(default_factory=dict)
    excluded: set[int] = field(default_factory=set)
    matched: set[int] = field(default_factory=set)


def parse_avoid(raw: str) -> list[AvoidEntry]:
    """Malformed tokens are dropped rather than failing the request."""
    entries: list[AvoidEntry] = []
    for token in (raw or "").split(","):
        parts = token.strip().split(":")
        if len(parts) != 3 or parts[0] not in KINDS:
            continue
        try:
            entry_id = int(parts[1])
            weight = None if parts[2] == "hard" else float(parts[2])
        except ValueError:
            continue
        if weight is not None and not (0 < weight < float("inf")):
            continue
        entries.append(AvoidEntry(parts[0], entry_id, weight))
        if len(entries) >= MAX_ENTRIES:
            break
    return entries


def hop_cost(
    mode: str, base_system_cost: float, distance_exponent: float, wait_weight: float
) -> float:
    """Search cost of one typical extra hop, so a weight of N reads as
    "worth N extra jumps" in every routing mode."""
    cost = GATE_JUMP_REFERENCE_LY**distance_exponent
    cost += wait_weight * HOP_OVERHEAD_FACTOR
    if mode != "direct":
        cost += base_system_cost
    return cost


def _matches(entry: AvoidEntry, s: SystemInfo) -> bool:
    if entry.kind == "s":
        return s.system_id == entry.id
    if entry.kind == "c":
        return s.constellation_id == entry.id
    if entry.kind == "r":
        return s.region_id == entry.id
    return entry.id != 0 and s.sov_alliance_id == entry.id


def resolve_avoid(
    entries: list[AvoidEntry],
    systems: dict[int, SystemInfo],
    allowed_ids: set[int],
    unit_cost: float,
) -> ResolvedAvoid:
    """Overlapping entries don't stack: hard wins, otherwise the largest
    weight. `allowed_ids` (route endpoints) are never penalised or excluded."""
    out = ResolvedAvoid()
    if not entries:
        return out
    for sid, s in systems.items():
        hard = False
        weight = 0.0
        hit = False
        for e in entries:
            if not _matches(e, s):
                continue
            hit = True
            if e.weight is None:
                hard = True
            else:
                weight = max(weight, e.weight)
        if not hit:
            continue
        out.matched.add(sid)
        if sid in allowed_ids:
            continue
        if hard:
            out.excluded.add(sid)
        else:
            out.penalty[sid] = weight * unit_cost
    return out
