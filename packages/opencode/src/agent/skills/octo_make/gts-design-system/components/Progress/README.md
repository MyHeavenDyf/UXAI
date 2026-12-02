# 进度条 Progress

展示执行进度、当前状态和预期，用于上传下载、提交、安装等任务。

分组：反馈类。源规范：`组件规范/反馈类/进度条.md`。

## 怎么用

- 预计等待超过 1s 时提供进度或加载反馈；可确定进度时展示实际百分比。
- 线性进度条适合卡片、表格和列表中水平空间较充裕的区域；环形进度条适合集中展示。
- 支持全局或局部任务，尺寸匹配其所属容器。
- 按业务提供暂停、取消；失败时说明原因并提供适用的重试入口。
- 进度值、状态图标与完成结果保持同步。

## 不要

- 不要将失败或异常仍表现为正常进行中。
- 不要显示与实际任务无关的百分比。
- 不要在没有暂停或取消能力时展示相应操作。

## 结构

- 标题（可选）、进度轨道与填充、百分比（可选）、操作文字按钮（可选）、状态提示。

## 类型

- 线性进度条、环形进度条。

## 状态

- 未加载、加载中、加载完成、加载异常、加载失败。

## 视觉参数

- 标题、进度轨道与状态说明之间使用 8px 间距；操作按钮间距按 8px 配置。
- 未完成轨道使用 `color-fill`，进行中填充使用 `color-info`；成功、错误分别使用 `color-success`、`color-error`，失效使用 `color-none`；圆角：`radius-size-full`。

## 用到的 Token

`color-error` `color-fill` `color-info` `color-none` `color-success` `radius-size-full`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（线性进度条 · 未加载）：

```html
<div class="gts-st-none" style="width:280px"><div class="gts-row gts-small" style="justify-content:space-between;margin-bottom:8px"><span>等待上传</span><span class="gts-muted">0%</span></div><div style="height:6px;border-radius:var(--radius-size-full);background:var(--color-fill)"><div style="width:0%;height:100%;border-radius:var(--radius-size-full);background:var(--st)"></div></div></div>
```

其他类型与状态见 `snippets.html`：

- [线性进度条 · 加载中](snippets.html#variant-line--state-loading)
- [线性进度条 · 加载完成](snippets.html#variant-line--state-done)
- [线性进度条 · 加载异常](snippets.html#variant-line--state-abnormal)
- [线性进度条 · 加载失败](snippets.html#variant-line--state-failed)
- [环形进度条 · 未加载](snippets.html#variant-ring--state-idle)
- [环形进度条 · 加载中](snippets.html#variant-ring--state-loading)
- [环形进度条 · 加载完成](snippets.html#variant-ring--state-done)
- [环形进度条 · 加载异常](snippets.html#variant-ring--state-abnormal)
- [环形进度条 · 加载失败](snippets.html#variant-ring--state-failed)
