# 选择器 Select

从下拉列表中选择一个或多个数据项，适合选项较多的场景。

分组：录入类。源规范：`组件规范/录入类/选择器.md`。

## 怎么用

- 选项超过 7 项时优先使用选择器；少量多选项优先使用复选框或标签。
- 单选默认值按业务设置，需要明确确认时不预选；多选通常不设默认值。
- 未选择时使用清晰的占位提示。
- 多选空间充裕时展示全部标签并自适应换行；空间不足时限制行数，显示省略或“+N”，悬停查看完整内容。
- 已选标签可单独移除。
- 全选项置于列表首行；分组标题不可选，组内选项保持合理顺序。
- 选项较多时提供搜索，按业务采用主动或自动搜索。
- 行内筛选或视图切换可使用下拉按钮形态。

## 不要

- 不要将分组标题作为可选数据。
- 不要把命令操作混入数据选择列表。
- 不要隐藏已选项又不提供数量或完整查看方式。
- 不要预选需要用户明确同意的事项。

## 结构

- 触发框、下拉箭头、选项面板；可选分组、搜索、复选框、全选、已选标签与移除入口。

## 类型

- 单选、多选、分组、搜索、下拉按钮形态。

## 状态

- 未选、展开、选中、再次展开保留选择、禁用。

## 视觉参数

- 触发框圆角 `radius-size-normal`；面板圆角 `radius-size-medium`、投影 `shadow-3`。

## 用到的 Token

`radius-size-medium` `radius-size-normal` `shadow-3`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（单选 · 未选）：

```html
<span class="gts-input"><span class="gts-ph">请选择区域</span><span class="gts-ic"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"></path></svg></span></span>
```

其他类型与状态见 `snippets.html`：

- [单选 · 展开](snippets.html#variant-single--state-open)
- [单选 · 选中](snippets.html#variant-single--state-selected)
- [单选 · 再次展开保留选择](snippets.html#variant-single--state-reopen)
- [单选 · 禁用](snippets.html#variant-single--state-disabled)
- [多选 · 选中](snippets.html#variant-multi--state-selected)
- [多选 · 再次展开保留选择](snippets.html#variant-multi--state-reopen)
- [多选 · 禁用](snippets.html#variant-multi--state-disabled)
