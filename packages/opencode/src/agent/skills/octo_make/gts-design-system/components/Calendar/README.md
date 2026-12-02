# 日历 Calendar

以日期网格展示每日数据、事项或日程。

分组：展示类。源规范：`组件规范/展示类/日历.md`。

## 怎么用

- 默认显示当前月份。
- 通过年月控件切换显示范围，星期表头与日期排列保持一致。
- 当天、选中日期和不可选日期清晰区分，非当前月份日期使用弱化样式。
- 双击日期可添加待办事项。
- 单元格中的内容与具体日期对应；容器空间不足时保留日期和关键事项的可读性。

## 不要

- 不要用日历展示替代仅用于录入日期的日期选择器。
- 不要混淆当天与选中日期。
- 不要让事项脱离所属日期。
- 不要将日期单元格压缩到低于 50px 高。

## 结构

- 年月标题、年月切换控件、星期表头、日期单元格、当天标识及事项内容。

## 状态

- 默认、悬停、当天、选中、禁用。

## 视觉参数

- 日期单元格最小高度 50px。
- 卡片式容器标题与内容间距 20px。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（默认）：

```html
<div class="gts-panel" style="padding:12px;width:auto"><div class="gts-row" style="justify-content:space-between;margin-bottom:8px"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"></path></svg><b>2026 年 11 月</b><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"></path></svg></div><div style="display:grid;grid-template-columns:repeat(7,32px);gap:2px"><span class="gts-day gts-small gts-muted">日</span><span class="gts-day gts-small gts-muted">一</span><span class="gts-day gts-small gts-muted">二</span><span class="gts-day gts-small gts-muted">三</span><span class="gts-day gts-small gts-muted">四</span><span class="gts-day gts-small gts-muted">五</span><span class="gts-day gts-small gts-muted">六</span><span class="gts-day">8</span><span class="gts-day">9</span><span class="gts-day">10</span><span class="gts-day">11</span><span class="gts-day">12</span><span class="gts-day">13</span><span class="gts-day">14</span><span class="gts-day">15</span><span class="gts-day">16</span><span class="gts-day">17</span><span class="gts-day">18</span><span class="gts-day">19</span><span class="gts-day">20</span><span class="gts-day">21</span></div></div>
```

其他类型与状态见 `snippets.html`：

- [悬停](snippets.html#state-hover)
- [当天](snippets.html#state-today)
- [选中](snippets.html#state-selected)
- [禁用](snippets.html#state-disabled)
