# 工作状态花瓣指示器

## 范围与所有者

`ChatLoading` 是进行中提示的唯一展示者；上层传入的 `loading` 是运行状态的唯一事实。
不新增运行状态、计时器、品牌图片或侧边栏改动。

## 产品规则

- “工作中”前复用既有 `ZCodeAppLogo` 惠利玛花瓣组件，不再展示 Z 点阵或球体变形。
- 仅 `loading=true`、提示实际挂载时旋转；停止或完成后遵循既有语义卸载提示，不留下旋转图标，也不改变终态摘要。
- 使用既有 `animate-spin` 工具类；`prefers-reduced-motion: reduce` 时用 `motion-reduce:animate-none` 禁止旋转。
- 图标是装饰，沿用 `alt=""`、`aria-hidden=true`，不增加 live region 或重复朗读；保留原提示的 status、名称、工作中文案及耗时。
- 保留 16px 图标槽与现有排版；花瓣使用品牌组件的深浅主题处理。

## 验收

使用 `node packages/desktop/test/huilima-working-indicator-smoke.mjs` 启动临时 Vite + Chrome，直接渲染真实组件、国际化 Provider 与生产样式；不构建或改写桌面产物。

1. 工作时花瓣图片加载成功，无旧点阵 SVG；真实 CSS 动画为 spin，变换矩阵随时间变化。
2. 切换 stopped / done 后提示与动画消失；重新运行恢复花瓣旋转。
3. 运行时切换 reduced-motion，动画即时停用；恢复 no-preference 后重启。
4. 检查中文、英文，深浅主题及桌面/手机宽度，无横向溢出；只有原有一个 status，装饰图标没有可访问名称。
5. 保留工作耗时的递增和原有状态文字。

现有布局回归 `packages/desktop/test/e2e/conversation-session/history/conversation-session-chat-loading-live-tail.test.ts` 同步使用花瓣选择器，继续校验旋转时中心对齐和原有间距。完整桌面 WDIO 由统一构建后的协调验收执行。
