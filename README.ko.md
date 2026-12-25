<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">제품 소개</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">다운로드</a> · <a href="company/gateway/README.md">사내 게이트웨이</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>한국어</strong></p>

<details>
<summary>🌐 한국어 · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <strong>한국어</strong> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness는 ZenTao 작업, 프로젝트 대화, 공유 스킬과 사내 모델을 한곳에서 관리합니다. 회사에 게이트웨이가 있다면 실행 환경이 포함된 데스크톱 또는 터미널 클라이언트만 받으면 됩니다.

## 다운로드

| 플랫폼 | 데스크톱 앱 · Rust / Rune | 터미널 클라이언트 · TUI | 사내 게이트웨이 · Node.js 24 |
| --- | --- | --- | --- |
| 구성 요소 | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

같은 버전의 `SHA256SUMS.txt`와 대조하세요. Windows 설치 파일은 서명되지 않았습니다. macOS 앱은 임시 서명을 사용하며 Apple 공증을 받지 않았습니다. Linux에서는 AppImage 실행 권한을 부여하거나 압축을 풀고 `./bin/valimart-harness`를 실행합니다.

### 데스크톱 앱

자동으로 찾은 게이트웨이를 확인하거나 관리자가 제공한 주소를 입력합니다. 직원 계정으로 로그인해 프로젝트와 허용된 모델을 선택합니다. 로컬 앱 제어는 Windows에서 권한을 허용한 경우에만 사용할 수 있습니다. 화면과 입력 내용이 모델에 전달될 수 있습니다.

설정 → 모델에서 공급자를 추가하고 목록을 불러온 뒤 같은 API 키로 사용할 모델을 선택하세요. 터미널에서는 `/valimart`를 열고 `9`, `a`를 차례로 누르세요. 기본 URL, 프로토콜, 모델 ID와 필요한 경우 API 키를 입력한 뒤 `/models`에서 모델을 선택하세요. 직접 연결에는 직원 로그인이 필요 없습니다. 로그인하면 기존 메모리 권한이 적용됩니다. 대화, 도구 결과, 검색된 메모리가 전달되므로 신뢰하는 서비스만 사용하세요.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### 터미널 클라이언트 · 팀 작업 공간

TUI 압축을 풀고 `valimart` 또는 `valimart.exe`가 있는 폴더를 `PATH`에 추가합니다. 프로젝트 폴더에서 실행한 뒤 `/valimart`를 입력하세요. 개요에서 `g`로 주소를 설정하고 `l`로 로그인하며 `r`로 새로 고칩니다. 모델, 작업, 알림과 사용량을 확인할 수 있습니다.

~~~sh
valimart --version
valimart
~~~

### 저장한 메모 찾기

저장할 때 사용한 계정과 범위에서 키워드 또는 전체 `run` 번호로 검색하세요. 내장 서비스는 주제 목록 아래에 최근 유효한 메모를 최대 8개까지 표시합니다. `topics: 0`은 주제 수만 나타냅니다. 시간이 초과되면 검색만 다시 시도하세요.

## 사내 게이트웨이

Node.js 24를 설치합니다. Windows 패키지에는 Python이 포함되어 있으며 Linux는 Python 3.9 이상이 필요합니다. 신뢰할 수 있는 호스트에서 `start-local.cmd` 또는 `./start-local.sh`를 실행하세요. 처음 설정을 마친 사람이 관리자가 됩니다. 운영 환경에서는 데이터 폴더를 백업하고 HTTPS를 설정한 후 `start-gateway.cmd` 또는 `./start-gateway.sh`를 실행합니다.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## 개발 및 출시

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| 구성 요소 | 명령어 |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [데스크톱 앱](packages/desktop) | `bun run dev:desktop` |
| [사내 게이트웨이](company/gateway) | `node company/gateway/server.mjs local` |

`main`의 제품 코드가 바뀌면 자동으로 빌드됩니다. 데스크톱, TUI와 게이트웨이는 같은 `vX.Y.Z` 태그를 사용하며 다시 실행해도 번호가 유지됩니다. 기존 게이트웨이는 데이터를 보존하면서 별도로 업데이트하세요.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## 라이선스

Valimart가 [OpenCode](https://github.com/anomalyco/opencode)를 기반으로 독립적으로 개발하고 유지 관리합니다. [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
