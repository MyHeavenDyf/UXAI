# 消息 Message

反馈用户主动操作的结果；需要系统级持续提醒时使用通知。

分组：反馈类。源规范：`组件规范/反馈类/消息.md`。

## 怎么用

- 全局消息出现在页面顶部居中，距顶部导航 20px，使用投影区分浮层。
- 无关闭图标时，自动消失时间不低于 3s；需要延长时，提示／成功建议 5s，警告／错误建议 10s。
- 有关闭图标时可配置超时消失并允许手动关闭，或仅手动关闭。
- 嵌入式消息仅作用于当前页面或内容区，出现时挤开其他内容，不自动消失，可手动关闭。
- 嵌入式消息不使用阴影；边框为系统高亮默认色、1px。
- 反馈文案明确说明操作结果；错误信息说明可采取的后续动作。

## 不要

- 不要让短暂消息承载必须持续查阅的关键信息。
- 不要给嵌入式消息添加浮层阴影或自动消失行为。
- 不要省略错误原因，只留下颜色或图标。

## 结构

- 状态图标、消息文字、可选关闭入口；复杂内容可按场景增加标题、说明或操作。

## 类型

- 全局消息、嵌入式消息。

## 状态

- 提示、成功、警告、错误；对应 `prompt`、`success`、`warning`、`urgent`。

## 视觉参数

- 左右内间距 16px、上下 8px、图标与文字间距 8px。
- 圆角：`radius-size-normal`；全局消息投影：`shadow-3`；嵌入式边框：`border-width-normal` + `color-brand`。
- 错误、告警、提醒、成功、信息、失效背景分别使用 `color-error-subtle`、`color-alert-subtle`、`color-warning-subtle`、`color-success-subtle`、`color-info-subtle`、`color-none-subtle`；对应图标分别使用 `color-error`、`color-alert`、`color-warning`、`color-success`、`color-info`、`color-none`；说明文字使用 `color-text-primary`。

## 用到的 Token

`border-width-normal` `color-alert` `color-alert-subtle` `color-brand` `color-error` `color-error-subtle` `color-info` `color-info-subtle` `color-none` `color-none-subtle` `color-success` `color-success-subtle` `color-text-primary` `color-warning` `color-warning-subtle` `radius-size-normal` `shadow-3`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（全局消息 · 提示）：

```html
<div class="gts-st-info" style="display:inline-flex;align-items:center;gap:8px;padding:8px 16px;border-radius:var(--radius-size-normal);background:var(--st-bg);box-shadow:var(--shadow-3);color:var(--color-text-primary)"><span class="gts-st-ic"><svg class="gts-i" viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 11v6M12 7.5v.5"></path></svg></span>配置已同步</div>
```

其他类型与状态见 `snippets.html`：

- [全局消息 · 成功](snippets.html#variant-global--state-success)
- [全局消息 · 警告](snippets.html#variant-global--state-warning)
- [全局消息 · 错误](snippets.html#variant-global--state-error)
- [嵌入式消息 · 提示](snippets.html#variant-embedded--state-info)
- [嵌入式消息 · 成功](snippets.html#variant-embedded--state-success)
- [嵌入式消息 · 警告](snippets.html#variant-embedded--state-warning)
- [嵌入式消息 · 错误](snippets.html#variant-embedded--state-error)
