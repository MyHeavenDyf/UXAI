# 轮播 Carousel

在有限区域内依次展示同类图片或文字内容。

分组：展示类。源规范：`组件规范/展示类/轮播.md`。

## 怎么用

- 仅有一条内容时不显示轮播指示器。
- 圆点式通过进度环表达自动切换；进度环 3s 从 0 到 100% 后切换至下一项。
- 线段式当前指示线随进度逐渐加深，区分等待与当前项。
- 指示器可位于图片底部或标题下方，与内容保持稳定的位置关系。
- 指示器按背景对比度使用 `color-icon-inverse` 或 `color-icon-primary`，选中反馈使用本包已定义的状态色；不从图片取色覆盖 UI Token。

## 不要

- 不要为单条内容显示无效的轮播控件。
- 不要让指示项与当前内容不一致。
- 不要让指示器融入背景而无法辨认。
- 不要把主题无关的信息混在同一轮播中。

## 结构

- 内容展示区、当前位置指示器及切换进度。

## 类型

- 圆点式、线段式。

## 状态

- 等待、当前播放、切换过渡。

## 视觉参数

- 圆点式：等待点直径 4px，当前点直径 6px，进度环直径 14px，指示点间距 20px。
- 线段式指示线宽 80px。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（）：

```html
<div class="gts-grow"><span class="gts-cap">圆点式</span><div style="height:120px;border-radius:var(--radius-size-normal);background:linear-gradient(115deg,var(--brand-50),var(--brand-40));color:var(--color-text-inverse);display:flex;flex-direction:column;justify-content:space-between;padding:16px 20px"><span class="gts-bold">新版本发布</span><span class="gts-row" style="gap:20px;justify-content:center;align-items:center"><span style="width:14px;height:14px;border-radius:var(--radius-size-full);border:2px solid var(--gray-0);display:flex;align-items:center;justify-content:center"><i style="width:6px;height:6px;border-radius:var(--radius-size-full);background:var(--gray-0)"></i></span><i style="width:4px;height:4px;border-radius:var(--radius-size-full);background:var(--gray-0)"></i><i style="width:4px;height:4px;border-radius:var(--radius-size-full);background:var(--gray-0)"></i></span></div></div>
<div><span class="gts-cap">线段式 · 指示线宽 80px</span><div class="gts-row gts-g8"><i style="width:80px;height:2px;background:var(--color-brand)"></i><i style="width:80px;height:2px;background:var(--color-fill-disabled)"></i><i style="width:80px;height:2px;background:var(--color-fill-disabled)"></i></div></div>
```
