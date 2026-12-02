# 侧边栏导航 SideNavigation

用于层级较多、模块切换频繁的管理应用，支持展开与收起以适配信息密度。

分组：导航类。源规范：`组件规范/导航类/侧边栏导航.md`。

## 怎么用

- 单层导航点击即跳转，可与单层顶部导航配合，作为二级页面导航。
- 平铺式侧边导航最多承载两级页面导航。
- 一级菜单数量较多时，以业务分组和分割线辅助查找。
- 侧栏收起后保留图标与子菜单入口；展开／收起不得丢失当前选中位置。
- 当前二级菜单、一级菜单展开状态和悬停反馈需区分。

## 不要

- 不要将两级导航无限扩展为深层树。
- 不要为了排版制造无业务含义的分组。
- 不要在侧栏收起后丢失子菜单或当前项的识别入口。

## 结构

- 一级菜单、二级菜单、可选菜单图标、子菜单展开指示、侧栏展开／收起按钮；可增加分组分割线。

## 类型

- 展开／收起侧栏、单层导航、平铺式两级导航、分割线分组导航。

## 状态

- 默认、悬停、菜单展开、二级菜单选中、侧栏展开／收起。

## 视觉参数

- 左侧导航使用 `shadow-2-left`，右侧导航使用 `shadow-2-right`；选中背景按 `color-select` 映射。

## 用到的 Token

`color-select` `shadow-2-left` `shadow-2-right`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（展开侧栏 · 默认）：

```html
<div class="gts-col" style="gap:4px;width:200px;padding:8px;background:var(--color-bg-2);box-shadow:var(--shadow-1)"><span class="gts-nv"><svg class="gts-i" viewBox="0 0 24 24"><path d="M4 11l8-7 8 7v9H4z"></path></svg>总览</span><span class="gts-nv"><svg class="gts-i" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"></path></svg>资源管理<span style="margin-left:auto;display:flex"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"></path></svg></span></span><span class="gts-nv"><svg class="gts-i" viewBox="0 0 24 24"><path d="M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3"></path></svg>设置</span></div>
```

其他类型与状态见 `snippets.html`：

- [展开侧栏 · 悬停](snippets.html#variant-expanded--state-hover)
- [展开侧栏 · 菜单展开](snippets.html#variant-expanded--state-expanded)
- [展开侧栏 · 二级菜单选中](snippets.html#variant-expanded--state-subsel)
- [收起侧栏 · 默认](snippets.html#variant-collapsed--state-default)
- [收起侧栏 · 悬停](snippets.html#variant-collapsed--state-hover)
