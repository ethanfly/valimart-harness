<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">Genel bakış</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">İndirmeler</a> · <a href="company/gateway/README.md">Kurumsal ağ geçidi</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>Türkçe</strong></p>

<details>
<summary>🌐 Türkçe · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <strong>Türkçe</strong> · <a href="README.ar.md">العربية</a> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness, ZenTao görevlerini, proje sohbetlerini, paylaşılan becerileri ve şirket modellerini bir araya getirir. Şirketinizin ağ geçidi hazırsa tek bir istemci indirmeniz yeterlidir. Her iki istemci de çalışma ortamını içerir.

## İndirmeler

| Platform | Masaüstü uygulaması · Rust / Rune | Terminal istemcisi · TUI | Kurumsal ağ geçidi · Node.js 24 |
| --- | --- | --- | --- |
| Bileşen | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

Dosyayı aynı sürümdeki `SHA256SUMS.txt` ile doğrulayın. Windows yükleyicisi imzasızdır. macOS uygulaması yerel olarak imzalanmıştır ve Apple onayı yoktur. Linux üzerinde AppImage dosyasına çalıştırma izni verin veya arşivi açıp `./bin/valimart-harness` komutunu çalıştırın.

### Masaüstü uygulaması

Bulunan ağ geçidini onaylayın veya yöneticinizin verdiği adresi girin. İş hesabınızla oturum açıp projeyi ve modeli seçin. Yerel uygulamaları denetlemek için Windows üzerinde izin vermeniz gerekir. Ekran görüntüleri ve yazdığınız metin modele gönderilebilir.

Ayarlar → Modeller bölümünden bir sağlayıcı ekleyin, listeyi alın ve aynı API anahtarını kullanacak modelleri seçin. Alternatif olarak terminalde `/valimart` yazıp önce `9`, sonra `a` tuşuna basın. Temel URL’yi, protokolü, model kimliklerini ve gerekiyorsa API anahtarını girin. Modeli `/models` ile seçin. Doğrudan bağlantı için oturum açmak gerekmez. Oturum açtığınızda mevcut bellek izinleriniz geçerlidir. Konuşma, araç sonuçları ve bellekten getirilen bilgiler hizmete gönderildiği için yalnızca güvendiğiniz hizmetleri kullanın.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### Terminal istemcisi · Ekip çalışma alanı

TUI arşivini açın ve `valimart` veya `valimart.exe` dosyasının bulunduğu dizini `PATH` değişkenine ekleyin. İstemciyi proje dizininde başlatıp `/valimart` yazın. Genel bakışta adres için `g`, oturum açmak için `l` ve yenilemek için `r` tuşuna basın.

~~~sh
valimart --version
valimart
~~~

### Kayıtlı notları bulma

Aynı hesap ve kapsamda bir anahtar sözcük veya tam `run` kimliğiyle arayın. Yerleşik hizmet, konu dizininin altında son sekiz notu gösterir. `topics: 0` yalnızca konu sayısını belirtir. Zaman aşımında sadece aramayı tekrarlayın.

## Kurumsal ağ geçidi

Node.js 24 kurun. Windows paketinde Python bulunur. Linux için Python 3.9 veya üzeri gerekir. Güvenilir bir makinede `start-local.cmd` veya `./start-local.sh` çalıştırın. Kurulumu ilk tamamlayan kişi yönetici olur. `start-gateway.cmd` veya `./start-gateway.sh` çalıştırmadan önce verileri yedekleyin ve HTTPS yapılandırmasını tamamlayın.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## Geliştirme ve sürümler

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| Bileşen | Komut |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [Masaüstü uygulaması](packages/desktop) | `bun run dev:desktop` |
| [Kurumsal ağ geçidi](company/gateway) | `node company/gateway/server.mjs local` |

`main` dalındaki üretim kodu değişiklikleri derlemeyi başlatır. İstemciler ve ağ geçidi aynı `vX.Y.Z` etiketini kullanır. Tekrar denendiğinde sürüm korunur. Veri dizinini koruyarak ağ geçidini ayrıca güncelleyin.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## Lisans

Valimart bu projeyi [OpenCode](https://github.com/anomalyco/opencode) temelinde bağımsız olarak geliştirir. [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
