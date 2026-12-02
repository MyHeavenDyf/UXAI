# 树形 Tree

展示有父子关系的层级数据，支持逐层展开、选择和节点操作。

分组：展示类。源规范：`组件规范/展示类/树形.md`。

## 怎么用

- 同层节点保持一致的缩进与信息排列，父子关系由缩进和展开状态表达。
- 节点操作最多直接展示 3 个图标；超过时将“…”置于最右侧，点击展开更多操作。
- 搜索覆盖全部层级；命中顶层节点时可折叠呈现，命中深层节点时展开其全部父级，使结果可见。
- 层级超过 5 级且横向空间不足时，可拖动容器边缘调整宽度，或缩小层级缩进；极深层级可结合使用。
- 可调整宽度的边缘在悬停时显示拖动光标与高亮边界。

## 不要

- 不要用树展示没有层级关系的平铺数据。
- 不要在搜索命中后仍折叠其父级，导致结果不可见。
- 不要将超过 3 个节点操作图标全部平铺。
- 不要让深层缩进挤占全部节点文字空间。

## 结构

- 展开／收起箭头、节点名称；可选节点图标、复选框、引导线和操作区。

## 类型

- 带引导线、不带引导线。

## 状态

- 节点展开／收起、默认／悬停／选中；多选时增加未选、全选和半选状态。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（带引导线 · 默认）：

```html
<div class="gts-col" style="gap:0;width:240px"><div class="gts-item" style="padding:0 8px"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"></path></svg>华北</div><div class="gts-item" style="padding:0 8px 0 22px;border-left:var(--border-width-normal) solid var(--color-border-separator);margin-left:15px;"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"></path></svg>北京</div><div class="gts-item" style="padding:0 8px 0 22px;border-left:var(--border-width-normal) solid var(--color-border-separator);margin-left:15px;"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"></path></svg>天津</div><div class="gts-item" style="padding:0 8px"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"></path></svg>华东</div></div>
```

其他类型与状态见 `snippets.html`：

- [带引导线 · 悬停](snippets.html#variant-guide--state-hover)
- [带引导线 · 选中](snippets.html#variant-guide--state-selected)
- [不带引导线 · 默认](snippets.html#variant-noguide--state-default)
- [不带引导线 · 悬停](snippets.html#variant-noguide--state-hover)
- [不带引导线 · 选中](snippets.html#variant-noguide--state-selected)
