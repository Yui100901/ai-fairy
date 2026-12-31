"""Offline Chromium layout regression. Run with Python Playwright from the repository root."""
from pathlib import Path
import shutil

from playwright.sync_api import sync_playwright


# Use the same small and standard viewports as the native single-pet window.
# The React menu tests separately verify its buttons and keyboard handlers.
ROOT = Path(__file__).resolve().parents[1]
CSS = [ROOT / "src/style.css", ROOT / "src/pet/play.css"]


def menu(pins, enlarged):
    shortcuts = "".join(
        f'<button class="fairy-action" aria-keyshortcuts="{index}">{name}</button>'
        for index, name in enumerate(["抛球", "吃零食", "打个盹", "摸摸头"][:pins], 1)
    )
    heading = "非常长的角色名称和应用名" if enlarged else "墨栈 · Antigravity"
    return f"""<!doctype html><html lang="zh-Hans"><meta charset="UTF-8">
    <div class="companion" style="width:100vw;height:100vh">
      <div class="fairy-play-backdrop">
        <div class="fairy-play-options">
          <div class="fairy-menu-title">
            <strong><span>{heading}</span></strong><button class="menu-close">×</button>
          </div>
          <div class="fairy-menu-items">
            <div class="fairy-pins">{shortcuts}</div>
            <button>动作设置</button><button>聊天</button>
            <button>贴边驻留</button><button>恢复<wbr>自由位置</button>
            <button>桌面管理</button><button>收起</button>
          </div>
        </div>
      </div>
    </div></html>"""


def check(page, width, height, pins, enlarged):
    case = (width, height, pins, enlarged)
    page.set_viewport_size({"width": width, "height": height})
    page.set_content(menu(pins, enlarged))
    for path in CSS:
        page.add_style_tag(path=path)
    if enlarged:
        page.add_style_tag(content=".fairy-play-options .fairy-menu-items button {font-size: 16px}")
    errors = page.locator(".fairy-menu-items").evaluate("""(e, fit) => {
      const failures = []
      if (fit && e.scrollHeight > e.clientHeight + 1) failures.push('default menu scrolls')
      const visible = e.getBoundingClientRect()
      for (const button of e.querySelectorAll('button')) {
        button.focus()
        const r = button.getBoundingClientRect()
        if (button.scrollHeight > button.clientHeight + 1 || button.scrollWidth > button.clientWidth + 1)
          failures.push(button.innerText + ' overflows')
        if (r.top < visible.top - 1 || r.bottom > visible.bottom + 1
            || r.left < visible.left - 1 || r.right > visible.right + 1)
          failures.push(button.innerText + ' focus clipped')
      }
      return failures
    }""", height >= 200 and not enlarged)
    assert not errors, (case, errors)


if __name__ == "__main__":
    with sync_playwright() as driver:
        browser = driver.chromium.launch(executable_path=shutil.which("chromium"))
        runs = 0
        for scale in (1, 1.5):
            page = browser.new_page(device_scale_factor=scale)
            page.route("**/*", lambda route: route.abort())
            for size in [(176, 200), (160, 118), (132, 118), (352, 364)]:
                for count in (3, 4):
                    for large in (False, True):
                        check(page, *size, count, large)
                        runs += 1
            page.close()
        browser.close()
        print(f"{runs} menu layouts passed")
