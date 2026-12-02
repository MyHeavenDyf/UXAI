# 列表 List

连续展示结构相同的一组数据，适合按条目浏览信息或执行条目操作。

分组：展示类。源规范：`组件规范/展示类/列表.md`。

## 怎么用

- 同一列表的条目保持相同的信息结构与对齐方式。
- 仅含名称及一项辅助信息时使用单行列表，辅助信息通常位于右侧。
- 包含多项信息、缩略图或操作时使用双行列表，将补充内容置于名称下方。
- 标签和按钮与所属条目保持明确关联，双行列表可将其放在右侧。
- 优先突出名称，辅助信息保持次级层级。

## 不要

- 不要把信息密度不同的条目随意混排。
- 不要把多项辅助信息和操作挤入单行。
- 不要让右侧操作与相邻条目混淆。

## 结构

- 等宽条目、主名称；可选前置图标／图片、辅助信息、标签及操作按钮。

## 类型

- 单行文字、单行图标、双行图标、双行标签、双行按钮列表。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（）：

```html
<div class="gts-grow"><span class="gts-cap">双行图标 · 双行按钮列表</span><div class="gts-col" style="gap:0"><div class="gts-row" style="padding:10px 0;flex-wrap:nowrap"><span style="width:36px;height:36px;border-radius:var(--radius-size-normal);background:var(--color-fill);color:var(--color-icon-secondary);display:flex;align-items:center;justify-content:center"><svg class="gts-i" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"></path></svg></span><span style="flex:1;min-width:0"><div>实例 web-01</div><div class="gts-small gts-muted">运行中 · 4 核 8 GB</div></span><button class="gts-btn gts-secondary gts-sm">详情</button></div><div class="gts-sep gts-subtle"></div><div class="gts-row" style="padding:10px 0;flex-wrap:nowrap"><span style="width:36px;height:36px;border-radius:var(--radius-size-normal);background:var(--color-fill);color:var(--color-icon-secondary);display:flex;align-items:center;justify-content:center"><svg class="gts-i" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"></path></svg></span><span style="flex:1;min-width:0"><div>实例 db-02</div><div class="gts-small gts-muted">已停止 · 8 核 16 GB</div></span><button class="gts-btn gts-secondary gts-sm">详情</button></div><div class="gts-sep gts-subtle"></div><div class="gts-row" style="padding:10px 0;flex-wrap:nowrap"><span style="width:36px;height:36px;border-radius:var(--radius-size-normal);background:var(--color-fill);color:var(--color-icon-secondary);display:flex;align-items:center;justify-content:center"><svg class="gts-i" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"></path></svg></span><span style="flex:1;min-width:0"><div>实例 cache-03</div><div class="gts-small gts-muted">运行中 · 2 核 4 GB</div></span><button class="gts-btn gts-secondary gts-sm">详情</button></div></div></div>
```
