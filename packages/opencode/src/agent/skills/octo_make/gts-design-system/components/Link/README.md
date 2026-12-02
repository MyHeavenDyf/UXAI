# 文字链接 Link

通过可点击文字跳转到相关页面或资源。

分组：通用类。源规范：`组件规范/通用类/文字链接.md`。

## 怎么用

- 独立链接默认不带下划线，悬停时出现下划线。
- 内嵌链接与句子或段落一起使用，默认带下划线。
- 字号与上下文保持一致，文字需说明目的地并与上下文关联。

## 不要

- 不要将内嵌链接脱离上下文单独堆放。
- 不要通过放大或缩小字号突出段落内链接。
- 不要把无跳转行为的普通文字伪装为链接。

## 结构

- 链接文字、可选图标、按类型配置的下划线。

## 类型

- 独立链接、内嵌链接；两者均可按需配图标。

## 状态

- 默认、悬停、点击、禁用、已访问；禁用时不触发跳转。

## 视觉参数

- 交互文字按状态使用 `color-brand`、`color-brand-hover`、`color-brand-active`、`color-brand-disabled`；已访问样式按组件配置使用，不另造状态色。

## 用到的 Token

`color-brand` `color-brand-active` `color-brand-disabled` `color-brand-hover`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（独立链接 · 默认）：

```html
<span class="gts-lk">查看帮助文档<svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"></path></svg></span>
```

其他类型与状态见 `snippets.html`：

- [独立链接 · 悬停](snippets.html#variant-standalone--state-hover)
- [独立链接 · 点击](snippets.html#variant-standalone--state-pressed)
- [独立链接 · 禁用](snippets.html#variant-standalone--state-disabled)
- [独立链接 · 已访问](snippets.html#variant-standalone--state-visited)
- [内嵌链接 · 默认](snippets.html#variant-inline--state-default)
- [内嵌链接 · 悬停](snippets.html#variant-inline--state-hover)
- [内嵌链接 · 点击](snippets.html#variant-inline--state-pressed)
- [内嵌链接 · 禁用](snippets.html#variant-inline--state-disabled)
- [内嵌链接 · 已访问](snippets.html#variant-inline--state-visited)
