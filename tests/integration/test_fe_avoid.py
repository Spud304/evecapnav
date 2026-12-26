"""Avoid picker: typeahead, weight control, wire format, persistence."""

from __future__ import annotations

from playwright.sync_api import Page, expect

from tests.integration.helpers import add_avoid

# The seed puts every system in regionID=1, named "TestRegion".
REGION_KEY = "r:1"


def test_add_entry_shows_chip_with_default_weight(page: Page, base_url: str) -> None:
    page.goto(base_url)
    add_avoid(page, "TestReg", REGION_KEY)
    expect(page.get_by_test_id(f"avoid.entry.{REGION_KEY}")).to_contain_text(
        "TestRegion"
    )
    expect(page.get_by_test_id(f"avoid.weight.{REGION_KEY}")).to_have_value("5")
    expect(page.get_by_test_id("avoid.search")).to_have_value("")


def test_entry_is_not_added_twice(page: Page, base_url: str) -> None:
    page.goto(base_url)
    add_avoid(page, "TestReg", REGION_KEY)
    add_avoid(page, "TestReg", REGION_KEY)
    expect(page.get_by_test_id("avoid.list").locator("li")).to_have_count(1)


def test_remove_entry(page: Page, base_url: str) -> None:
    page.goto(base_url)
    add_avoid(page, "TestReg", REGION_KEY)
    page.get_by_test_id(f"avoid.remove.{REGION_KEY}").click()
    expect(page.get_by_test_id("avoid.list")).to_have_count(0)


def test_custom_weight_is_sent_and_persists(page: Page, base_url: str) -> None:
    page.goto(base_url)
    add_avoid(page, "TestReg", REGION_KEY)
    weight = page.get_by_test_id(f"avoid.weight.{REGION_KEY}")
    weight.fill("7.5")
    page.reload()
    page.get_by_test_id("avoid.toggle").click()
    expect(page.get_by_test_id(f"avoid.weight.{REGION_KEY}")).to_have_value("7.5")


def test_cleared_weight_stays_empty_and_uses_the_default(
    page: Page, base_url: str
) -> None:
    page.goto(base_url)
    add_avoid(page, "TestReg", REGION_KEY)
    weight = page.get_by_test_id(f"avoid.weight.{REGION_KEY}")
    weight.fill("7.5")
    weight.fill("")
    weight.blur()
    expect(weight).to_have_value("")
    expect(weight).to_have_attribute("placeholder", "5")
    page.reload()
    page.get_by_test_id("avoid.toggle").click()
    expect(page.get_by_test_id(f"avoid.weight.{REGION_KEY}")).to_have_value("5")


def test_never_toggle_disables_weight_and_persists(page: Page, base_url: str) -> None:
    page.goto(base_url)
    add_avoid(page, "TestReg", REGION_KEY)
    page.get_by_test_id(f"avoid.never.{REGION_KEY}").check()
    expect(page.get_by_test_id(f"avoid.weight.{REGION_KEY}")).to_be_disabled()
    page.reload()
    page.get_by_test_id("avoid.toggle").click()
    expect(page.get_by_test_id(f"avoid.never.{REGION_KEY}")).to_be_checked()
    page.get_by_test_id(f"avoid.never.{REGION_KEY}").uncheck()
    expect(page.get_by_test_id(f"avoid.weight.{REGION_KEY}")).to_have_value("5")


def test_search_endpoint_returns_typed_rows(page: Page, base_url: str) -> None:
    rows = page.request.get(f"{base_url}/api/avoid/search?q=testreg").json()
    assert {"type": "r", "id": 1, "name": "TestRegion"}.items() <= rows[0].items()


def test_enter_adds_top_match_above_the_input(page: Page, base_url: str) -> None:
    page.goto(base_url)
    page.get_by_test_id("avoid.toggle").click()
    box = page.get_by_test_id("avoid.search")
    box.fill("TestReg")
    box.press("Enter")  # before the debounce fires: must still add the top match
    entry = page.get_by_test_id(f"avoid.entry.{REGION_KEY}")
    expect(entry).to_contain_text("TestRegion")
    expect(box).to_have_value("")
    assert entry.bounding_box()["y"] < box.bounding_box()["y"]


def test_enter_with_no_match_adds_nothing(page: Page, base_url: str) -> None:
    page.goto(base_url)
    page.get_by_test_id("avoid.toggle").click()
    box = page.get_by_test_id("avoid.search")
    box.fill("zzzzzz")
    box.press("Enter")
    expect(page.get_by_test_id("avoid.no-results")).to_be_visible()
    expect(page.get_by_test_id("avoid.list")).to_have_count(0)


def test_failed_search_is_reported_not_silent(page: Page, base_url: str) -> None:
    page.route("**/api/avoid/search*", lambda r: r.fulfill(status=404, body="nope"))
    page.goto(base_url)
    page.get_by_test_id("avoid.toggle").click()
    page.get_by_test_id("avoid.search").fill("TestReg")
    expect(page.get_by_test_id("avoid.search-failed")).to_be_visible()
