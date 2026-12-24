// Headed interactive workloads against the real desktop binary via `native("opencode-rune")`.
// Works on any signed release or dev artifact without `--features frame-profile`, measuring real
// OS presents (`ui.cpu`, `frames.dropped.pct`, `frames.interval.p95`, `interaction.p95`,
// `memory.app.host`, `cpu.wakes`). For headless `--features frame-profile` stage breakdowns, run
// `perf/interactions-headless.bench.ts`.
//
//   strobe bench perf/interactions.bench.ts --base exe:<old>/opencode-desktop.exe --head exe:<new>/opencode-desktop.exe
//   strobe bench perf/interactions.bench.ts --head exe:<exe> --check --filter scroll-busy
import { bench, native, type Element, type Page } from "@hona/strobe"

import { defaultBusyFixturePath, ensureBusyFixture } from "./busy-fixture"
import { desktopAdapter } from "./helpers/variant"

const busyFixture = defaultBusyFixturePath()
const TYPING_SAMPLE =
  "Can you also check the reconnect jitter and explain what the retry loop does when the server pauses?"

const INTERACTIVE_METRICS = [
  "ui.cpu",
  "frames.dropped.pct",
  "frames.interval.p95",
  "interaction.p95",
  "memory.app.host",
  "cpu.wakes",
  "cpu.work",
]

const windows = process.platform === "win32"

async function visibleRect(page: Page, key: string) {
  const matches = await page.query(key)
  const rect = matches[0]?.rect
  if (matches.length !== 1 || !rect || !(rect[2] > 0 && rect[3] > 0)) {
    throw new Error(`Expected one visible ${key}, found ${matches.length}`)
  }
  return rect
}

// 旧版的透明浮层会拦截辅助功能命中测试。按两版各自的控件实际位置投递相同的原生点击。
async function center(page: Page, key: string): Promise<Element> {
  if (!windows) return key
  const [left, top, width, height] = await visibleRect(page, key)
  return [left + width / 2, top + height / 2]
}

async function closePane(page: Page) {
  if ((await page.query("side-toggle-slot")).length > 0) {
    await page.click(await center(page, "side-toggle-slot"), { until: "frame" })
    await page.wait(700)
    await visibleRect(page, "side-toggle")
  }
  await page.idle()
}

function desktopTarget(name: string, vertical = false) {
  return native("opencode-rune", {
    name,
    output: true,
    viewport: { width: 1280, height: 820 },
    args: ["--fixture", busyFixture, "--scene", ...(vertical ? ["layout-side-tabs", "--tab-layout", "vertical"] : ["session"])],
    env: {
      ...desktopAdapter(),
      OPENCODE_RUNE_HOLD_UPDATER_DORMANT: "1",
      RUNE_PERF_WARN: "0",
    },
  })
}

