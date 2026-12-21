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
  if (release.draft || release.prerelease || !/^v(?:[5-9]|[1-9]\d+)\.\d+\.\d+$/.test(release.tag_name)) return
  const version = release.tag_name.slice(1)
  const files = {
    "client-win": "Valimart-Harness-" + version + "-win-x64.exe",
    "client-zip": "Valimart-Harness-" + version + "-win-x64.zip",
    "client-linux": "Valimart-Harness-" + version + "-linux-x64.tar.zst",
    appimage: "Valimart-Harness-" + version + "-linux-x64.AppImage",
    "client-macos": "Valimart-Harness-" + version + "-macos-arm64.zip",
    gateway: "Valimart-Gateway-" + version + "-win-x64.zip",
    "gateway-linux": "Valimart-Gateway-" + version + "-linux-x64.tar.gz",
    "tui-win": "Valimart-TUI-" + version + "-win-x64.zip",
    "tui-macos": "Valimart-TUI-" + version + "-macos-arm64.tar.gz",
    "tui-linux": "Valimart-TUI-" + version + "-linux-x64.tar.gz",
  }
  const assets = new Set(release.assets.filter((item) => item.size > 0).map((item) => item.name))
  if (!assets.has("SHA256SUMS.txt")) return
  const base = "https://github.com/" + repo + "/releases/"
  // 历史版本可能只提供 Windows 包，按实际资产逐项启用，避免跳到其他版本或空链接。
  for (const link of document.querySelectorAll("[data-download]")) {
    const file = files[link.dataset.download]
    if (assets.has(file)) {
      link.href = base + "download/" + release.tag_name + "/" + file
    } else {
      link.title = release.tag_name + " 未提供该包，查看发行记录"
      link.querySelector("use").setAttribute("href", "#out")
    }
  }
  const notes = document.querySelector("#release")
  notes.href = base + "tag/" + release.tag_name
  notes.firstChild.textContent = release.tag_name + " · 发行说明与校验文件 "
}

downloads().catch(() => {})
