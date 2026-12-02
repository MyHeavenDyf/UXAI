# 回到顶部 BackTop

让用户快速返回长页面顶部。

分组：导航类。源规范：`组件规范/导航类/回到顶部.md`。

## 怎么用

- 一般固定在页面右下角，距右边缘 20px。
- 可替换图标或文本，并按组件配置调整圆角。
- 点击后返回该页面顶部，入口避免遮挡页面操作。

## 不要

- 不要将返回顶部入口指向其他页面。
- 不要遮挡主要操作或重要内容。
- 不要使用无法表达向上返回含义的图标或文字。

## 结构

- 悬浮容器和向上图标或文字标签。

## 状态

- 正常、悬停、按下。

## 视觉参数

- 右侧间距：`space-size-20`；默认圆角：`radius-size-full`；投影：`shadow-3`。

## 用到的 Token

`radius-size-full` `shadow-3` `space-size-20`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（正常）：

```html
<span style="width:40px;height:40px;border-radius:var(--radius-size-full);background:var(--color-brand);color:var(--color-text-inverse);display:flex;align-items:center;justify-content:center;box-shadow:var(--shadow-3)"><svg class="gts-i" viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"></path></svg></span>
```

其他类型与状态见 `snippets.html`：

- [悬停](snippets.html#state-hover)
- [按下](snippets.html#state-pressed)
