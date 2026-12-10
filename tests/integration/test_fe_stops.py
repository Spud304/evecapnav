"""Stop list: add / reorder / remove stops, multi-stop planning and swaps."""

from __future__ import annotations

import json

from playwright.sync_api import Page, expect

from tests.integration.helpers import (
    expand_alternatives,
    plan_route,
    route_data_rows,
    route_system_names,
    select_system,
)
from tests.seeds.topology import DEST_ID, ORIGIN_ID


def _stop_values(page: Page) -> list[str]:
    inputs = page.get_by_test_id("route.stops").locator("input")
    return [inputs.nth(i).input_value() for i in range(inputs.count())]


def _out_and_back(page: Page, base_url: str) -> None:
    page.goto(base_url)
    select_system(page, "Origin", "ItgOrigin")
    select_system(page, "Destination", "ItgDest")
    page.get_by_test_id("route.add-stop").click()
    # The old destination is now "Stop 1"; the new last row is the destination.
    expect(page.get_by_text("Stop 1", exact=True)).to_be_visible()
    select_system(page, "Destination", "ItgOrigin")


def test_two_stops_show_no_reorder_controls(page: Page, base_url: str) -> None:
    page.goto(base_url)
    expect(page.get_by_test_id("route.stops").locator("input")).to_have_count(2)
    expect(page.get_by_test_id("route.stop-remove.0")).to_have_count(0)


def test_plans_through_every_stop_in_order(page: Page, base_url: str, reseed) -> None:
    reseed("empty")
    _out_and_back(page, base_url)
    with page.expect_request("**/api/route?**") as info:
        plan_route(page)
    assert f"waypoints={ORIGIN_ID}%2C{DEST_ID}%2C{ORIGIN_ID}" in info.value.url
    assert route_system_names(page) == [
        "ItgOrigin",
        "ItgDanger",
        "ItgDest",
        "ItgDanger",
        "ItgOrigin",
    ]
    # Only the middle stop is badged; origin and destination are not.
    expect(page.get_by_test_id("route.stop-badge")).to_have_count(1)
    expect(
        route_data_rows(page).nth(2).get_by_test_id("route.stop-badge")
    ).to_be_visible()
    # A stop cannot be swapped out, so it gets no alternatives toggle.
    expect(page.get_by_test_id("route.alts-toggle.2")).to_have_count(0)
    expect(page.get_by_test_id("page.count")).to_have_text("4 jumps")


def test_swap_only_reroutes_its_own_leg(page: Page, base_url: str, reseed) -> None:
    reseed("empty")
    _out_and_back(page, base_url)
    plan_route(page)
    expand_alternatives(page, 1)
    page.get_by_test_id("route.alt").filter(has_text="ItgSafeA").click()
    expect(route_data_rows(page)).to_have_count(6)
    assert route_system_names(page) == [
        "ItgOrigin",
        "ItgSafeA",
        "ItgSafeB",
        "ItgDest",
        "ItgDanger",
        "ItgOrigin",
    ]
    expect(
        route_data_rows(page).nth(3).get_by_test_id("route.stop-badge")
    ).to_be_visible()


def test_reorder_remove_and_persist(page: Page, base_url: str) -> None:
    page.goto(base_url)
    select_system(page, "Origin", "ItgOrigin")
    select_system(page, "Destination", "ItgDest")
    page.get_by_test_id("route.add-stop").click()
    select_system(page, "Destination", "ItgSafeA")
    assert _stop_values(page) == ["ItgOrigin", "ItgDest", "ItgSafeA"]

    page.get_by_test_id("route.stop-up.2").click()
    assert _stop_values(page) == ["ItgOrigin", "ItgSafeA", "ItgDest"]
    expect(page.get_by_test_id("route.stop-up.0")).to_be_disabled()
    expect(page.get_by_test_id("route.stop-down.2")).to_be_disabled()

    page.wait_for_timeout(800)  # debounced prefs save is 500 ms
    page.reload()
    assert _stop_values(page) == ["ItgOrigin", "ItgSafeA", "ItgDest"]

    page.get_by_test_id("route.stop-remove.1").click()
    assert _stop_values(page) == ["ItgOrigin", "ItgDest"]


def test_empty_stop_blocks_planning(page: Page, base_url: str) -> None:
    page.goto(base_url)
    select_system(page, "Origin", "ItgOrigin")
    select_system(page, "Destination", "ItgDest")
    page.get_by_test_id("route.add-stop").click()
    page.get_by_test_id("route.stop-up.2").click()  # blank row is now Stop 1
    page.get_by_role("button", name="Plan Route").click()
    expect(page.get_by_test_id("route.error")).to_contain_text(
        "Stop 1 has no system selected"
    )


def test_prefs_saved_before_the_stop_list_still_load(page: Page, base_url: str) -> None:
    old = {
        "originId": ORIGIN_ID,
        "originName": "ItgOrigin",
        "destId": DEST_ID,
        "destName": "ItgDest",
    }
    page.goto(base_url)
    page.evaluate(
        f"localStorage.setItem('evecapnav.prefs', {json.dumps(json.dumps(old))})"
    )
    page.reload()
    assert _stop_values(page) == ["ItgOrigin", "ItgDest"]
