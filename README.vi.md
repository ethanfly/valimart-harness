<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Giới thiệu</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">Tải xuống</a> · <a href="company/gateway/README.md">Cổng kết nối doanh nghiệp</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Tiếng Việt</strong></p>

<details>
<summary>🌐 Tiếng Việt · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <strong>Tiếng Việt</strong>

</details>

Valimart Harness tập hợp nhiệm vụ ZenTao, hội thoại dự án, kỹ năng dùng chung và mô hình của công ty. Nếu công ty đã có cổng kết nối, bạn chỉ cần tải một ứng dụng. Cả hai đều tích hợp môi trường chạy.

## Tải xuống

| Nền tảng | Ứng dụng máy tính · Rust / Rune | Ứng dụng dòng lệnh · TUI | Cổng kết nối doanh nghiệp · Node.js 24 |
| --- | --- | --- | --- |
| Thành phần | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Đối chiếu tệp với `SHA256SUMS.txt` của cùng phiên bản. Bộ cài Windows chưa được ký. Ứng dụng macOS được ký cục bộ và chưa được Apple xác thực. Trên Linux, cấp quyền chạy cho AppImage hoặc giải nén rồi chạy `./bin/valimart-harness`.

### Ứng dụng máy tính

Xác nhận cổng được tìm thấy hoặc nhập địa chỉ do quản trị viên cung cấp. Đăng nhập bằng tài khoản nhân viên, chọn dự án và mô hình được cấp quyền. Điều khiển ứng dụng cục bộ trên Windows cần có sự cho phép. Ảnh chụp màn hình và nội dung nhập có thể được gửi đến mô hình.

Trong Cài đặt → Mô hình, hãy thêm nhà cung cấp, tải danh sách và chọn các mô hình dùng chung một khóa API. Bạn cũng có thể nhập `/valimart` trong terminal rồi nhấn `9`, sau đó nhấn `a`. Nhập URL cơ sở, giao thức, mã mô hình và khóa API nếu cần. Chọn mô hình bằng `/models`. Bạn có thể kết nối trực tiếp mà không cần đăng nhập. Sau khi đăng nhập, quyền truy cập bộ nhớ hiện tại vẫn có hiệu lực. Chỉ dùng dịch vụ đáng tin cậy vì dịch vụ sẽ nhận nội dung hội thoại, kết quả công cụ và dữ liệu truy xuất từ bộ nhớ.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Ứng dụng dòng lệnh · Không gian nhóm

Giải nén gói TUI và thêm thư mục chứa `valimart` hoặc `valimart.exe` vào `PATH`. Khởi chạy trong thư mục dự án rồi nhập `/valimart`. Ở trang tổng quan, nhấn `g` để đặt địa chỉ, `l` để đăng nhập và `r` để làm mới.

~~~sh
valimart --version
valimart
~~~

### Tìm ghi chú đã lưu

Dùng cùng tài khoản và phạm vi để tìm theo từ khóa hoặc mã `run` đầy đủ. Dịch vụ tích hợp hiển thị tối đa tám ghi chú gần nhất dưới danh sách chủ đề. `topics: 0` chỉ đếm chủ đề. Nếu hết thời gian chờ, chỉ cần tìm lại.

## Cổng kết nối doanh nghiệp

Cài Node.js 24. Gói Windows đã kèm Python. Linux cần Python 3.9 trở lên. Chạy `start-local.cmd` hoặc `./start-local.sh` trên máy tin cậy. Người hoàn tất thiết lập đầu tiên trở thành quản trị viên. Sao lưu dữ liệu và cấu hình HTTPS trước khi chạy `start-gateway.cmd` hoặc `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Phát triển và phát hành

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Thành phần | Lệnh |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Ứng dụng máy tính](packages/desktop) | `bun run dev:desktop` |
| [Cổng kết nối doanh nghiệp](company/gateway) | `node company/gateway/server.mjs local` |

Thay đổi mã sản phẩm trên `main` sẽ tự động tạo các gói có cùng thẻ `vX.Y.Z`. Chạy lại vẫn giữ nguyên số phiên bản. Hãy nâng cấp cổng riêng và giữ lại thư mục dữ liệu.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Giấy phép

Valimart phát triển độc lập dự án này dựa trên [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
