<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">পরিচিতি</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">ডাউনলোড</a> · <a href="company/gateway/README.md">প্রতিষ্ঠানের গেটওয়ে</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>বাংলা</strong></p>

<details>
<summary>🌐 বাংলা · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ar.md">العربية</a> · <strong>বাংলা</strong> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

Valimart Harness-এ ZenTao-এর কাজ, প্রকল্পের কথোপকথন, ভাগ করা দক্ষতা ও প্রতিষ্ঠানের মডেল এক জায়গায় পাবেন। প্রতিষ্ঠানে গেটওয়ে চালু থাকলে যেকোনো একটি ক্লায়েন্ট ডাউনলোড করলেই হবে। দুটির সঙ্গেই রানটাইম থাকে।

## ডাউনলোড

| প্ল্যাটফর্ম | ডেস্কটপ অ্যাপ · Rust / Rune | টার্মিনাল ক্লায়েন্ট · TUI | প্রতিষ্ঠানের গেটওয়ে · Node.js 24 |
| --- | --- | --- | --- |
| অংশ | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

একই সংস্করণের `SHA256SUMS.txt` দিয়ে ফাইলটি যাচাই করুন। Windows ইনস্টলারে ডিজিটাল স্বাক্ষর নেই। macOS অ্যাপে স্থানীয় স্বাক্ষর আছে, তবে Apple-এর নোটারাইজেশন নেই। Linux-এ AppImage চালানোর অনুমতি দিন অথবা আর্কাইভ খুলে `./bin/valimart-harness` চালান।

### ডেস্কটপ অ্যাপ

শনাক্ত করা গেটওয়ে নিশ্চিত করুন অথবা প্রশাসকের দেওয়া ঠিকানা লিখুন। অফিসের অ্যাকাউন্টে লগইন করে প্রকল্প ও অনুমোদিত মডেল বাছুন। Windows-এ স্থানীয় অ্যাপ নিয়ন্ত্রণের জন্য আপনার অনুমতি প্রয়োজন। স্ক্রিনশট ও টাইপ করা লেখা মডেলে পাঠানো হতে পারে।

সেটিংসের মডেল বিভাগে একটি প্রদানকারী যোগ করুন। তালিকা আনুন এবং একই API কী দিয়ে যে মডেলগুলো ব্যবহার করবেন সেগুলো বেছে নিন। টার্মিনালে `/valimart` লিখে প্রথমে `9`, তারপর `a` চাপুন। বেস URL, প্রোটোকল, মডেল আইডি এবং প্রয়োজনে API কী দিন। `/models` দিয়ে মডেল বাছুন। সরাসরি সংযোগের জন্য লগইন করতে হয় না। লগইন করলে মেমরির আগের অনুমতি বহাল থাকে। কথোপকথন, টুলের ফলাফল এবং মেমরি থেকে পাওয়া তথ্য পরিষেবায় পাঠানো হয় বলে শুধু বিশ্বস্ত পরিষেবা ব্যবহার করুন।

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### টার্মিনাল ক্লায়েন্ট · দলের কর্মক্ষেত্র

TUI প্যাকেজ খুলে `valimart` বা `valimart.exe` ফাইলের ফোল্ডারটি `PATH`-এ যোগ করুন। প্রকল্পের ফোল্ডারে ক্লায়েন্ট চালিয়ে `/valimart` লিখুন। মূল পাতায় ঠিকানা দিতে `g`, লগইন করতে `l` ও তথ্য হালনাগাদ করতে `r` চাপুন।

~~~sh
valimart --version
valimart
~~~

### সংরক্ষিত নোট খোঁজা

একই অ্যাকাউন্ট ও পরিসরে মূল শব্দ বা সম্পূর্ণ `run` নম্বর দিয়ে খুঁজুন। অন্তর্নির্মিত পরিষেবা বিষয় তালিকার নিচে সাম্প্রতিক আটটি পর্যন্ত নোট দেখায়। `topics: 0` শুধু বিষয়ের সংখ্যা বোঝায়। সময়সীমা পেরিয়ে গেলে শুধু অনুসন্ধানটি আবার করুন।

## প্রতিষ্ঠানের গেটওয়ে

Node.js 24 ইনস্টল করুন। Windows প্যাকেজে Python আছে। Linux-এ Python 3.9 বা পরবর্তী সংস্করণ প্রয়োজন। বিশ্বস্ত কম্পিউটারে `start-local.cmd` বা `./start-local.sh` চালান। যিনি সবার আগে সেটআপ শেষ করেন তিনি প্রশাসক হন। তথ্যের ব্যাকআপ নিয়ে HTTPS কনফিগার করার পর `start-gateway.cmd` বা `./start-gateway.sh` চালান।

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## উন্নয়ন ও প্রকাশ

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| অংশ | কমান্ড |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [ডেস্কটপ অ্যাপ](packages/desktop) | `bun run dev:desktop` |
| [প্রতিষ্ঠানের গেটওয়ে](company/gateway) | `node company/gateway/server.mjs local` |

`main` শাখায় পণ্যের কোড বদলালে ক্লায়েন্ট ও গেটওয়ে একই `vX.Y.Z` ট্যাগে তৈরি হয়। আবার চালালেও সংস্করণ নম্বর একই থাকে। তথ্যের ফোল্ডার রেখে গেটওয়ে আলাদাভাবে আপডেট করুন।

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## লাইসেন্স

Valimart স্বাধীনভাবে [OpenCode](https://github.com/anomalyco/opencode) ভিত্তিক এই প্রকল্পের রক্ষণাবেক্ষণ করে। [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
