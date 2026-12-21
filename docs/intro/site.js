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
    client: "Valimart-Harness-" + version + "-win-x64.exe",
    gateway: "Valimart-Gateway-" + version + "-win-x64.zip",
  }
  const assets = new Set(release.assets.map((item) => item.name))
  if (![files.client, files.gateway, "SHA256SUMS.txt"].every((name) => assets.has(name))) return
  const base = "https://github.com/" + repo + "/releases/"
  for (const link of document.querySelectorAll("[data-download]")) {
    link.href = base + "download/v" + version + "/" + files[link.dataset.download]
    link.lastChild.textContent = link.dataset.download === "client" ? "下载客户端 .exe" : "下载网关 .zip"
  }
  const notes = document.querySelector("#release")
  notes.href = base + "tag/v" + version
  notes.firstChild.textContent = "v" + version + " · 发行说明与校验文件 "
}

downloads().catch(() => {})
