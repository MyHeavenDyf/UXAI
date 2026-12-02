# 开关 Switch

即时切换两个对立状态，如开启／关闭或两个明确的业务模式。

分组：录入类。源规范：`组件规范/录入类/开关.md`。

## 怎么用

- 只用于两个互斥状态，切换后立即给出结果反馈。
- 默认状态按业务设置；标签使用准确、正向表达，避免“不允许”等否定式措辞。
- 小尺寸用于表单，大尺寸可用于表格、列表中的独立控制。
- 可通过文字、图标或悬停说明辅助解释状态。
- A／B 模式不是开启／关闭时，使用与业务一致的文字和颜色。

## 不要

- 不要用开关表达三个及以上状态。
- 不要使用否定式标签让开关含义产生歧义。
- 不要切换后没有反馈。
- 不要把关闭状态表现为不可操作的禁用状态。

## 结构

- 开关轨道、滑块；可选状态文字、图标和说明标签。

## 类型

- 基础、带文字／图标、A／B 模式开关。

## 状态

- 关闭、开启、关闭禁用、开启禁用；A／B 模式分别保留正常与禁用状态。

## 视觉参数

- 轨道和滑块使用全圆角：`radius-size-full`。

## 用到的 Token

`radius-size-full`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（基础 · 关闭）：

```html
<span class="gts-sw"><i></i></span>
```

其他类型与状态见 `snippets.html`：

- [基础 · 禁用](snippets.html#variant-basic--state-disabled)
- [基础 · 开启](snippets.html#variant-basic--state-checked)
- [基础 · 开启 · 禁用](snippets.html#variant-basic--state-checked-disabled)
- [带文字 · 关闭](snippets.html#variant-text--state-default)
- [带文字 · 禁用](snippets.html#variant-text--state-disabled)
- [带文字 · 开启](snippets.html#variant-text--state-checked)
- [带文字 · 开启 · 禁用](snippets.html#variant-text--state-checked-disabled)
- [A／B 模式开关 · 关闭](snippets.html#variant-ab--state-default)
- [A／B 模式开关 · 禁用](snippets.html#variant-ab--state-disabled)
- [A／B 模式开关 · 开启](snippets.html#variant-ab--state-checked)
- [A／B 模式开关 · 开启 · 禁用](snippets.html#variant-ab--state-checked-disabled)
