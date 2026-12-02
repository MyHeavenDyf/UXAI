# 徽标 Badge

依附图标、头像或文字，提示数量或需要关注的状态。

分组：展示类。源规范：`组件规范/展示类/徽标.md`。

## 怎么用

- 需要表达具体数量时使用数字徽标，只需提示关注时使用圆点。
- 错误或需要重点关注的异常使用 `color-error`；普通信息使用 `color-info`；成功、告警和提醒分别使用 `color-success`、`color-alert`、`color-warning`。不按装饰偏好选色。
- 角标通常位于对象右上方；紧凑布局可内收，避免与相邻内容冲突。
- 文字旁圆点可置于前后，但同类场景保持一致。
- 徽标与对应对象保持直接视觉关联。

## 不要

- 不要脱离锚点单独放置徽标。
- 不要用数量徽标代替完整的状态标签。
- 不要仅为装饰随机更换徽标颜色。
- 不要让角标覆盖对象的关键识别信息。

## 结构

- 锚点对象、数字标记或圆点标记。

## 类型

- 数字徽标、圆点徽标；常规、紧凑布局。

## 视觉参数

- 文字与数字徽标间距 8px；文字与圆点间距常规 8px、紧凑 4px。
- 数字标记使用胶囊圆角：`radius-size-full`。

## 用到的 Token

`radius-size-full`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（数字徽标）：

```html
<span style="position:relative;display:inline-flex;width:32px;height:32px;border-radius:var(--radius-size-normal);background:var(--color-fill);align-items:center;justify-content:center;color:var(--color-icon-secondary)"><svg class="gts-i" viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20h4"></path></svg><span style="position:absolute;top:-6px;right:-10px;min-width:16px;height:16px;padding:0 4px;border-radius:var(--radius-size-full);background:var(--color-error);color:var(--color-text-inverse);font-size:var(--font-size-small);line-height:16px;text-align:center">12</span></span>
```

其他类型与状态见 `snippets.html`：

- [圆点徽标](snippets.html#variant-dot)
