# 折叠面板 Collapse

按标题组织可展开的内容，减少非当前内容对页面空间的占用。

分组：展示类。源规范：`组件规范/展示类/折叠面板.md`。

## 怎么用

- 普通折叠面板允许多项同时展开；手风琴模式只展开一项。
- 标题保持简短，并能独立说明折叠内容。
- 内容区可包含文字、表格或表单。
- 标题操作区与展开入口区分，执行独立操作时不额外触发折叠。
- 折叠只改变可见性，保留当前已录入内容。

## 不要

- 不要在同一组中混用普通展开与手风琴行为。
- 不要因收起面板丢失表单输入。
- 不要让标题区的独立按钮同时触发展开或收起。

## 结构

- 展开箭头、标题、内容区；可选图标、操作区、分割线或填充背景。

## 类型

- 分割线型、填充型；普通、手风琴。

## 状态

- 展开、收起；展开箭头方向与内容可见状态同步。

## 视觉参数

- 标题行高 32px；容器左右内间距 16px，箭头与相邻图标间距 8px。
- 普通容器背景使用 `color-bg-5`；悬停反馈使用 `color-hover`，分割线使用 `color-border-separator-subtle`。带独立底色的填充型需确认相应参数，不将悬停叠加色常驻为底色。

## 用到的 Token

`color-bg-5` `color-border-separator-subtle` `color-hover`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（分割线型 · 展开）：

```html
<div style="width:360px"><div style="height:32px;padding:0 16px;display:flex;align-items:center;gap:8px;"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"></path></svg><span class="gts-bold">基本信息</span></div><div style="padding:8px 16px 12px 38px" class="gts-muted">实例 ID、名称、所属区域等信息。</div><div class="gts-sep gts-subtle"></div><div style="height:32px;padding:0 16px;display:flex;align-items:center;gap:8px;"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"></path></svg><span class="gts-bold">网络配置</span></div></div>
```

其他类型与状态见 `snippets.html`：

- [分割线型 · 收起](snippets.html#variant-line--state-collapsed)
- [填充型 · 展开](snippets.html#variant-fill--state-expanded)
- [填充型 · 收起](snippets.html#variant-fill--state-collapsed)
