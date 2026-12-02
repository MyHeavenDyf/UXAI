# 级联选择器 Dropdown

逐级选择具有父子关系的数据项，支持单选或多选。

分组：录入类。源规范：`组件规范/录入类/级联选择器.md`。

## 怎么用

- 父级展开对应子级，保留层级路径，选择结果能识别其归属。
- 单选与多选按业务选择；父级包含部分已选子项时明确显示半选状态。
- 空间充裕时多选结果全部显示并换行；空间不足时显示数量，悬停查看完整结果。
- 表单标签较长或涉及多语言时采用标签在上、控件在下的布局；横向空间充足时可左右排列。
- 面板与触发框保持关联，子面板随对应父项展开。

## 不要

- 不要用级联选择器承载命令操作；命令列表使用下拉菜单。
- 不要隐藏选择结果的层级归属。
- 不要只显示省略号而无法查看完整已选内容。

## 结构

- 选择框、级联面板、父级展开箭头、子级列表；多选时增加复选框、已选标签或数量。

## 类型

- 单选级联、多选级联。

## 状态

- 默认、悬停、展开、选中、禁用；多选父级可半选。

## 视觉参数

- 输入框高度 32px，左右内容间距 12px；输入框与面板间距 4px。
- 输入框圆角 `radius-size-normal`；面板圆角 `radius-size-medium`、投影 `shadow-3`。

## 用到的 Token

`radius-size-medium` `radius-size-normal` `shadow-3`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（默认）：

```html
<span class="gts-input" style="width:280px"><span class="gts-ph">请选择可用区</span><span class="gts-ic"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"></path></svg></span></span>
```

其他类型与状态见 `snippets.html`：

- [悬停](snippets.html#state-hover)
- [展开](snippets.html#state-open)
- [选中](snippets.html#state-selected)
- [禁用](snippets.html#state-disabled)
