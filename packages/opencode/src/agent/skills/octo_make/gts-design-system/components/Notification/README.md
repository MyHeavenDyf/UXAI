# 通知 Notification

呈现系统级通知、异步结果或需要用户关注的结果提醒，支持较完整的标题与说明。

分组：反馈类。源规范：`组件规范/反馈类/通知.md`。

## 怎么用

- 浮于页面内容之上，可出现在视图区四角；通常使用右上角。
- 距顶部导航和视图区边缘均为 20px。
- 多条通知纵向排列，最多同时显示 3 条，最新通知位于顶部。
- 自动关闭不少于 3s；提示／成功延长时建议 5s，警告／错误建议 10s。
- 自动关闭通知也可手动关闭；不自动关闭时保留关闭图标。
- 根据是否需要持续关注选择消失策略，避免通知挡住关键操作。

## 不要

- 不要同时显示超过 3 条通知。
- 不要把通知放在内容中间遮挡当前任务。
- 不要让不自动消失的通知缺少关闭入口。

## 结构

- 状态图标、标题、说明文字、关闭入口。

## 状态

- 提示、成功、警告、错误；分别匹配状态图标、背景与语义 Token。

## 视觉参数

- 外部边距：`space-size-20`；容器内间距 16px、图标与文字及标题与说明间距 8px。
- 圆角：`radius-size-normal`；投影：`shadow-3`；错误、告警、提醒、成功、信息、失效背景分别使用 `color-error-subtle`、`color-alert-subtle`、`color-warning-subtle`、`color-success-subtle`、`color-info-subtle`、`color-none-subtle`；对应图标分别使用 `color-error`、`color-alert`、`color-warning`、`color-success`、`color-info`、`color-none`；说明文字使用 `color-text-primary`。

## 用到的 Token

`color-alert` `color-alert-subtle` `color-error` `color-error-subtle` `color-info` `color-info-subtle` `color-none` `color-none-subtle` `color-success` `color-success-subtle` `color-text-primary` `color-warning` `color-warning-subtle` `radius-size-normal` `shadow-3` `space-size-20`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（提示）：

```html
<div class="gts-st-info" style="width:300px;max-width:100%;display:flex;gap:8px;padding:16px;border-radius:var(--radius-size-normal);background:var(--st-bg);box-shadow:var(--shadow-3)"><span class="gts-st-ic"><svg class="gts-i" viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 11v6M12 7.5v.5"></path></svg></span><div style="flex:1"><div class="gts-bold">版本更新</div><div style="margin-top:8px">点击查看详情。</div></div><span style="color:var(--color-icon-secondary);display:flex"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"></path></svg></span></div>
```

其他类型与状态见 `snippets.html`：

- [成功](snippets.html#state-success)
- [警告](snippets.html#state-warning)
- [错误](snippets.html#state-error)
