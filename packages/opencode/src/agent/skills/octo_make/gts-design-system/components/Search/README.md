# 搜索框 Search

通过关键词检索全局或局部内容，可限定搜索范围。

分组：录入类。源规范：`组件规范/录入类/搜索框.md`。

## 怎么用

- 全局搜索与局部表格／列表搜索按作用范围布置，必要时明确显示搜索范围。
- 实时搜索用于可快速响应的场景；需要主动提交时提供搜索按钮或 Enter 触发。
- 输入后显示清除入口。
- 有分类范围时在前置区域提供相应单选或多选条件。
- 点击联想项直接呈现相应搜索结果；结果中的匹配关键词可高亮。
- 历史记录最多显示最近 10 条，支持单条删除和清空。
- 聚焦时可显示历史；输入并出现联想建议后，以建议列表替换历史列表。

## 不要

- 不要在响应缓慢的场景中无节制地逐字触发查询。
- 不要同时堆叠历史记录和联想列表。
- 不要让用户无法判断当前搜索范围。
- 不要把清除关键词与重置其他筛选条件混为一谈。

## 结构

- 搜索图标、输入区、占位提示、清除入口；可选搜索按钮、范围选择、联想建议与历史记录。

## 类型

- 基础搜索、带范围筛选搜索；实时搜索、主动搜索。

## 状态

- 默认、悬停、激活、已搜索、禁用；聚焦空值显示历史，输入后显示适用的建议。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（基础搜索 · 默认）：

```html
<span class="gts-input" style="width:280px"><span class="gts-ph">搜索实例名称</span><span class="gts-ic"><svg class="gts-i" viewBox="0 0 24 24"><path d="M11 5a6 6 0 1 0 0 12a6 6 0 1 0 0-12zM20 20l-4.5-4.5"></path></svg></span></span>
```

其他类型与状态见 `snippets.html`：

- [基础搜索 · 悬停](snippets.html#variant-basic--state-hover)
- [基础搜索 · 激活](snippets.html#variant-basic--state-active)
- [基础搜索 · 已搜索](snippets.html#variant-basic--state-searched)
- [基础搜索 · 禁用](snippets.html#variant-basic--state-disabled)
- [带范围筛选搜索 · 默认](snippets.html#variant-scoped--state-default)
- [带范围筛选搜索 · 悬停](snippets.html#variant-scoped--state-hover)
- [带范围筛选搜索 · 激活](snippets.html#variant-scoped--state-active)
- [带范围筛选搜索 · 已搜索](snippets.html#variant-scoped--state-searched)
- [带范围筛选搜索 · 禁用](snippets.html#variant-scoped--state-disabled)
