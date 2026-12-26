"""Selection, request lifetime and export regressions."""

import json
from urllib.parse import parse_qs, urlsplit

import pytest
from playwright.sync_api import expect

from tests.integration.helpers import (
    add_avoid,
    expand_alternatives,
    mock_no_route_result,
    mock_route_response,
    plan_origin_to_dest,
    plan_route,
    read_clipboard,
    route_system_names,
    select_system,
    step_dict,
    two_hop_result,
)


@pytest.mark.parametrize("endpoint", ["origin", "destination"])
def test_edit_forgets_selection_immediately(page, base_url, endpoint):
    plan_origin_to_dest(page, base_url)
    field = page.get_by_test_id("search." + endpoint)
    field.fill("unselected")
    expect(page.get_by_test_id("route.summary")).to_have_count(0)
    page.get_by_test_id("route.plan").click()
    expect(page.get_by_test_id("route.error")).to_contain_text("select both")
    page.reload()
    expect(field).to_have_value("")
    prefs = page.evaluate("JSON.parse(localStorage.getItem('evecapnav.prefs'))")
    assert prefs["stops"][int(endpoint == "destination")] == {"id": None, "name": ""}


def test_keyboard_and_out_of_order_search(page, base_url):
    page.goto(base_url)
    page.get_by_test_id("ship-range-badge").wait_for()
    page.keyboard.press("/")
    expect(page.get_by_test_id("search.origin")).to_be_focused()
    for field, name in [("origin", "ItgOrigin"), ("destination", "ItgDest")]:
        box = page.get_by_test_id("search." + field)
        held = []
        page.route("**/systems/search?q=slow", lambda r: held.append(r), times=1)
        with page.expect_request("**/systems/search?q=slow"):
            box.fill("slow")
        box.fill(name)
        expect(page.get_by_role("option", name=name)).to_be_visible()
        held[0].fulfill(json=[dict(id=42, name="Late", security=0)])
        box.press("ArrowDown")
        expect(page.get_by_role("option", selected=True, name=name)).to_be_visible()
        box.press("Enter")
        expect(box).to_have_value(name)
    with page.expect_request("**/api/route?**") as req:
        plan_route(page)
    assert parse_qs(urlsplit(req.value.url).query)["waypoints"] == ["90000001,90000004"]
    names = route_system_names(page)
    assert (names[0], names[-1]) == ("ItgOrigin", "ItgDest")


def test_search_failure_empty_and_escape(page, base_url):
    page.goto(base_url)
    box = page.get_by_test_id("search.origin")
    page.route("**/systems/search?q=fail", lambda r: r.fulfill(status=503))
    box.fill("fail")
    expect(page.get_by_role("status")).to_contain_text("Search failed")
    box.fill("none")
    expect(page.get_by_role("status")).to_contain_text("No matching")
    held = []
    page.route("**/systems/search?q=slow", lambda r: held.append(r))
    with page.expect_request("**/systems/search?q=slow"):
        box.fill("slow")
    box.press("Escape")
    held[0].fulfill(json=[dict(id=42, name="Late", security=0)])
    expect(box).to_have_attribute("aria-expanded", "false")


def test_stale_plan_and_swap_cannot_replace_new_result(page, base_url, reseed):
    reseed("empty")
    plan_origin_to_dest(page, base_url, mode="safe")
    t = page.get_by_test_id
    t("route.advanced-toggle").click()
    expect(t("route.summary")).to_be_visible()
    held = []
    page.route("**/api/route?**", lambda r: held.append(r), times=1)
    with page.expect_request("**/api/route?**"):
        t("route.plan").click()
    expect(t("route.copy")).to_have_count(0)
    t("route.jfc").select_option("5")
    expect(t("route.plan")).to_be_enabled()
    held[0].fulfill(
        content_type="text/event-stream",
        body=f"event: result\ndata: {json.dumps(two_hop_result())}\n\n",
    )
    expect(t("route.summary")).to_have_count(0)
    plan_route(page)
    expand_alternatives(page, 1)
    page.route("**/api/route/swap?**", lambda r: held.append(r), times=1)
    with page.expect_request("**/api/route/swap?**"):
        t("route.alt").first.click()
    for key in ("route.copy", "route.dotlan", "route.alt", "route.table"):
        expect(t(key)).to_have_count(0)
    t("avoid-lowsec-toggle").check()
    plan_route(page)
    held[1].fulfill(json=two_hop_result())
    expect(t("route.row.90000002")).to_be_visible()
    add_avoid(page, "ItgDanger", "s:90000002")
    expect(t("route.table")).to_have_count(0)


def test_mixed_export_and_missing_risk(page, base_url):
    result = two_hop_result(total_gate_hops=1)
    result["steps"].insert(
        1,
        step_dict(
            system_id=90000002, system_name="ItgDanger", edge_type="gate", distance_ly=9
        ),
    )
    mock_route_response(page, result=result)
    plan_origin_to_dest(page, base_url)
    t = page.get_by_test_id
    expect(t("risk-score")).to_have_text("—")
    expect(t("route.row.90000002").locator("td").nth(3)).to_have_text("—")
    t("route.copy").click()
    expect(page.get_by_text("Route copied")).to_be_visible()
    lines = read_clipboard(page).splitlines()
    assert lines[0].startswith("Origin  ItgOrigin")
    assert lines[1].startswith("Gate    ItgDanger") and "LY" not in lines[1]
    assert lines[2].startswith("Jump    ItgDest") and "5 LY" in lines[2]
    assert "1 JD + 1 gate" in lines[4]


def test_clipboard_denied_and_zero_risk(page, base_url):
    mock_route_response(page, result=two_hop_result(risk_score=0))
    plan_origin_to_dest(page, base_url)
    expect(page.get_by_test_id("risk-score")).to_have_text("0/100")
    page.evaluate(
        "() => {navigator.clipboard.writeText = async () => {throw Error('denied')}}"
    )
    page.get_by_test_id("route.copy").click()
    expect(page.get_by_text("Allow clipboard access", exact=False)).to_be_visible()
    expect(page.get_by_text("Route copied")).to_have_count(0)


def test_reset_with_hard_avoid_and_recent_edits(page, base_url):
    plan_origin_to_dest(page, base_url)
    t = page.get_by_test_id
    add_avoid(page, "TestReg", "r:1")
    t("avoid.never.r:1").check()
    t("avoid.toggle").click()
    expect(t("avoid.hard")).to_contain_text("TestRegion")
    page.once("dialog", lambda dialog: dialog.dismiss())
    t("reset-all-button").click()
    expect(t("avoid.hard")).to_be_visible()
    page.once("dialog", lambda dialog: dialog.accept())
    t("initial-fatigue-input").fill("90")
    page.evaluate("window.beforeReset = true")
    t("reset-all-button").click()
    assert page.evaluate("window.beforeReset")
    expect(t("initial-fatigue-input")).to_have_value("")
    expect(t("route.summary")).to_have_count(0)
    page.wait_for_timeout(600)
    page.reload()
    expect(t("search.origin")).to_have_value("")
    expect(t("avoid.toggle")).to_contain_text("(0)")
    expect(t("initial-fatigue-input")).to_have_value("")


def test_interregional_guidance(page, base_url):
    mock_no_route_result(page)
    page.goto(base_url)
    select_system(page, "Origin", "ItgOrigin")
    select_system(page, "Destination", "ItgDest")
    page.get_by_test_id("route.gate-mode").select_option("interregional")
    page.get_by_test_id("route.plan").click()
    expect(page.get_by_test_id("route.error")).to_have_text(
        "No route found. Try All null/low gates."
    )
