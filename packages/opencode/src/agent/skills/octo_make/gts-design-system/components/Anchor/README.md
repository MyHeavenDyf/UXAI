# 锚点导航 Anchor

在较长页面内定位内容模块，提示当前阅读位置。

分组：导航类。源规范：`组件规范/导航类/锚点导航.md`。

## 怎么用

- 页面超过一屏且已按模块划分时使用，点击后跳至本页对应位置。
- 需要进一步分类时使用多级锚点，建议不超过两级。
- 超长中英文标签省略显示，悬停提示完整内容，提示优先放在文字下方。
- 选中标签和对应竖线同步更新，保持导航与页面位置一致。

## 不要

- 不要用锚点承担跨页面主导航。
- 不要为短页面添加无意义的锚点栏。
- 不要让标签指向缺失或错误的内容模块。

## 结构

- 导航标签、未选中竖线、选中竖线；可包含一级与二级锚点。

## 状态

- 默认、悬停、按下、选中；当前模块需突出。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（默认）：

```html
<div class="gts-col" style="gap:0;border-left:2px solid var(--color-border-separator)"><span class="gts-row" style="height:28px;padding-left:12px;margin-left:-2px;border-left:2px solid var(--color-brand);color:var(--color-brand)">基本信息</span><span class="gts-row" style="height:28px;padding-left:12px;margin-left:-2px;border-left:2px solid transparent;color:inherit">网络配置</span><span class="gts-row" style="height:28px;padding-left:12px;margin-left:-2px;border-left:2px solid transparent;color:inherit">存储</span><span class="gts-row" style="height:28px;padding-left:12px;margin-left:-2px;border-left:2px solid transparent;color:inherit">标签</span></div>
```

其他类型与状态见 `snippets.html`：

- [悬停](snippets.html#state-hover)
- [按下](snippets.html#state-pressed)
- [选中](snippets.html#state-selected)
