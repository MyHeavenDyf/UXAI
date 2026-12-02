# 右键快捷菜单 PopUpMenu

在鼠标右键位置展示当前对象的上下文操作。

分组：反馈类。源规范：`组件规范/反馈类/右键快捷菜单.md`。

## 怎么用

- 在右键触发位置附近展开，操作内容对应当前对象。
- 可按业务关系使用分割线分组。
- 子菜单在对应父菜单项右侧展开，两级面板无需顶部对齐。
- 支持多层菜单；重要操作尽量保持可直接查找。
- 存在快捷键时，在对应菜单项旁展示实际可用的快捷方式。

## 不要

- 不要让右键菜单出现与当前对象无关的命令。
- 不要将子菜单统一贴齐主菜单顶部而丢失父项关联。
- 不要展示实际上不可用的快捷键。

## 结构

- 菜单面板、操作文字、可选图标、分组分割线、子菜单箭头及快捷键提示。

## 类型

- 普通菜单、分组菜单、多层菜单、带快捷键菜单。

## 状态

- 默认、悬停、选中；有子菜单的项目显示展开方向。

## 视觉参数

- 圆角：`radius-size-medium`；投影：`shadow-3`；分组分割线沿用 Divider 二级分割线。

## 用到的 Token

`radius-size-medium` `shadow-3`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（普通菜单 · 默认）：

```html
<div class="gts-panel"><div class="gts-item">复制</div><div class="gts-item">刷新</div><div class="gts-item">设置</div><div class="gts-item">删除</div></div>
```

其他类型与状态见 `snippets.html`：

- [普通菜单 · 悬停](snippets.html#variant-plain--state-hover)
- [普通菜单 · 选中](snippets.html#variant-plain--state-selected)
- [带快捷键菜单 · 默认](snippets.html#variant-keys--state-default)
- [带快捷键菜单 · 悬停](snippets.html#variant-keys--state-hover)
- [带快捷键菜单 · 选中](snippets.html#variant-keys--state-selected)
