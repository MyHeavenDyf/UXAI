---
name: {{dirName}}
description: {{skillDescription}}
version: {{version}}
---

# {{name}}

{{intro}}本包只管“长什么样”，交付物是 **HTML 原型**。

下文的“本包”指加载本 Skill 时给出的 Skill directory（绝对路径），文件路径都相对于它。

## 第一步：先判断用户这句话要做什么

本 Skill 可能因为用户选中了设计系统而被自动加载。被加载不代表这句话要生成页面，先判断，再决定读多少：

- **闲聊、问候、与界面无关**（Hi、谢谢、帮我写周报）：直接回答，不读本包任何文件，忽略下文。
- **询问规范**（{{askExamples}}）：读 `README.md`，需要时搜 `tokens/tokens.md` 或打开对应组件的 `components/<英文名>/README.md`。只用文字回答，不生成页面。
- **生成或修改界面**（{{makeExamples}}）：按下面的读取顺序和生成步骤做。
- **上一轮在生成或修改原型，这一轮是简短修改**（换颜色、加一列、改文案、加一个弹窗）：也按“修改界面”处理，改已有文件。
- **专项任务**：本包不处理。`OCTO_DESIGN_SYSTEM.json` 的 `workflows` 里登记了对应的源 Skill 时，用 skill 工具加载那个 Skill：
{{sourceSkills}}
  - 没有登记、或 skill 工具找不到登记的 Skill 时，告诉用户当前不支持（或需要先安装），不要用本包硬做。
- **拿不准**：按“询问规范”处理，并用一句话问用户是否要生成页面。

## 读取顺序（只在生成或修改时，按需读，不要一次全读）

1. `README.md`：风格、颜色角色、字号层级、布局、内容状态与 Do/Don't。每次生成前读。
{{#hasPatterns}}2. `patterns/index.md`：按页面类型选骨架，骨架是整页起点。
{{/hasPatterns}}3. `components/index.md`：挑出这次要用的组件。
4. 只打开选中组件的 `components/<英文名>/README.md`，复制里面的代码片段；其他类型与状态到同目录 `snippets.html` 里按 `id` 找对应 section，不要通读。
5. 需要查某个 Token 时，搜 `tokens/tokens.md`，不要通读。

## 生成步骤

本 Skill 对产物有明确约束：**用 write 工具写文件，不用 `<artifact>` 输出 HTML 全文**，这样才能跑自检。

1. 判断页面类型（列表、表单、详情、总览、弹窗……）和主要任务，列出要用的组件。
2. 准备样式：把本包的 `tokens/tokens.css` 和 `components/{{cssFile}}` 复制到产物目录（前端注入的 `[Artifact Folder]`）下的 `{{assetDir}}/` 子目录，同一会话已复制过就跳过：
   ```bash
   mkdir -p "<Artifact Folder>/{{assetDir}}" && cp "<本包>/tokens/tokens.css" "<本包>/components/{{cssFile}}" "<Artifact Folder>/{{assetDir}}/"
   ```
{{#hasTemplates}}3. 从骨架起步：用 `cp` 把 `patterns/<骨架>/template.html` 复制到 `<Artifact Folder>/<kebab-case 名称>.html`（骨架较大，**不要读完再重写**），然后把 `<head>` 里两行样式改成下面两行，`<body>` 保留 `class="{{rootClass}}"`。只编辑 `<!-- ===== 内容区开始 … -->` 到 `<!-- ===== 内容区结束 ===== -->` 之间，用 edit 按段替换，不要整页重写。
{{/hasTemplates}}{{#noTemplates}}3. 从骨架模板起步（有对应页面类型时，复制 `patterns/<骨架>/template.html`），页面 `<head>` 引入下面两行，根元素加 `class="{{rootClass}}"`。
{{/noTemplates}}   ```html
   <link rel="stylesheet" href="{{assetDir}}/tokens.css">
   <link rel="stylesheet" href="{{assetDir}}/{{cssFile}}">
   ```
{{#prefixMode}}4. 组件优先用片段原样拼装，只改文字、数据和数量；片段不够时用 `{{cssFile}}` 已有类组合。
{{/prefixMode}}{{#tailwindMode}}4. 组件用片段原样拼装：类名是源组件库的 Tailwind 类，**整串复制，不改写、不拆分、不拼接**；片段里的 `style="…"` 尺寸是组件几何，一并保留。只改文字、数据和数量。
{{/tailwindMode}}5. 页面自己的 CSS 只做布局（宽度、栅格、对齐），写在页面 `<style>` 里，私有类用 `page-` 前缀。颜色、圆角、阴影、字号、行高、间距一律写 `var(--token)`；找不到合适 Token 时选最接近的语义 Token，并在页面末尾注释里说明。
6. 用真实感的业务数据（中文、带单位、数量合理），包括状态：空、加载、失败按 README 的「内容状态」处理。
{{dataRules}}
7. 用 write 写到 `<Artifact Folder>/<kebab-case 名称>.html`；修改已有页面时用 edit 改 `[Existing artifacts in this session]` 里的文件。
8. 自检：`node "<本包>/scripts/check.mjs" "<页面绝对路径>"`，按报告修到 0 个错误。运行环境没有 node 时跳过这步，在回复里说明“未自检”。
9. 回复：先用 2-4 句话说明做了什么和关键设计决策，再用 `<artifact type="text/link">页面路径</artifact>` 返回文件路径。

## 不能做的事

- 不要写任何十六进制、rgb/hsl 颜色字面量，不要用 Token 以外的颜色。
{{#prefixMode}}- 不要发明 `{{prefix}}` 前缀的新类名（自检会报错）；页面私有类用别的前缀，如 `page-`。
- 不要在页面里手写 `{{prefix}}hover` / `{{prefix}}focus` / `{{prefix}}active`，这三个是给预览定格用的。
{{/prefixMode}}{{#tailwindMode}}- **不要新写 Tailwind 工具类**（如 `p-[18px]`、`bg-blue-500`）：页面没有 Tailwind 编译，只有 `{{cssFile}}` 里已有的类会生效，自检会报错。需要新样式就写 `page-` 私有类。
- 不要手画 `<svg>` 图标：图标从片段和骨架里复制。不要给自己的元素加 `data-{{short}}-source`。
{{/tailwindMode}}{{extraRules}}
- 不要引入其他 UI 框架（Element、Ant、Tailwind CDN 等）的样式。
- 不要用渐变、玻璃拟态、发光、营销页式大图来“提升质感”。
- 不要读 `examples/` 以外的成品页面去照抄；`examples/` 只在不确定整体效果时参考。
