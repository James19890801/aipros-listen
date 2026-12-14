"""Run with python3 scripts/test-topic-reading.py web/dist (requires Playwright and Chromium)."""
import os
import sys
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

dist = Path(sys.argv[1])
assert (dist / "index.html").is_file()
mid = "00000000-0000-4000-8000-000000000001"
record = dict(id=mid, title="Review", started=100000, stopped=180000, tracks=[],
              stage="ready", summaryState="ready", summary="Done", partial=[],
              lines=[dict(key="first", at=0, text="Review")])
topics = [dict(name=f"Topic {i}", at=i * 1000, parent="", relation="", question="",
               detail="Short." if i == 2 else "Review the new release and verify the plan. " * 24)
          for i in range(1, 12)]
responses = {
    "/api/auth/me": {"user": {"id": "demo", "name": "Demo"}},
    "/api/local/settings": {"summaryKind": "assistant", "asrMode": "cloud"},
    "/api/local/insight-settings": dict(enabled=True, position="top", seconds=60, focus=""),
    "/api/local/meetings": {"meetings": [record]},
    f"/api/local/meetings/{mid}": record,
    f"/api/local/meetings/{mid}/map": {"graph": dict(title="Review", topics=topics)},
}


def respond(route):
    path = urlparse(route.request.url).path
    if path == "/":
        return route.fulfill(path=dist / "index.html")
    if path.startswith("/assets/"):
        return route.fulfill(path=dist / "assets" / Path(path).name)
    route.fulfill(json=responses.get(path, {"items": [], "turns": []}))


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("CHROME_BIN"))
    page = browser.new_page(viewport={"width": 1256, "height": 752}, reduced_motion="reduce")
    page.set_default_timeout(8000)
    page.route("**/*", respond)
    page.add_init_script(f"localStorage.setItem('lingting.lastRail', JSON.stringify(['{mid}', 'map']))")
    page.goto("http://127.0.0.1:4110/")
    toggle = page.locator(".lm-toggle")
    header = page.locator(".lm-detail h3")
    flow = page.locator(".lm-flow")
    expect(header).to_have_text("Topic 1")
    original = header.element_handle()
    footer = page.locator(".lm-reading footer").bounding_box()
    rect = flow.bounding_box()
    page.mouse.move(rect["x"] + 80, rect["y"] + rect["height"] - 48)
    page.mouse.wheel(0, 90)
    expect(toggle).to_have_attribute("aria-expanded", "false")
    assert page.locator(".lm-reading footer").bounding_box() == footer
    assert flow.evaluate("f => Math.abs(f.scrollTop - f.firstElementChild.offsetHeight) <= 1")
    page.mouse.wheel(0, 140)
    page.wait_for_function("() => document.querySelector('.lm-flow').scrollTop > 360")
    page.mouse.wheel(0, -800)
    expect(toggle).to_have_attribute("aria-expanded", "true")
    page.wait_for_function("() => document.querySelector('.lm-flow').scrollTop === 0")
    page.locator('.lm-tree button[title="Topic 2"]').click()
    expect(header).to_have_text("Topic 2")
    assert original.evaluate("h => h === document.querySelector('.lm-detail h3')")
    grip = page.locator(".lm-grip").bounding_box()
    page.mouse.move(grip["x"] + 120, grip["y"] + 10)
    page.mouse.down()
    page.mouse.move(grip["x"] + 120, grip["y"] - 65, steps=5)
    page.mouse.up()
    expect(toggle).to_have_attribute("aria-expanded", "false")
    flow.focus()
    page.keyboard.press("Escape")
    expect(toggle).to_have_attribute("aria-expanded", "true")
    page.set_viewport_size({"width": 1180, "height": 545})
    expect(header).not_to_be_visible()
    page.locator('.lm-tree button[title="Topic 3"]').click()
    expect(header).to_have_text("Topic 3")
    expect(header).to_be_visible()
    page.locator(".lm-back").click()
    expect(page.locator(".lm-tree")).to_be_visible()
    expect(header).not_to_be_visible()
    browser.close()
    print("PASS: topic reading, fixed actions, drag, focus, compact layout")
