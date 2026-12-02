# 表格 Table

按行列组织可比较的结构化数据，支持查询、选择和数据操作。

分组：展示类。源规范：`组件规范/展示类/表格.md`。

## 怎么用

- 新增、导入等全局操作放在表格操作区；批量操作作用于已选行；单行操作与对应行对齐。
- 操作区可包含搜索、筛选、视图切换、设置与已选信息；仅含按钮时可与标题同行。
- 重要操作置于操作组最右侧，溢出操作收纳到下拉菜单。
- 支持展开筛选条件，并显示已应用的筛选状态；排序和列筛选入口与所属表头关联。
- 单选用行选中状态，多选使用复选框并明确已选范围。
- 复杂表头可使用多级分组；层级数据可展开树形行；共享内容可合并单元格。
- 数值列可在底部汇总，汇总范围和计量单位保持一致。
- 单元格可包含链接、标签、图标、日期、头像和进度等内容，列内排列保持一致。

## 不要

- 不要让批量操作作用范围不明确。
- 不要将无共同语义的单元格合并。
- 不要让行操作与其他行产生归属歧义。
- 不要汇总不同单位或不同统计口径的数值。
- 不要在应用筛选后隐藏全部筛选提示。

## 结构

- 表头、数据行、单元格；可选操作区、筛选区、行操作、汇总行及分页器。

## 类型

- 基础表格、斑马纹表格、混合内容表格；多级表头、树形行、合并单元格。

## 状态

- 默认、行悬停、行选中；排序、筛选与多选状态保持可见。

## 视觉参数

- 操作区、表格与分页器之间间距 16px；常规单元格正文使用 `font-size-normal` 与 `font-line-height-normal`（14px／22px）。
- 斑马纹：`color-table-zebra`；表头：`color-table-header`；普通表尾沿用容器背景 `color-bg-5`。
- 行悬停：`color-hover`，替换整行背景，不再次叠加于斑马纹。
- 行选中：`color-select`。

## 用到的 Token

`color-bg-5` `color-hover` `color-select` `color-table-header` `color-table-zebra` `font-line-height-normal` `font-size-normal`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（基础表格 · 默认）：

```html
<div style="width:480px"><div style="display:grid;grid-template-columns:40px 1.2fr 1fr 1fr;background:var(--color-table-header)"><span style="padding:5px 12px;white-space:nowrap"><span class="gts-check"></span></span><span class="gts-bold" style="padding:5px 12px;white-space:nowrap">名称</span><span class="gts-bold" style="padding:5px 12px;white-space:nowrap">状态</span><span class="gts-bold" style="padding:5px 12px;white-space:nowrap">规格</span></div><div style="display:grid;grid-template-columns:40px 1.2fr 1fr 1fr;background:transparent;border-bottom:var(--border-width-normal) solid var(--color-border-separator-subtle)"><span style="padding:5px 12px;white-space:nowrap"><span class="gts-check"></span></span><span style="padding:5px 12px;white-space:nowrap">web-01</span><span style="padding:5px 12px;white-space:nowrap" class="gts-row gts-g4"><span class="gts-dot" style="background:var(--color-success)"></span>运行中</span><span style="padding:5px 12px;white-space:nowrap">4 核 8 GB</span></div><div style="display:grid;grid-template-columns:40px 1.2fr 1fr 1fr;background:transparent;border-bottom:var(--border-width-normal) solid var(--color-border-separator-subtle)"><span style="padding:5px 12px;white-space:nowrap"><span class="gts-check"></span></span><span style="padding:5px 12px;white-space:nowrap">db-02</span><span style="padding:5px 12px;white-space:nowrap" class="gts-row gts-g4"><span class="gts-dot" style="background:var(--color-none)"></span>已停止</span><span style="padding:5px 12px;white-space:nowrap">8 核 16 GB</span></div><div style="display:grid;grid-template-columns:40px 1.2fr 1fr 1fr;background:transparent;border-bottom:var(--border-width-normal) solid var(--color-border-separator-subtle)"><span style="padding:5px 12px;white-space:nowrap"><span class="gts-check"></span></span><span style="padding:5px 12px;white-space:nowrap">cache-03</span><span style="padding:5px 12px;white-space:nowrap" class="gts-row gts-g4"><span class="gts-dot" style="background:var(--color-success)"></span>运行中</span><span style="padding:5px 12px;white-space:nowrap">2 核 4 GB</span></div></div>
```

其他类型与状态见 `snippets.html`：

- [基础表格 · 行悬停](snippets.html#variant-basic--state-hover)
- [基础表格 · 行选中](snippets.html#variant-basic--state-selected)
- [斑马纹表格 · 默认](snippets.html#variant-zebra--state-default)
