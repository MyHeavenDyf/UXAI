# 日期选择器 DatePicker

选择或录入日期、月份、年份及日期范围。

分组：录入类。源规范：`组件规范/录入类/日期选择器.md`。

## 怎么用

- 支持面板选择和直接输入，输入格式与显示格式保持一致。
- 单箭头切换月份，双箭头切换年份；点击年月标题进入相应选择层级。
- 当天与选中日期使用不同标识。
- 带确认操作的面板在确认后提交并关闭；清空和取消按各自含义处理。
- 多选用于离散日期，范围选择用于连续起止区间。
- 快捷日期按业务配置，不将某个业务的快捷项固定为通用选项。
- 可规范化明确可识别的格式；无效日期提示修正。

## 不要

- 不要接受不存在的日期或将其静默改成其他日期。
- 不要混淆多选日期与连续日期范围。
- 不要在所有场景一律禁用未来日期。
- 不要混淆当天标记与选中状态。

## 结构

- 输入框、日历图标、年月切换区、日期面板；可选快捷项、多选、确认／清空／取消操作。

## 类型

- 单日期、日期范围、年份、月份、多日期、带快捷项、带底部操作。

## 状态

- 默认、悬停、面板打开、已选／已输入、禁用。

## 视觉参数

- 输入框圆角 `radius-size-normal`；面板圆角 `radius-size-medium`、投影 `shadow-3`。

## 用到的 Token

`radius-size-medium` `radius-size-normal` `shadow-3`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（单日期 · 默认）：

```html
<span class="gts-input" style="width:240px"><span class="gts-ph">请选择日期</span><span class="gts-ic"><svg class="gts-i" viewBox="0 0 24 24"><path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4"></path></svg></span></span>
```

其他类型与状态见 `snippets.html`：

- [单日期 · 悬停](snippets.html#variant-single--state-hover)
- [单日期 · 面板打开](snippets.html#variant-single--state-open)
- [单日期 · 已选／已输入](snippets.html#variant-single--state-filled)
- [单日期 · 禁用](snippets.html#variant-single--state-disabled)
- [日期范围 · 默认](snippets.html#variant-range--state-default)
- [日期范围 · 悬停](snippets.html#variant-range--state-hover)
- [日期范围 · 面板打开](snippets.html#variant-range--state-open)
- [日期范围 · 已选／已输入](snippets.html#variant-range--state-filled)
- [日期范围 · 禁用](snippets.html#variant-range--state-disabled)
