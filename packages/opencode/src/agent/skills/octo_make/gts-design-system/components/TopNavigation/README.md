# 顶部导航 TopNavigation

置于系统最顶层，提供全局模块导航、定位及公共工具入口。

分组：导航类。源规范：`组件规范/导航类/顶部导航.md`。

## 怎么用

- 控制台各页面保持顶部导航的位置与结构一致。
- 支持菜单靠左或居中布局，同一产品保持一致。
- 一级菜单中文建议不超过 8 字、英文不超过 20 字符。
- 一级菜单默认间距 80px；菜单较多时可在 40–80px 范围调整。
- 用户信息入口点击后展开菜单；当前模块需明确标识。

## 不要

- 不要用过长一级菜单挤压用户区和公共操作区。
- 不要随页面切换任意改变菜单布局。
- 不要让当前选中状态与悬停状态混淆。

## 结构

- 产品 LOGO 和名称、一级菜单、页面级公共操作、用户信息；可按业务配置搜索与切换入口。

## 状态

- 默认、悬停、选中、禁用；禁用菜单不触发导航。

## 视觉参数

- 菜单间距使用 `space-size-40` 至 `space-size-80` 的适用档位；图标、标识及操作区按组件结构对齐。

## 用到的 Token

`space-size-40` `space-size-80`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（默认）：

```html
<div class="gts-row gts-g4" style="height:48px;padding:0 16px;background:var(--color-bg-2);box-shadow:var(--shadow-1);width:520px;flex-wrap:nowrap"><b style="margin-right:24px">控制台</b><span class="gts-nv gts-on" style="">总览</span><span class="gts-nv" style="">资源</span><span class="gts-nv" style="">监控</span><span class="gts-nv" style="">费用</span></div>
```

其他类型与状态见 `snippets.html`：

- [悬停](snippets.html#state-hover)
- [选中](snippets.html#state-selected)
- [禁用](snippets.html#state-disabled)
