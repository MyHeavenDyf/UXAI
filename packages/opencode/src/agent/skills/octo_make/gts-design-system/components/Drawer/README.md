# 抽屉 Drawer

从视图边缘滑出辅助内容，承载详情、筛选、表单或继续钻取的信息。

分组：展示类。源规范：`组件规范/展示类/抽屉.md`。

## 怎么用

- 根据布局从侧边或底部展开。
- 模态抽屉用于无需频繁对照原页面的独立任务，遮罩阻止操作原页面，通过关闭入口退出。
- 非模态抽屉允许原页面与抽屉独立操作，可点击空白区域或关闭入口收起。
- 二级抽屉可承载进一步钻取，退出后回到上一级并继续原任务。
- 抽屉的模态方式和关闭方式在同类场景中保持一致。

## 不要

- 不要让模态遮罩下的页面仍能操作。
- 不要为需要同时操作原页面的非模态抽屉加阻断遮罩。
- 不要在关闭二级抽屉时丢失上一级任务状态。

## 结构

- 标题、内容区、关闭入口；可选底部操作区及模态遮罩。

## 类型

- 侧边抽屉、底部抽屉；模态、非模态；二级抽屉。

## 状态

- 关闭、展开；多层钻取时保留父级状态。

## 视觉参数

- 按出现方向选择 `shadow-4-top`、`shadow-4-bottom`、`shadow-4-left`、`shadow-4-right`。

## 用到的 Token

`shadow-4-bottom` `shadow-4-left` `shadow-4-right` `shadow-4-top`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（）：

```html
<div class="gts-pv-stretch"><div class="gts-grow"><span class="gts-cap">侧边抽屉 · 模态 · shadow-4-right</span><div style="position:relative;height:200px;background:var(--color-bg-mask);border-radius:var(--radius-size-normal);overflow:hidden"><div style="position:absolute;right:0;top:0;bottom:0;width:min(280px,70%);background:var(--color-bg-3);box-shadow:var(--shadow-4-right);display:flex;flex-direction:column"><div class="gts-row" style="justify-content:space-between;padding:16px 20px"><span class="gts-bold">实例详情</span><span style="color:var(--color-icon-secondary);display:flex"><svg class="gts-i" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"></path></svg></span></div><div style="flex:1;padding:0 20px" class="gts-muted">详情、筛选或表单内容</div><div class="gts-row gts-g8" style="justify-content:flex-end;padding:16px 20px"><button class="gts-btn gts-secondary">取消</button><button class="gts-btn gts-primary">确定</button></div></div></div></div></div>
```
