# 头像 Avatar

以图片、图标或字符识别用户、项目与资源对象。

分组：展示类。源规范：`组件规范/展示类/头像.md`。

## 怎么用

- 用户头像使用圆形；项目头像使用圆角矩形；资源头像使用圆形。
- 用户个人信息重点展示可用 64px，正文常规场景用 42px，小卡片或提示区用 36px。
- 首页项目卡片可用 56px；动态、评论等使用 42px；表格行和卡片列表使用 36px。
- 同类对象、同一层级使用一致的尺寸和形状。
- 图像等比适配容器，字符或图标保持居中。

## 不要

- 不要在同一类对象中混用圆形与矩形，造成对象类型误判。
- 不要拉伸图片。
- 不要在同层列表中随意改变头像尺寸。

## 结构

- 图像／图标／字符内容及形状容器。

## 类型

- 图片头像、图标头像、字符头像；用户、项目、资源头像。

## 视觉参数

- 尺寸：64、56、42、36px，按场景选择。
- 项目头像圆角：4px（`radius-size-normal`）。

## 用到的 Token

`radius-size-normal`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（字符头像）：

```html
<span class="gts-row gts-g16"><span style="width:24px;height:24px;border-radius:var(--radius-size-full);background:var(--brand-30);color:var(--color-text-inverse);display:flex;align-items:center;justify-content:center;font-size:12px">张</span><span style="width:32px;height:32px;border-radius:var(--radius-size-full);background:var(--brand-30);color:var(--color-text-inverse);display:flex;align-items:center;justify-content:center;font-size:12px">张</span><span style="width:40px;height:40px;border-radius:var(--radius-size-full);background:var(--brand-30);color:var(--color-text-inverse);display:flex;align-items:center;justify-content:center;font-size:13px">张</span></span>
```

其他类型与状态见 `snippets.html`：

- [图标头像](snippets.html#variant-icon)
