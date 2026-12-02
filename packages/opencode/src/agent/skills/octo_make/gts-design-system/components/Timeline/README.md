# 时间轴 Timeline

按时间顺序展示事件、处理记录或流程状态。

分组：展示类。源规范：`组件规范/展示类/时间轴.md`。

## 怎么用

- 按明确的时间顺序排列，并保持时间格式一致。
- 内容可位于节点左侧或右侧，同组保持统一的阅读顺序。
- 成功／完成使用 `color-success`，错误使用 `color-error`，告警使用 `color-alert`，提醒使用 `color-warning`，进行中使用 `color-info`，未完成／失效使用 `color-none`；禁用图标使用 `color-icon-disabled`。
- 当前节点与普通节点区分，状态文字与颜色同步。
- 时间、状态和事件说明分层呈现。

## 不要

- 不要将无时间关系的内容拼成时间轴。
- 不要只用颜色表达事件状态。
- 不要在同一时间轴中无说明地切换时间顺序或日期格式。

## 结构

- 连接线、节点、时间信息、标题／说明；可选状态、当前节点强调和缩略图。

## 状态

- 默认、成功、失败、进行中、禁用；可强调当前节点。

## 视觉参数

- 节点直径 12px，节点与内容间距 12px。
- 日期与时间间距 4px，时间与状态间距 16px，时间行与说明间距 4px，事件间纵向间距 12px。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（默认）：

```html
<div class="gts-col" style="gap:16px"><div style="display:flex;gap:12px"><span style="width:10px;height:10px;margin-top:6px;border-radius:var(--radius-size-full);background:var(--color-brand);flex:none"></span><div><div class="gts-small gts-muted">11-13 10:20</div><div style="">部署新版本</div></div></div><div style="display:flex;gap:12px"><span style="width:10px;height:10px;margin-top:6px;border-radius:var(--radius-size-full);background:var(--color-border);flex:none"></span><div><div class="gts-small gts-muted">11-12 09:00</div><div style="">创建实例</div></div></div></div>
```

其他类型与状态见 `snippets.html`：

- [成功](snippets.html#state-success)
- [失败](snippets.html#state-failed)
- [进行中](snippets.html#state-doing)
- [禁用](snippets.html#state-disabled)
