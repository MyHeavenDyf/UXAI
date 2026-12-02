# 步骤条 Steps

引导用户完成多个步骤组成的任务，并显示当前位置、完成情况及错误。

分组：导航类。源规范：`组件规范/导航类/步骤条.md`。

## 怎么用

- 默认使用点状步骤条；需要更强方向和流程指引时使用箭头型。
- 可使用横向、纵向、标题描述居中或带辅助描述的布局。
- 用户完成当前页并成功进入下一步后，该节点标为已完成。
- 同时只能有一个当前步骤；未开始的步骤与已完成步骤明确区分。
- 步骤页面存在错误时，相应节点显示错误提示；支持按任务规则点击节点查看进度。

## 不要

- 不要同时标记多个当前步骤。
- 不要在校验未通过或跳转失败时显示已完成。
- 不要将无顺序关系的分类内容放入步骤条。

## 结构

- 步骤节点、序号或状态图标、步骤标题、连接线；可增加描述文字。

## 类型

- 基本步骤条、含状态步骤条、带描述步骤条、居中步骤条、竖式步骤条、箭头型步骤条。

## 状态

- 已完成、进行中、未开始、步骤异常；当前节点需持续可识别。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（基本步骤条 · 进行中）：

```html
<div class="gts-row gts-g8" style="flex-wrap:nowrap"><span class="gts-row gts-g8" style="flex-wrap:nowrap"><span style="width:24px;height:24px;border-radius:var(--radius-size-full);border:var(--border-width-normal) solid var(--color-brand);background:none;color:var(--color-brand);display:flex;align-items:center;justify-content:center;flex:none"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"></path></svg></span><span style="">填写信息</span></span><span style="width:60px;height:1px;background:var(--color-brand)"></span><span class="gts-row gts-g8" style="flex-wrap:nowrap"><span style="width:24px;height:24px;border-radius:var(--radius-size-full);border:var(--border-width-normal) solid var(--color-brand);background:var(--color-brand);color:var(--color-text-inverse);display:flex;align-items:center;justify-content:center;flex:none">2</span><span style="font-weight:var(--font-weight-bold)">确认配置</span></span><span style="width:60px;height:1px;background:var(--color-border)"></span><span class="gts-row gts-g8" style="flex-wrap:nowrap"><span style="width:24px;height:24px;border-radius:var(--radius-size-full);border:var(--border-width-normal) solid var(--color-border);background:none;color:var(--color-text-secondary);display:flex;align-items:center;justify-content:center;flex:none">3</span><span style="color:var(--color-text-secondary)">完成</span></span></div>
```

其他类型与状态见 `snippets.html`：

- [基本步骤条 · 已完成](snippets.html#variant-basic--state-done)
- [基本步骤条 · 未开始](snippets.html#variant-basic--state-todo)
- [基本步骤条 · 步骤异常](snippets.html#variant-basic--state-error)
- [竖式步骤条 · 进行中](snippets.html#variant-vertical--state-doing)
- [竖式步骤条 · 已完成](snippets.html#variant-vertical--state-done)
- [竖式步骤条 · 未开始](snippets.html#variant-vertical--state-todo)
- [竖式步骤条 · 步骤异常](snippets.html#variant-vertical--state-error)
