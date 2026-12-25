<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">ภาพรวม</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">ดาวน์โหลด</a> · <a href="company/gateway/README.md">เกตเวย์องค์กร</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>ไทย</strong></p>

<details>
<summary>🌐 ไทย · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <strong>ไทย</strong> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness รวมงานจาก ZenTao บทสนทนาในโครงการ ทักษะที่ใช้ร่วมกัน และโมเดลของบริษัทไว้ในที่เดียว หากมีเกตเวย์อยู่แล้ว ให้ดาวน์โหลดไคลเอนต์เพียงตัวเดียว ทั้งสองแบบมีรันไทม์ในตัว

## ดาวน์โหลด

| แพลตฟอร์ม | แอปเดสก์ท็อป · Rust / Rune | ไคลเอนต์เทอร์มินัล · TUI | เกตเวย์องค์กร · Node.js 24 |
| --- | --- | --- | --- |
| ส่วนประกอบ | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

ตรวจสอบไฟล์กับ `SHA256SUMS.txt` ของรุ่นเดียวกัน ตัวติดตั้ง Windows ยังไม่ได้ลงนาม ส่วนแอป macOS ลงนามแบบเฉพาะกิจและยังไม่ผ่านการรับรองจาก Apple บน Linux ให้เพิ่มสิทธิ์เรียกใช้ AppImage หรือแตกไฟล์แล้วเรียก `./bin/valimart-harness`

### แอปเดสก์ท็อป

ยืนยันเกตเวย์ที่ตรวจพบหรือกรอกที่อยู่จากผู้ดูแลระบบ เข้าสู่ระบบด้วยบัญชีพนักงานแล้วเลือกโครงการและโมเดลที่ได้รับสิทธิ์ การควบคุมแอปในเครื่องบน Windows ต้องได้รับอนุญาต ภาพหน้าจอและข้อความที่ป้อนอาจถูกส่งไปยังโมเดล

ไปที่การตั้งค่า → โมเดล เพิ่มผู้ให้บริการ ดึงรายการ แล้วเลือกโมเดลที่จะใช้คีย์ API เดียวกัน หรือพิมพ์ `/valimart` ในเทอร์มินัล แล้วกด `9` ตามด้วย `a` ระบุ URL ฐาน โปรโตคอล รหัสโมเดล และคีย์ API หากจำเป็น เลือกโมเดลด้วย `/models` การเชื่อมต่อโดยตรงไม่ต้องเข้าสู่ระบบ เมื่อเข้าสู่ระบบแล้ว สิทธิ์เข้าถึงหน่วยความจำเดิมยังคงมีผล ใช้เฉพาะบริการที่เชื่อถือได้ เพราะบริการจะได้รับบทสนทนา ผลลัพธ์จากเครื่องมือ และข้อมูลที่เรียกคืนจากหน่วยความจำ

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### ไคลเอนต์เทอร์มินัล · พื้นที่ทำงานของทีม

แตกไฟล์ TUI แล้วเพิ่มโฟลเดอร์ที่มี `valimart` หรือ `valimart.exe` ลงใน `PATH` เปิดโปรแกรมในโฟลเดอร์โครงการแล้วพิมพ์ `/valimart` ที่หน้าภาพรวม กด `g` เพื่อตั้งค่าที่อยู่ `l` เพื่อเข้าสู่ระบบ และ `r` เพื่อรีเฟรช

~~~sh
valimart --version
valimart
~~~

### ค้นหาบันทึกที่เก็บไว้

ใช้บัญชีและขอบเขตเดิมเพื่อค้นหาด้วยคำสำคัญหรือรหัส `run` แบบเต็ม บริการในตัวแสดงบันทึกล่าสุดไม่เกิน 8 รายการใต้ดัชนีหัวข้อ ค่า `topics: 0` บอกเฉพาะจำนวนหัวข้อ หากหมดเวลาให้ค้นหาอีกครั้งโดยไม่ต้องบันทึกซ้ำ

## เกตเวย์องค์กร

ติดตั้ง Node.js 24 แพ็กเกจ Windows มี Python ในตัว ส่วน Linux ต้องใช้ Python 3.9 ขึ้นไป เรียก `start-local.cmd` หรือ `./start-local.sh` บนเครื่องที่เชื่อถือได้ ผู้ที่ตั้งค่าเสร็จเป็นคนแรกจะเป็นผู้ดูแลระบบ สำรองข้อมูลและตั้งค่า HTTPS ก่อนเรียก `start-gateway.cmd` หรือ `./start-gateway.sh`

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## การพัฒนาและเผยแพร่

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| ส่วนประกอบ | คำสั่ง |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [แอปเดสก์ท็อป](packages/desktop) | `bun run dev:desktop` |
| [เกตเวย์องค์กร](company/gateway) | `node company/gateway/server.mjs local` |

การเปลี่ยนโค้ดผลิตภัณฑ์ในสาขา `main` จะสร้างไคลเอนต์และเกตเวย์พร้อมแท็กเดียวกันคือ `vX.Y.Z` การเรียกซ้ำใช้เลขรุ่นเดิม ให้อัปเดตเกตเวย์แยกต่างหากและเก็บโฟลเดอร์ข้อมูลไว้

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## สัญญาอนุญาต

Valimart พัฒนาและดูแลโครงการนี้อย่างอิสระโดยใช้ [OpenCode](https://github.com/anomalyco/opencode) เป็นพื้นฐาน [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
