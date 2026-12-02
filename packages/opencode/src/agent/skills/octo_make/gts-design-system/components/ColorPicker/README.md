# 颜色选择器 ColorPicker

为业务对象选择颜色，支持色板、预设颜色和色值输入。

分组：录入类。源规范：`组件规范/录入类/颜色选择器.md`。

## 怎么用

- 按业务开放预设色、自定义颜色或渐变等能力。
- 面板选择与手动输入的色值保持同步，校验当前支持的格式。
- 支持透明度时，同时保存和呈现颜色及透明度。
- 提供确认操作时，确认后应用新颜色；清空与重置按各自含义处理。
- 用于业务对象配色；页面组件的界面颜色仍遵循 Design System Token。

## 不要

- 不要用业务颜色选择器随意替换页面组件的主题 Token。
- 不要忽略用户选择的透明度。
- 不要接受当前业务不支持的色值格式。
- 不要把透明色与未选择颜色混为一谈。

## 结构

- 颜色触发块、颜色面板、色值输入；可选透明度、预设色、当前／新颜色预览、清空和确认。

## 类型

- 基础颜色、带透明度、预设颜色；按业务扩展渐变与重置。

## 状态

- 空值、默认颜色、透明颜色、面板打开、确认完成。

## 视觉参数

- 面板圆角：`radius-size-medium`；投影：`shadow-3`。

## 用到的 Token

`radius-size-medium` `shadow-3`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（）：

```html
<div><span class="gts-cap">基础颜色 · 预设颜色 · 色值输入</span><div class="gts-col" style="gap:4px"><span class="gts-input" style="width:120px"><span style="width:18px;height:18px;border-radius:var(--radius-size-small);background:var(--brand-50)"></span><span class="gts-v">#0067D1</span></span><div class="gts-panel" style="padding:12px;width:260px;display:flex;flex-direction:column;gap:12px"><div style="height:110px;border-radius:var(--radius-size-normal);background:linear-gradient(to top,var(--gray-100),transparent),linear-gradient(to right,var(--gray-0),var(--brand-50))"></div><div style="height:8px;border-radius:var(--radius-size-full);background:linear-gradient(to right,var(--red-50),var(--yellow-50),var(--green-50),var(--cyan-50),var(--blue-50),var(--purple-50),var(--red-50))"></div><div class="gts-row gts-g8"><span style="width:20px;height:20px;border-radius:var(--radius-size-small);background:var(--brand-50)"></span><span style="width:20px;height:20px;border-radius:var(--radius-size-small);background:var(--red-50)"></span><span style="width:20px;height:20px;border-radius:var(--radius-size-small);background:var(--orange-50)"></span><span style="width:20px;height:20px;border-radius:var(--radius-size-small);background:var(--green-50)"></span><span style="width:20px;height:20px;border-radius:var(--radius-size-small);background:var(--cyan-50)"></span><span style="width:20px;height:20px;border-radius:var(--radius-size-small);background:var(--purple-50)"></span><span style="width:20px;height:20px;border-radius:var(--radius-size-small);background:var(--gray-90)"></span></div><div class="gts-row gts-g8" style="justify-content:flex-end"><button class="gts-btn gts-text">清空</button><button class="gts-btn gts-primary gts-sm">确定</button></div></div></div></div>
```
