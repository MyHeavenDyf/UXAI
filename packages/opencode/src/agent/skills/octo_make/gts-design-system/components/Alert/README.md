# 警告 Alert

在页面或内容区域内持续呈现重要提示，用户仍可继续当前任务。

分组：反馈类。源规范：`组件规范/反馈类/警告.md`。

## 怎么用

- 作为页面内非浮层元素展示，不自动消失。
- 简单信息使用基础警告；需要详细解释时增加标题与辅助说明。
- 文字可居中，关闭入口可使用图标、文字或其他明确符号。
- 信息内容与受影响区域关联，关闭后不得造成必要上下文缺失。

## 不要

- 不要将页面内 Alert 配置成短暂自动消失的消息。
- 不要只用颜色表达警告或错误。
- 不要用大段无关说明淹没核心提示。

## 结构

- 状态图标、主提示文字、可选辅助说明、可选关闭图标或关闭文字。

## 类型

- 基础警告、居中警告、带辅助说明警告。

## 状态

- 提示 Information、成功 Success、警告 Warning、错误 Error。

## 视觉参数

- 四周内间距 16px，图标与文字间距 8px；圆角 `radius-size-normal`。
- 错误、告警、提醒、成功、信息、失效背景分别使用 `color-error-subtle`、`color-alert-subtle`、`color-warning-subtle`、`color-success-subtle`、`color-info-subtle`、`color-none-subtle`；对应图标分别使用 `color-error`、`color-alert`、`color-warning`、`color-success`、`color-info`、`color-none`；说明文字使用 `color-text-primary`。页面内形态不套用浮层投影。

## 用到的 Token

`color-alert` `color-alert-subtle` `color-error` `color-error-subtle` `color-info` `color-info-subtle` `color-none` `color-none-subtle` `color-success` `color-success-subtle` `color-text-primary` `color-warning` `color-warning-subtle` `radius-size-normal`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（基础警告 · 提示 Information）：

```html
<div style="width:420px"><div class="gts-st-info" style="display:flex;gap:8px;padding:16px;border-radius:var(--radius-size-normal);background:var(--st-bg)"><span class="gts-st-ic"><svg class="gts-i" viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 11v6M12 7.5v.5"></path></svg></span><div style="flex:1"><div>系统将于今晚 22:00 维护</div></div><span style="color:var(--color-icon-secondary);display:flex"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"></path></svg></span></div></div>
```

其他类型与状态见 `snippets.html`：

- [基础警告 · 成功 Success](snippets.html#variant-basic--state-success)
- [基础警告 · 警告 Warning](snippets.html#variant-basic--state-warning)
- [基础警告 · 错误 Error](snippets.html#variant-basic--state-error)
- [带辅助说明警告 · 提示 Information](snippets.html#variant-desc--state-info)
- [带辅助说明警告 · 成功 Success](snippets.html#variant-desc--state-success)
- [带辅助说明警告 · 警告 Warning](snippets.html#variant-desc--state-warning)
- [带辅助说明警告 · 错误 Error](snippets.html#variant-desc--state-error)
