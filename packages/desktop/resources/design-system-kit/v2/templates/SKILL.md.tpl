---
name: {{{dirName}}}
description: {{{skillDescription}}}
version: {{{version}}}
---

# {{{name}}}

{{{intro}}}本包只管“长什么样”，交付物是 **HTML 原型**。

下文的“本包”指加载本 Skill 时给出的 Skill directory（绝对路径），文件路径都相对于它。

## 第一步：先判断用户这句话要做什么

本 Skill 可能因为用户选中了设计系统而被自动加载。被加载不代表这句话要生成页面，先判断，再决定读多少：

{{{intentRules}}}

## 读取顺序（只在生成或修改时，按需读，不要一次全读）

1. `README.md`：风格、颜色角色、字号层级、布局、内容状态与 Do/Don't。每次生成前读。
{{#hasPatterns}}2. `patterns/index.md`：按页面类型选骨架，骨架是整页起点。
{{/hasPatterns}}3. `components/index.md`：挑出这次要用的组件。
4. 只打开选中组件的 `components/<英文名>/README.md`，复制里面的代码片段；其他类型与状态到同目录 `snippets.html` 里按 `id` 找对应 section，不要通读。
5. 需要查某个 Token 时，搜 `tokens/tokens.md`，不要通读。

## 生成步骤

本 Skill 对产物有明确约束：**用 write 工具写文件，不用 `<artifact>` 输出 HTML 全文**，这样才能跑自检。

1. 判断页面类型（列表、表单、详情、总览、弹窗……）和主要任务，列出要用的组件。
2. 准备样式：把本包的 `tokens/tokens.css` 和 `components/{{{cssFile}}}` 复制到产物目录（前端注入的 `[Artifact Folder]`）下的 `{{{assetDir}}}/` 子目录。**每次生成前先看 `<Artifact Folder>/{{{assetDir}}}/tokens.css` 的第一行**：和 `{{{stamp}}}` 完全相同才跳过；文件不存在或版本不同（设计系统发布了新版本），就用下面的命令重新复制、覆盖旧文件。这个会话里已有的页面引用的是同一份文件，会一起换成新版本的样式：
   ```bash
   mkdir -p "<Artifact Folder>/{{{assetDir}}}" && cp "<本包>/tokens/tokens.css" "<本包>/components/{{{cssFile}}}" "<Artifact Folder>/{{{assetDir}}}/"
   ```
{{#hasTemplates}}3. 从骨架起步：用 `cp` 把 `patterns/<骨架>/template.html` 复制到 `<Artifact Folder>/<kebab-case 名称>.html`（骨架较大，**不要读完再重写**），然后把 `<head>` 里两行样式改成下面两行，`<body>` 保留 `class="{{{rootClass}}}"`。只编辑 `<!-- ===== 内容区开始 … -->` 到 `<!-- ===== 内容区结束 ===== -->` 之间，用 edit 按段替换，不要整页重写。
{{/hasTemplates}}{{#noTemplates}}3. 从骨架模板起步（有对应页面类型时，复制 `patterns/<骨架>/template.html`），页面 `<head>` 引入下面两行，根元素加 `class="{{{rootClass}}}"`。
{{/noTemplates}}   ```html
   <link rel="stylesheet" href="{{{assetDir}}}/tokens.css">
   <link rel="stylesheet" href="{{{assetDir}}}/{{{cssFile}}}">
   ```
{{#prefixMode}}4. 组件优先用片段原样拼装，只改文字、数据和数量；片段不够时用 `{{{cssFile}}}` 已有类组合。
{{/prefixMode}}{{#tailwindMode}}4. 组件用片段原样拼装：类名是源组件库的 Tailwind 类，**整串复制，不改写、不拆分、不拼接**；片段里的 `style="…"` 尺寸是组件几何，一并保留。只改文字、数据和数量。
{{/tailwindMode}}5. 页面自己的 CSS 只做布局（宽度、栅格、对齐），写在页面 `<style>` 里，私有类用 `page-` 前缀。颜色、圆角、阴影、字号、行高、间距一律写 `var(--token)`；找不到合适 Token 时选最接近的语义 Token，并在页面末尾注释里说明。
6. 用真实感的业务数据（中文、带单位、数量合理），包括状态：空、加载、失败按 README 的「内容状态」处理。
{{{dataRules}}}
7. 用 write 写到 `<Artifact Folder>/<kebab-case 名称>.html`；修改已有页面时用 edit 改 `[Existing artifacts in this session]` 里的文件。
8. 按下面「交付前自查与补全」逐条检查页面，发现缺的直接补上。
9. 自检：`node "<本包>/scripts/check.mjs" "<页面绝对路径>"`，按报告修到 0 个错误。运行环境没有 node 时跳过这步，在回复里说明“未自检”。
10. 回复：先用 2-4 句话说明做了什么和关键设计决策；第 8 步补了东西的，再用一句话说明补了哪些（例如「设计系统的按钮没有定义悬停效果，页面里按统一做法补上了」），方便设计师以后正式加进设计系统。最后用 `<artifact type="text/link">页面路径</artifact>` 返回文件路径。

## 交付前自查与补全

设计系统的数据可能有遗漏（某些组件没定义悬停效果、组件放进容器后文字被带成别的颜色）。页面写完后按下面几点自查，发现问题**在页面 `<style>` 里补上**，不改本包的文件。补的样式集中写在一处，开头加注释 `/* 页面补充：设计系统未定义 */`；只能用 Token 和 `currentColor`，不写颜色字面量。

1. **能点的都要有反馈**：按钮、链接、选项、页签、分页、菜单项等能点的元素，先查设计系统有没有给它定义悬停效果：`grep -c "<类名>[^{]*:hover" "<本包>/components/{{{cssFile}}}"`，结果是 0 就是没定义。没定义的按下面的**固定做法**补，不要自己设计别的样子（禁用的元素不加）：
   ```css
   /* 页面补充：设计系统未定义 */
   <选择器>:not(:disabled):hover{box-shadow:inset 0 0 0 999px color-mix(in srgb, currentColor 8%, transparent)}
   <选择器>:not(:disabled):active{box-shadow:inset 0 0 0 999px color-mix(in srgb, currentColor 14%, transparent)}
   <选择器>:focus-visible{outline:2px solid var(<README 颜色角色里的聚焦色或品牌主色 Token>);outline-offset:2px}
   ```
   文字链接（没有背景、只有文字的）悬停改为加下划线：`<选择器>:hover{text-decoration:underline}`。
2. **文字颜色要对**：组件放进对话框、抽屉、卡片、表格等容器后，选项文字（单选、复选、开关的标签）、输入内容、正文应该是 README 颜色角色里的主文字色。容器把它们带成了次要文字色的，给这一块补上主文字色 Token。
3. **片段别拼丢**：拼组件时，片段里自带的类名和 `style="…"` 不要删；已经删了的，从片段重新复制。
4. **补了什么要说**：按第 10 步在回复里说明。设计系统本身已经有的效果不要重复补，也不要改写。

## 交互（用户要求时才做）

{{#prefixMode}}- 设计系统定义了悬停、按下效果的组件，样式文件已经自带（真实的 `:hover` / `:active`），不用写；没定义的按「交付前自查与补全」第 1 条补。
{{/prefixMode}}- 页签切换、下拉展开、步骤条前进、菜单选中这类交互，用户要求时再加：在页面里写一小段 `<script>`。
- **只切换类名，不写新样式**（「交付前自查与补全」里的补充除外）：切换后的样子必须是设计系统里已有的。打开该组件的 `components/<英文名>/snippets.html`，对比同一组件不同状态（如默认 / 选中 / 展开）的片段，多出来的类名就是要切换的类。不要在脚本里改颜色、边框等行内样式。
- 不同状态的片段只差在行内样式、找不到可切换的类时，整段替换成对应状态的片段 HTML，不要自己写样式。

## 不能做的事

- 不要写任何十六进制、rgb/hsl 颜色字面量，不要用 Token 以外的颜色（`currentColor` 和基于它的 `color-mix` 可以用）。
{{#prefixMode}}- 不要发明 `{{{prefix}}}` 前缀的新类名（自检会报错）；页面私有类用别的前缀，如 `page-`。
- 不要在页面里手写 `{{{prefix}}}hover` / `{{{prefix}}}focus` / `{{{prefix}}}active`，这三个是给预览定格用的。
{{/prefixMode}}{{#tailwindMode}}- **不要新写 Tailwind 工具类**（如 `p-[18px]`、`bg-blue-500`）：页面没有 Tailwind 编译，只有 `{{{cssFile}}}` 里已有的类会生效，自检会报错。需要新样式就写 `page-` 私有类。
- 不要手画 `<svg>` 图标：图标从片段和骨架里复制。不要给自己的元素加 `data-{{{short}}}-source`。
{{/tailwindMode}}{{{extraRules}}}
- 不要引入其他 UI 框架（Element、Ant、Tailwind CDN 等）的样式。
- 不要用渐变、玻璃拟态、发光、营销页式大图来“提升质感”。
- 不要读 `examples/` 以外的成品页面去照抄；`examples/` 只在不确定整体效果时参考。
