# 加载 Loading

当整页或局部等待数据处理时，明确告知用户当前正在加载。

分组：反馈类。源规范：`组件规范/反馈类/加载.md`。

## 怎么用

- 整页数据加载使用一级加载；卡片刷新或组件联动使用二级加载。
- 提交、查询等操作使用按钮加载，加载期间该按钮不可重复点击。
- 表格或页签容器可使用进度加载：进度条过渡后显示加载图标，完成后显示完成反馈并消失。
- 加载指示归属于实际等待区域；完成后及时结束，失败时展示明确反馈。

## 不要

- 不要为局部更新遮盖整页并显示页面级加载。
- 不要在任务完成后继续显示加载动画。
- 不要将未知进度伪装为准确完成百分比。

## 结构

- 动态加载指示、可选加载文字；按钮形态嵌入触发按钮，进度形态嵌入容器。

## 类型

- 一级页面加载、二级局部加载、进度加载、按钮加载。

## 状态

- 加载中、完成、失败；按实际任务结果切换。

## 视觉参数

- 一级图标 60px，二级图标 30px，进度加载图标 24px，按钮加载图标 14px。
- 一级、二级图标与加载文字间距 8px。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（二级局部加载 · 加载中）：

```html
<div style="width:280px;height:120px;border-radius:var(--radius-size-medium);background:var(--color-fill);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px"><svg width="32" height="32" viewBox="0 0 24 24" style="flex:none"><circle cx="12" cy="12" r="9" fill="none" stroke="var(--color-fill)" stroke-width="2.5"></circle><path d="M12 3a9 9 0 0 1 9 9" fill="none" stroke="var(--color-brand)" stroke-width="2.5" stroke-linecap="round"></path></svg><span class="gts-muted">加载中…</span></div>
```

其他类型与状态见 `snippets.html`：

- [二级局部加载 · 完成](snippets.html#variant-local--state-done)
- [二级局部加载 · 失败](snippets.html#variant-local--state-failed)
- [按钮加载 · 加载中](snippets.html#variant-button--state-loading)
- [按钮加载 · 完成](snippets.html#variant-button--state-done)
- [按钮加载 · 失败](snippets.html#variant-button--state-failed)
