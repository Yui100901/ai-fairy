"""Run after pnpm build with Python Playwright and Chromium. Optional arg: dist directory."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import sys
from threading import Thread

from playwright.sync_api import sync_playwright


class Assets(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


# Real production chunks, minimal read-only desktop fixture. Do not import
# either lazy entry before the user selects its page.
DESKTOP = """
window.writes = []
window.isTauri = true
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  transformCallback: () => 1, unregisterCallback() {},
  async invoke(cmd) {
    if (cmd === 'get_profiles') return {
      status: 'ready', schemaVersion: 7, rosterRevision: 0, hasBackup: false, pets: [
        { id:'codex', name:'测试', enabled:true, appearance:'codex', scale:1, app:'codex',
          runtime:'codex', mode:'manual', voice:'', alerts:true, generation:1, revision:0, packId:null }
      ]
    }
    if (cmd === 'list_visible_pets') return []
    if (cmd === 'desktop_status') return {mode:'desktop', canPosition:true}
    if (cmd.startsWith('plugin:')) return 1
    if (/save|write|update|rehearse/.test(cmd)) window.writes.push(cmd)
    throw Error('preview')
  }
}
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {unregisterListener() {}}
"""


def check(browser, url, width, first):
    page = browser.new_page(viewport={"width": width, "height": 620}, device_scale_factor=1.5)
    page.set_default_timeout(5000)
    page.add_init_script(DESKTOP)
    page.goto(url)
    button = lambda name: page.get_by_role("button", name=name, exact=True)
    button("跳过").click()
    button("精灵工作台").click()
    page.locator(".fs-side").wait_for()
    tab = lambda name: page.locator(".fs-tabs").get_by_role("button", name=name, exact=True)
    second = "动作库" if first == "心理与行为" else "心理与行为"
    page.evaluate("window.writes.length = 0")
    for index, name in enumerate([first, second, first, second]):
        target = tab(name)
        target.focus()
        target.press("Enter")
        if name == "心理与行为":
            page.locator(".psy-panel:visible").first.wait_for()
            if index == 0:
                assert not page.evaluate("""performance.getEntriesByType('resource')
                    .some(e=>/[/](actions|ActionWorkbench)-[^/]+[.]css/.test(e.name))""")
        else:
            page.locator(".as-shell:visible .as-main").wait_for()
        size = page.locator(".fs-middle").evaluate("""grid => {
            const main = grid.querySelector('.fs-main')
            const a = grid.getBoundingClientRect(), b = main.getBoundingClientRect()
            return [a.width, b.width, a.height, b.height, grid.scrollWidth - grid.clientWidth,
              document.documentElement.scrollWidth - innerWidth]
        }""")
        print(width, first, name, size)
        assert abs(size[0] - size[1]) <= 1 and abs(size[2] - size[3]) <= 1
        assert max(size[4:]) <= 1
        assert target.evaluate("el => document.activeElement === el")
        if name == "心理与行为":
            if index < 2:
                page.get_by_text("发布与应用", exact=True).click()
                page.get_by_label("配方名称").fill("页面草稿")
            else:
                assert page.get_by_label("配方名称").input_value() == "页面草稿"
            save = button("另存一份")
            save.scroll_into_view_if_needed()
            assert save.evaluate("""el => {
                const r = el.getBoundingClientRect()
                return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
            }""")
        elif index >= 2:
            button("按互动设计角色").click()
            stage = page.locator('[aria-label="互动试演"]')
            stage.wait_for()
            button("连续试演").click()
            assert button("回到选中步骤").is_enabled()
            button("中途抓取").click()
            assert '重新抓取' in stage.inner_text()
            button("返回动作库").click()
            stage.wait_for(state="detached")
    tab("心理与行为").click()
    assert page.get_by_label("配方名称").input_value() == "页面草稿"
    assert not page.evaluate("window.writes")
    for name in ["形象搭配", "台词与语音", "应用与导出", "人设与行为"]:
        tab(name).click()
        page.locator(".fs-side .fs-scene").wait_for()
        assert page.locator(".fs-middle").evaluate("""grid => {
            const side = grid.querySelector('.fs-side').getBoundingClientRect()
            const main = grid.querySelector('.fs-main').getBoundingClientRect()
            return side.width > 0 && main.height > 0 && (innerWidth <= 510
                ? side.bottom <= main.top + 1 : side.right <= main.left + 1)
        }""")
    page.close()


if __name__ == "__main__":
    dist = Path(sys.argv[1] if len(sys.argv) > 1 else "dist").resolve()
    assert (dist / "index.html").exists(), "Build the production app first"
    handler = partial(Assets, directory=str(dist))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as driver:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = driver.chromium.launch(executable_path=shutil.which("chromium"))
        for width in [880, 510, 511, 1280]:
            for first in ["心理与行为", "动作库"]:
                check(browser, f"http://127.0.0.1:{server.server_port}", width, first)
        browser.close()
        server.shutdown()
