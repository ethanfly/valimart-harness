<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/"><img src="docs/intro/flower.svg" width="188" alt="Valimart"></a>
</p>
<h1 align="center">Valimart Harness 5.0</h1>
<p align="center">
  <a href="https://ethanfly.github.io/valimart-harness/">نظرة عامة</a> · <a href="https://github.com/ethanfly/valimart-harness/releases">التنزيلات</a> · <a href="company/gateway/README.md">بوابة الشركة</a> · <a href="https://github.com/ethanfly/valimart-harness/actions/workflows/valimart-production.yml">GitHub Actions</a>
</p>

<p align="center"><a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <strong>العربية</strong></p>

<details>
<summary>🌐 العربية · Languages</summary>

<a href="README.md">简体中文</a> · <a href="README.en.md">English</a> · <a href="README.zht.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.it.md">Italiano</a> · <a href="README.br.md">Português (Brasil)</a> · <a href="README.da.md">Dansk</a> · <a href="README.no.md">Norsk</a> · <a href="README.pl.md">Polski</a> · <a href="README.bs.md">Bosanski</a> · <a href="README.gr.md">Ελληνικά</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a> · <a href="README.tr.md">Türkçe</a> · <strong>العربية</strong> · <a href="README.bn.md">বাংলা</a> · <a href="README.th.md">ไทย</a> · <a href="README.vi.md">Tiếng Việt</a>

</details>

يجمع Valimart Harness مهام ZenTao ومحادثات المشاريع والمهارات المشتركة ونماذج الشركة في مساحة واحدة. إذا كانت البوابة تعمل بالفعل، يكفي تنزيل أحد التطبيقين. يتضمن كلاهما بيئة التشغيل.

## التنزيلات

| المنصة | تطبيق سطح المكتب · Rust / Rune | عميل الطرفية · TUI | بوابة الشركة · Node.js 24 |
| --- | --- | --- | --- |
| المكوّن | `Valimart-Harness-*` | `Valimart-TUI-*` | `Valimart-Gateway-*` |
| Windows x64 | EXE / ZIP | ZIP | ZIP · Python 3.13 |
| macOS 13+ · Apple Silicon | ZIP | TAR.GZ | — |
| Linux x64 | AppImage / TAR.ZST | TAR.GZ | TAR.GZ · Python 3.9+ |

تحقق من الملف باستخدام `SHA256SUMS.txt` للإصدار نفسه. برنامج تثبيت Windows غير موقّع، وتطبيق macOS موقّع محليًا دون توثيق من Apple. على Linux امنح ملف AppImage إذن التنفيذ أو فك الضغط وشغّل `./bin/valimart-harness`.

### تطبيق سطح المكتب

تأكد من عنوان البوابة المكتشف أو أدخل العنوان الذي أعطاك إياه المسؤول. سجّل الدخول بحساب العمل واختر المشروع والنموذج المتاح. يتطلب التحكم في التطبيقات المحلية على Windows إذنك. قد تُرسل لقطات الشاشة والنصوص المدخلة إلى النموذج.

من الإعدادات، افتح النماذج وأضف مزوّدًا. اجلب القائمة واختر النماذج التي ستستخدم مفتاح API واحدًا. أو اكتب `/valimart` في الطرفية واضغط `9` ثم `a`. أدخل عنوان URL الأساسي والبروتوكول ومعرّفات النماذج ومفتاح API عند الحاجة. اختر النموذج بالأمر `/models`. يعمل الاتصال المباشر دون تسجيل الدخول. بعد تسجيل الدخول تظل صلاحيات الذاكرة الحالية سارية. لا تستخدم إلا خدمات موثوقة لأنها تتلقى المحادثة ونتائج الأدوات والمعلومات المسترجعة من الذاكرة.

[Windows · Computer Use](specs/valimart-harness/25-computer-use.md) · [~/.config/valimart-harness/](specs/valimart-harness/20-gateway-manual-origin.md) · `.valimart-harness/`

### عميل الطرفية · مساحة عمل الفريق

فك ضغط حزمة TUI وأضف المجلد الذي يحتوي على `valimart` أو `valimart.exe` إلى `PATH`. شغّل العميل في مجلد المشروع واكتب `/valimart`. في صفحة النظرة العامة، اضغط على `g` لضبط العنوان و`l` لتسجيل الدخول و`r` للتحديث.

~~~sh
valimart --version
valimart
~~~

### البحث عن الملاحظات

ابحث بالكلمة المفتاحية أو بمعرّف `run` الكامل ضمن الحساب والنطاق نفسيهما. تعرض الخدمة المدمجة آخر ثماني ملاحظات نشطة أسفل فهرس المواضيع. يشير `topics: 0` إلى عدد المواضيع فقط. إذا انتهت مهلة البحث، أعد البحث وحده لتجنب تكرار الملاحظة.

## بوابة الشركة

ثبّت Node.js 24. تتضمن حزمة Windows لغة Python، ويتطلب Linux إصدار Python 3.9 أو أحدث. شغّل `start-local.cmd` أو `./start-local.sh` على جهاز موثوق. أول من يكمل الإعداد يصبح المسؤول. انسخ البيانات احتياطيًا واضبط HTTPS قبل تشغيل `start-gateway.cmd` أو `./start-gateway.sh`.

[http://127.0.0.1:8790/admin/](http://127.0.0.1:8790/admin/) · [GET /healthz](company/gateway/README.md) · `GET /readyz/memory` · `GET /readyz/models`

~~~sh
node company/gateway/server.mjs --version
~~~

## التطوير والإصدارات

[Bun 1.4.4](https://bun.sh/) · [Node.js 24](https://nodejs.org/) · [Rust 1.99.1](packages/desktop/rust-toolchain.toml)

~~~sh
bun install --frozen-lockfile
bun run check
~~~

| المكوّن | أمر التشغيل |
| --- | --- |
| [CLI / TUI](packages/cli) | `bun run dev` |
| [تطبيق سطح المكتب](packages/desktop) | `bun run dev:desktop` |
| [بوابة الشركة](company/gateway) | `node company/gateway/server.mjs local` |

تؤدي تغييرات شيفرة الإنتاج في `main` إلى إنشاء تطبيقات وبوابة تحمل الوسم نفسه `vX.Y.Z`. تحتفظ إعادة المحاولة برقم الإصدار. حدّث البوابة بشكل منفصل مع الاحتفاظ بمجلد البيانات.

[GitHub Releases](https://github.com/ethanfly/valimart-harness/releases) · [GitHub Pages](https://ethanfly.github.io/valimart-harness/) · [CI](.github/workflows/valimart-production.yml)

## الترخيص

تطوّر Valimart هذا المشروع بصورة مستقلة بالاعتماد على [OpenCode](https://github.com/anomalyco/opencode). [MIT](LICENSE) · [KRouter](company/upstream/krouter/LICENSE) · [Rust / Rune](packages/desktop/THIRD_PARTY_NOTICES.md)