export default bench({
  targets: {
    desktop: desktopTarget("OpenCode (Rune), busy fixture"),
    // 空闲时没有持续绘制，驱动按显存推断设备。单独对比两版空闲窗口，避免混用滚动的采样。
    "desktop-idle": desktopTarget("OpenCode (Rune), busy fixture (idle)"),
    // Sidebar resize requires vertical/side-tab layout (`TabLayout::has_sidebar`).
    "desktop-side": desktopTarget("OpenCode (Rune), busy fixture (side tabs)", true),
  },
  setupKey() {
    // Runs before Strobe spawns the native app, while avoiding disk I/O during module import or `strobe plan`.
    ensureBusyFixture(busyFixture)
    return "busy"
  },
  async setup(ctx) {
    ensureBusyFixture(busyFixture)
    await ctx.waitForLine(/launch-mark input\.ready\b/, { in: "output", since: "launch", timeout: 30_000 })
    // 窗口收到 input.ready 时首轮后台初始化和动画可能尚未开始。准备阶段等待其结束，随后仍须通过 idle。
    if (windows) await ctx.page.wait(7000)
    await ctx.page.idle()
  },
  cases: {
    "scroll-busy": {
      primary: "ui.cpu",
      targets: ["desktop"],
      metrics: INTERACTIVE_METRICS.filter((m) => m !== "ui.cpu"),
      run: async ({ page, phase }) => {
        await page.move(700, 360)
        await phase("up", () => page.scroll([700, 360], { by: -2400, speed: 3200 }))
        await page.wheel([700, 360], { dy: -600 })
        await page.wait(250)
        await phase("down", () => page.scroll([700, 360], { by: 1600, speed: 2800 }))
        await page.move(1260, 360)
        await page.wait(150)
        await phase("bottom", () => page.scroll([700, 360], { by: 2000, speed: 4000 }))
      },
      reset: async ({ page }) => {
        await page.scroll([700, 360], { by: 8000, speed: 6000 })
        await page.move(700, 300)
        await page.idle()
      },
    },
    "type-composer": {
      primary: "interaction.p95",
      targets: ["desktop"],
      metrics: INTERACTIVE_METRICS.filter((m) => m !== "interaction.p95"),
      run: async ({ page, untimed }) => {
        await page.click(await untimed(() => center(page, "prompt")))
        await page.type("", TYPING_SAMPLE, { delay: 30 })
        await page.press("ControlOrMeta+z")
        await page.press("ControlOrMeta+Shift+z")
        await page.press("ControlOrMeta+a")
        await page.press("Backspace")
        await page.type("", "First line of pasted note.", { delay: 25 })
        await page.press("Shift+Enter")
        await page.type("", "Second line verifying wrap.", { delay: 25 })
      },
      reset: async ({ page }) => {
        await page.click(await center(page, "prompt"))
        await page.press("ControlOrMeta+a")
        await page.press("Backspace")
        await page.idle()
      },
    },
    "toggle-right-pane-empty": {
      primary: "ui.cpu",
      targets: ["desktop"],
      metrics: INTERACTIVE_METRICS.filter((m) => m !== "ui.cpu"),
      run: async ({ page, phase, untimed }) => {
        // Right pane starts closed with 0 tabs open; while open, `side-toggle` is `a11y_hidden()`
        // and `side-toggle-slot` owns the button role (`features/panels/src/view/{mod,strip}.rs`).
        const toggle = await untimed(() => center(page, "side-toggle"))
        await page.hover(toggle)
        if (windows) await untimed(() => page.idle())
        for (let i = 0; i < 2; i++) {
          await phase("open", async () => {
            await page.click(toggle, { until: "frame" })
            await page.wait(700)
            await untimed(() => visibleRect(page, "side-toggle-slot"))
          })
          await phase("close", async () => {
            await page.click(windows ? toggle : "side-toggle-slot", { until: "frame" })
            await page.wait(700)
            await untimed(() => visibleRect(page, "side-toggle"))
          })
        }
      },
      reset: async ({ page }) => closePane(page),
    },
    "resize-pane": {
      primary: "ui.cpu",
      targets: ["desktop-side"],
      metrics: INTERACTIVE_METRICS.filter((m) => m !== "ui.cpu" && m !== "interaction.p95"),
      run: async ({ page, untimed }) => {
        const toggle = await untimed(() => center(page, "side-toggle"))
        if (windows) {
          await page.hover(toggle)
          await untimed(() => page.idle())
        }
        await page.click(toggle, { until: windows ? "frame" : "side-resize" })
        // 新版不再将无角色的拖动条暴露给 UIA，两个 8 点宽的拖动条均紧贴中间面板。
        const [right, left] = await untimed(async (): Promise<[Element, Element]> => {
          if (!windows) return ["side-resize", "sidebar-resize"]
          await page.idle()
          await visibleRect(page, "side-toggle-slot")
          const [start, top, width, height] = await visibleRect(page, "panel")
          if (start <= 8 || start + width + 8 >= 1280) throw new Error("Expected both panes beside the session")
          const middle = top + height / 2
          return [[start + width + 4, middle], [start - 4, middle]]
        })
        await page.drag(right, [[-120, 0], [120, 0], [0, 0]], { duration: 450 })
        await page.drag(left, [[70, 0], [-70, 0], [0, 0]], { duration: 400 })
        await page.click(windows ? toggle : "side-toggle-slot", { until: "frame" })
      },
      reset: async ({ page }) => {
        await closePane(page)
        const sidebar = windows ? "sidebar" : "sidebar-resize"
        if ((await page.query(sidebar)).length === 0) await page.click(await center(page, "sidebar-toggle"), { until: sidebar })
        await page.idle()
      },
    },
    "open-modals": {
      primary: "ui.cpu",
      targets: ["desktop"],
      metrics: INTERACTIVE_METRICS.filter((m) => m !== "ui.cpu"),
      run: async ({ page, untimed }) => {
        await page.press("ControlOrMeta+k")
        await page.type("", "settings", { delay: 35 })
        await page.press("Escape")

        await page.press("ControlOrMeta+,")
        await page.wait(120)
        await page.press("Escape")

        await page.click(await untimed(() => center(page, "prompt")))
        await page.type("", "/mcp", { delay: 35 })
        await page.press("Enter")
        await page.wait(120)
        await page.press("Escape")

        await page.press("ControlOrMeta+f")
        await page.type("", "reconnect", { delay: 35 })
        await page.press("Escape")
      },
      reset: async ({ page }) => {
        await page.press("Escape")
        await page.press("Escape")
        if (windows) await closePane(page)
        await page.click(await center(page, "prompt"))
        await page.press("ControlOrMeta+a")
        await page.press("Backspace")
        await page.idle()
      },
    },
    "change-model": {
      primary: "interaction.p95",
      targets: ["desktop"],
      metrics: INTERACTIVE_METRICS.filter((m) => m !== "interaction.p95"),
      run: async ({ page, untimed }) => {
        const choose = async () => {
          const model = await untimed(() => center(page, "model"))
          if (windows) {
            await page.hover(model)
            await untimed(() => page.idle())
          }
          await page.click(model, { until: "frame" })
          await untimed(async () => {
            await page.idle()
            await visibleRect(page, "model-presets-search")
          })
        }
        await choose()
        await page.type("", "open", { delay: 40 })
        await page.press("ArrowDown")
        await page.press("Enter", { until: "frame" })
        await untimed(() => page.idle())

        await choose()
        await page.type("", "opus", { delay: 40 })
        await page.press("Enter", { until: "frame" })
        await untimed(() => page.idle())
      },
      reset: async ({ page }) => {
        await page.press("Escape")
        await page.idle()
      },
    },
    "tab-switch": {
      primary: "interaction.p95",
      targets: ["desktop"],
      hero: true,
      metrics: INTERACTIVE_METRICS.filter((m) => m !== "interaction.p95"),
      run: async ({ page }) => {
        for (let i = 0; i < 3; i++) {
          await page.press("ControlOrMeta+2", { until: "frame" })
          await page.wait(120)
          await page.press("ControlOrMeta+3", { until: "frame" })
          await page.wait(120)
          await page.press("ControlOrMeta+1", { until: "frame" })
          await page.wait(120)
        }
      },
      reset: async ({ page }) => {
        await page.press("ControlOrMeta+1")
        await page.idle()
      },
    },
    "idle-active": {
      primary: "cpu.wakes",
      targets: [windows ? "desktop-idle" : "desktop"],
      metrics: ["ui.cpu", "cpu.work", "memory.app.host", "frames.dropped.pct"],
      run: async ({ page }) => {
        // 360 frames at 120 fps with zero input.
        await page.wait(3000)
      },
    },
  },
})
