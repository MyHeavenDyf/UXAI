# 面包屑 Breadcrumbs

说明当前页面在系统中的层级位置，并支持返回上级页面。

分组：导航类。源规范：`组件规范/导航类/面包屑.md`。

## 怎么用

- 放在页面顶部靠左、背景层上方；存在贯通侧栏或结构树时，放在右侧内容区顶部，随内容区一起移动。
- 从系统上层依次展示至当前页；除当前节点外，其余节点可点击跳转。
- 除最后一级外，节点最大宽度 160px，省略号包含在该宽度内；悬停展示完整名称。
- 超过 3 级且宽度不足以显示最后一级时，可折叠中间项；超过 6 级时，可将第 2 个至倒数第 2 个节点收纳为“…” 。
- 悬停折叠入口展示隐藏节点，选择节点后跳转对应页面。

## 不要

- 不要用面包屑替代主导航。
- 不要隐藏当前页位置或打乱父子层级顺序。
- 不要截断节点后取消查看完整名称的路径。

## 结构

- 上级节点、`/` 分隔符、当前节点；可选下拉菜单或中间节点折叠入口。

## 状态

- 上级节点支持默认、悬停、按下；当前页明确标识，不作为重复跳转入口。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（默认）：

```html
<div class="gts-row gts-g8"><span class="gts-lk" style="color:var(--color-text-secondary)">云服务器</span><span class="gts-muted" style="display:flex"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"></path></svg></span><span class="gts-muted">实例列表</span><span class="gts-muted" style="display:flex"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"></path></svg></span><span>web-01</span></div>
```

其他类型与状态见 `snippets.html`：

- [悬停](snippets.html#state-hover)
- [按下](snippets.html#state-pressed)
