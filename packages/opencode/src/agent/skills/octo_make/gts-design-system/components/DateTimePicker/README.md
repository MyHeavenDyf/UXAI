# 日期时间选择器 DateTimePicker

录入包含日期与时分秒的时间点或时间范围。

分组：录入类。源规范：`组件规范/录入类/日期时间选择器.md`。

## 怎么用

- 初始日期和时间可为空；选择日期后按项目配置补入当天起始时间或当前时间。
- 时间可通过面板选择，也可定位到对应时、分、秒位置直接编辑。
- 秒按业务决定是否显示与选择，不需要秒精度时隐藏秒项。
- 日期和时间共同组成有效值，确认后提交。
- 历史查询场景的结束时间不得晚于当前时间，未来日期／时段禁用，右侧面板可默认显示当前日期。
- 按时区的夏令时配置标识 DST，并禁用不可选时段。
- 范围选择保证起始时间不晚于结束时间。

## 不要

- 不要将所有场景的默认时间固定为同一个值。
- 不要在不支持秒精度的场景仍显示秒选择。
- 不要静默跳过或替换夏令时中的不可选时段。
- 不要提交起止顺序颠倒的范围。

## 结构

- 日期输入、时间输入、日期／时间面板；可选秒、当前时间快捷项和确认操作。

## 类型

- 日期时间点、日期时间范围；含秒、不含秒。

## 状态

- 空值、面板打开、部分已输入、确认完成、禁用日期／时段。

## 视觉参数

- 输入框圆角 `radius-size-normal`；面板圆角 `radius-size-medium`、投影 `shadow-3`。

## 用到的 Token

`radius-size-medium` `radius-size-normal` `shadow-3`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（）：

```html
<div><span class="gts-cap">日期时间点 · 含秒</span><div class="gts-col"><span class="gts-input gts-focus" style="width:260px"><span class="gts-v">2026-11-13 09:30:00</span><span class="gts-ic"><svg class="gts-i" viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 7v5l3 2"></path></svg></span></span><div class="gts-panel" style="display:flex;padding:8px;gap:8px;width:260px"><div class="gts-col" style="gap:0;flex:1"><div class="gts-item" style="padding:0 8px">08</div><div class="gts-item gts-sel" style="padding:0 8px">09</div><div class="gts-item" style="padding:0 8px">10</div></div><div class="gts-col" style="gap:0;flex:1"><div class="gts-item" style="padding:0 8px">29</div><div class="gts-item gts-sel" style="padding:0 8px">30</div><div class="gts-item" style="padding:0 8px">31</div></div><div class="gts-col" style="gap:0;flex:1"><div class="gts-item gts-sel" style="padding:0 8px">00</div><div class="gts-item" style="padding:0 8px">01</div><div class="gts-item" style="padding:0 8px">02</div></div></div><div class="gts-row gts-g8" style="width:260px;justify-content:space-between"><button class="gts-btn gts-text">此刻</button><button class="gts-btn gts-primary gts-sm">确定</button></div></div></div>
```
