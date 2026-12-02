"""Theme tokens — verify the palette from index.css is actually applied.

The app defaults to the LIGHT theme; the header toggle (data-testid
"shell.theme") flips the root data-theme attribute to dark and back. We
sample computed colors of `<body>` and the header rather than asserting
exact hex values, because Tailwind's @theme generator may emit slightly
different RGB strings; threshold checks still catch a palette regression.
"""

from __future__ import annotations

from playwright.sync_api import Page


def _rgb_sum(rgb: str) -> int:
    """Parse 'rgb(R, G, B)' → R+G+B. Returns 999 on parse failure so a buggy
    test surfaces as a failure rather than passing silently."""
    inside = rgb[rgb.find("(") + 1 : rgb.rfind(")")]
    parts = [p.strip() for p in inside.split(",")[:3]]
    try:
        return sum(int(p) for p in parts)
    except (ValueError, TypeError):
        return 999


def _body_bg(page: Page) -> str:
    return page.evaluate("getComputedStyle(document.body).backgroundColor")


def test_default_theme_is_light(page: Page, base_url: str) -> None:
    page.goto(base_url)
    bg = _body_bg(page)
    assert _rgb_sum(bg) > 600, f"body background not light: {bg}"


def test_dark_toggle_applies_dark_palette(page: Page, base_url: str) -> None:
    """Toggling to dark must darken the canvas and lighten the text."""
    page.goto(base_url)
    page.get_by_test_id("shell.theme").click()
    bg = _body_bg(page)
    assert _rgb_sum(bg) < 80, f"body background not dark: {bg}"
    fg = page.evaluate("getComputedStyle(document.body).color")
    assert _rgb_sum(fg) > 384, f"body text color not light enough: {fg}"
    header_bg = page.evaluate(
        "getComputedStyle(document.querySelector('header')).backgroundColor"
    )
    assert _rgb_sum(header_bg) < 120, f"header bg not dark: {header_bg}"


def test_theme_choice_persists_across_reload(page: Page, base_url: str) -> None:
    page.goto(base_url)
    page.get_by_test_id("shell.theme").click()
    assert _rgb_sum(_body_bg(page)) < 80
    page.reload()
    assert _rgb_sum(_body_bg(page)) < 80, "dark theme not restored after reload"


def test_no_legacy_light_classes_in_dom(page: Page, base_url: str) -> None:
    """Lock in the migration: no stray light-mode Tailwind classes appear on
    rendered elements after planning a route. Regression guard against a
    future edit that accidentally reintroduces them.

    Tailwind arbitrary values (e.g. `bg-[#fafbfc]`) embed `[` `#` `]` in the
    class string, which aren't valid in a CSS class-selector. We scan via a
    JS evaluate that walks className strings as plain text instead.
    """
    from tests.integration.helpers import plan_origin_to_dest

    plan_origin_to_dest(page, base_url)
    found = page.evaluate(
        """
        () => {
          const banned = ['bg-white', 'bg-red-50', 'bg-amber-50',
                          'bg-[#fafbfc]', 'bg-[#f9fafc]', 'bg-[#f6f7f9]'];
          const hits = {};
          for (const el of document.querySelectorAll('*')) {
            const cls = el.getAttribute('class') || '';
            for (const b of banned) {
              if (cls.split(/\\s+/).includes(b)) {
                hits[b] = (hits[b] || 0) + 1;
              }
            }
          }
          return hits;
        }
        """
    )
    assert found == {}, f"Light-mode classes still in DOM: {found}"
