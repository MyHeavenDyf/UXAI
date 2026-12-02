# 标签 Tags

标识属性、分类和状态，或承载可添加、选择、移除的轻量信息项。

分组：展示类。源规范：`组件规范/展示类/标签.md`。

## 怎么用

- 属性和分类使用信息标签；状态可使用圆点、浅底或实底形态。
- 需要动态录入时提供添加入口；仅在允许移除时显示删除图标。
- 可选择标签必须有清晰的选中反馈，静态信息标签保持展示形态。
- 同组标签保持统一的尺寸和语义颜色。

## 不要

- 不要用标签承担主要提交或执行命令。
- 不要将数量徽标与属性标签混用。
- 不要为只读信息显示可删除入口。
- 不要仅为装饰混用不同状态颜色。

## 结构

- 标签容器、文字；可选头像、图标、状态圆点、添加或移除入口。

## 类型

- 添加标签、文字／头像／图标信息标签、状态圆点标签、浅底标签、实底标签。

## 状态

- 默认、悬停、禁用、选中；按标签是否可交互提供对应状态。

## 视觉参数

- 高度：大 28px、默认 24px、小 20px。
- 圆角：`radius-size-normal`；错误、告警、提醒、成功、信息、失效的浅底状态依次使用 `color-error-subtle`、`color-alert-subtle`、`color-warning-subtle`、`color-success-subtle`、`color-info-subtle`、`color-none-subtle`。文字使用 `color-text-primary`，状态可同时通过对应功能图标表达。

## 用到的 Token

`color-alert-subtle` `color-error-subtle` `color-info-subtle` `color-none-subtle` `color-success-subtle` `color-text-primary` `color-warning-subtle` `radius-size-normal`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（浅底标签 · 默认）：

```html
<span class="gts-tg gts-light">生产环境<svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"></path></svg></span>
```

其他类型与状态见 `snippets.html`：

- [浅底标签 · 悬停](snippets.html#variant-light--state-hover)
- [浅底标签 · 选中](snippets.html#variant-light--state-selected)
- [浅底标签 · 禁用](snippets.html#variant-light--state-disabled)
- [实底标签 · 默认](snippets.html#variant-solid--state-default)
- [实底标签 · 悬停](snippets.html#variant-solid--state-hover)
- [实底标签 · 选中](snippets.html#variant-solid--state-selected)
- [实底标签 · 禁用](snippets.html#variant-solid--state-disabled)
- [状态圆点标签 · 默认](snippets.html#variant-dot--state-default)
- [状态圆点标签 · 悬停](snippets.html#variant-dot--state-hover)
- [状态圆点标签 · 选中](snippets.html#variant-dot--state-selected)
- [状态圆点标签 · 禁用](snippets.html#variant-dot--state-disabled)
- [添加标签 · 默认](snippets.html#variant-add--state-default)
- [添加标签 · 悬停](snippets.html#variant-add--state-hover)
- [添加标签 · 选中](snippets.html#variant-add--state-selected)
- [添加标签 · 禁用](snippets.html#variant-add--state-disabled)
