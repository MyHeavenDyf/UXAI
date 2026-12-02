# 记分卡 ScoreCard

在卡片中展示关键实时数值、单位及相对周期的变化趋势。

分组：反馈类。源规范：`组件规范/反馈类/记分卡.md`。

## 怎么用

- 基本形态纵向组织指标与趋势；横版形态将趋势放在数值旁。
- 趋势区分增加、持平、减少，同时显示对应变化量和比较周期。
- 主数值、单位和变化量需清晰区分；同组记分卡使用一致的指标口径。
- 趋势方向与业务好坏分开判断，颜色结合指标语义使用。

## 不要

- 不要省略理解数值所需的单位或比较周期。
- 不要只靠颜色区分增加与减少。
- 不要把上升一律解释为改善、下降一律解释为异常。

## 结构

- 指标标题、实时数值、数据单位、趋势符号与变化量、比较周期。

## 类型

- 基础记分卡、横版记分卡。

## 状态

- 数据增加、持平、减少；方向符号和变化量保持一致。

## 视觉参数

- 四周内间距 20px，标题与数值间距 8px，分割线两侧纵向间距各 16px，变化量与比较周期之间 20px。
- 圆角：`radius-size-medium`；投影：`shadow-1`。

## 用到的 Token

`radius-size-medium` `shadow-1`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（基础记分卡 · 数据增加）：

```html
<div style="width:240px;padding:20px;border-radius:var(--radius-size-medium);box-shadow:var(--shadow-1);background:var(--color-bg-2)"><div class="gts-muted" style="margin-bottom:8px">在线实例</div><div class="gts-bold" style="font-size:var(--font-size-big1);line-height:var(--font-line-height-big1)">1,284</div><div class="gts-sep" style="margin:16px 0"></div><div class="gts-row" style="gap:12px"><span style="color:var(--color-success)">↑ 12.5%</span><span class="gts-muted">较上周</span></div></div>
```

其他类型与状态见 `snippets.html`：

- [基础记分卡 · 持平](snippets.html#variant-basic--state-flat)
- [基础记分卡 · 减少](snippets.html#variant-basic--state-down)
- [横版记分卡 · 数据增加](snippets.html#variant-horizontal--state-up)
- [横版记分卡 · 持平](snippets.html#variant-horizontal--state-flat)
- [横版记分卡 · 减少](snippets.html#variant-horizontal--state-down)
