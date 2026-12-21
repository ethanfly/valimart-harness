const steps = [...document.querySelectorAll("[data-step]")]
const scenes = [...document.querySelectorAll("#demo article")]
const next = document.querySelector("#next")
const counter = document.querySelector("#counter")
const labels = ["立即开始", "查看验收", "重新演示"]
let current = 0

function show(index) {
  current = index
  for (const [i, button] of steps.entries()) {
    button.setAttribute("aria-pressed", String(index === i))
    scenes[i].hidden = i !== index
  }
  counter.textContent = "0" + (index + 1) + " / 03"
  next.firstChild.textContent = labels[index] + " "
}

for (const [index, button] of steps.entries()) button.addEventListener("click", () => show(index))
next.addEventListener("click", () => show((current + 1) % scenes.length))

// If GitHub is offline or rate limited, keep the regular release links.
async function downloads() {
  const repo = "ethanfly/valimart-harness"
  const response = await fetch("https://api.github.com/repos/" + repo + "/releases/latest", {
    credentials: "omit",
  })
  if (!response.ok) return
  const release = await response.json()
  if (!/^v[5-9]\d*\.\d+\.\d+$/.test(release.tag_name)) return
  const version = release.tag_name.slice(1)
  const files = {
    "client-win": "Valimart-Harness-" + version + "-win-x64.exe",
    "client-linux": "Valimart-Harness-" + version + "-linux-x64.tar.zst",
    "client-macos": "Valimart-Harness-" + version + "-macos-arm64.zip",
    gateway: "Valimart-Gateway-" + version + "-win-x64.zip",
    "gateway-linux": "Valimart-Gateway-" + version + "-linux-x64.tar.gz",
    "tui-linux": "Valimart-TUI-" + version + "-linux-x64",
  }
  const assets = new Set(release.assets.map((item) => item.name))
  if (![...Object.values(files), "SHA256SUMS.txt"].every((name) => assets.has(name))) return
  const base = "https://github.com/" + repo + "/releases/"
  for (const link of document.querySelectorAll("[data-download]")) {
    link.href = base + "download/v" + version + "/" + files[link.dataset.download]
    link.lastChild.textContent =
      link.dataset.download === "client-win"
        ? "Windows 客户端"
        : link.dataset.download === "client-linux"
          ? "Linux x64"
          : link.dataset.download === "client-macos"
            ? "macOS arm64"
            : link.dataset.download === "gateway"
              ? "获取网关"
              : link.dataset.download === "gateway-linux"
                ? "Linux 网关"
                : "CLI / TUI"
  }
  const notes = document.querySelector("#release")
  notes.href = base + "tag/v" + version
  notes.firstChild.textContent = "v" + version + " · 发行说明与校验文件 "
}

downloads().catch(() => {})
