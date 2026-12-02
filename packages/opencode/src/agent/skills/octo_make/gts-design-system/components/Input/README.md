# 输入框 Input

录入文字、数字、符号或指定格式的文本数据。

分组：录入类。源规范：`组件规范/录入类/输入框.md`。

## 怎么用

- 单行内容用单行输入框；段落内容用多行文本框，多行默认显示 4 行，可调整宽高，超出后滚动。
- 必填标记置于标签前；标签说明字段含义，占位文字说明预期输入或格式。
- 输入后可显示清除图标，一次清空当前输入。
- 格式、长度和字符不符合要求时及时反馈；错误说明允许换行。空间受限而截断时，悬停可查看完整信息。
- 字数实时计数；超过最大字数后仍可继续输入，以 `color-error` 计数提示超限。
- 组合输入框只组合紧密关联的条件、分段输入或操作，例如区号与号码、验证码与发送按钮。

## 不要

- 不要用占位文字替代字段标签。
- 不要在超出字数时直接截断用户输入；使用超限提示。
- 不要只显示“错误”而不说明修正要求。
- 不要将无关输入项强行合并为一个控件。

## 结构

- 输入容器、输入文字／占位提示；可选标签、必填标记、前后置内容、清除按钮、计数和校验说明。

## 类型

- 基础、填充、下划线、组合输入框、多行文本框。

## 状态

- 默认、悬停、激活、输入中、已输入、禁用、错误；只读场景遵循表单规则。

## 视觉参数

- 左右内容间距 12px（含边框）；圆角 `radius-size-normal`。
- 普通输入框不使用浮层投影。

## 用到的 Token

`radius-size-normal`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（基础 · 默认）：

```html
<span class="gts-input"><span class="gts-ph">请输入实例名称</span></span>
```

其他类型与状态见 `snippets.html`：

- [基础 · 悬停](snippets.html#variant-basic--state-hover)
- [基础 · 激活](snippets.html#variant-basic--state-focus)
- [基础 · 输入中](snippets.html#variant-basic--state-typing)
- [基础 · 已输入](snippets.html#variant-basic--state-filled)
- [基础 · 禁用](snippets.html#variant-basic--state-disabled)
- [基础 · 错误](snippets.html#variant-basic--state-error)
- [填充 · 默认](snippets.html#variant-fill--state-default)
- [填充 · 输入中](snippets.html#variant-fill--state-typing)
- [填充 · 已输入](snippets.html#variant-fill--state-filled)
- [填充 · 禁用](snippets.html#variant-fill--state-disabled)
- [填充 · 错误](snippets.html#variant-fill--state-error)
- [下划线 · 默认](snippets.html#variant-line--state-default)
- [下划线 · 悬停](snippets.html#variant-line--state-hover)
- [下划线 · 激活](snippets.html#variant-line--state-focus)
- [下划线 · 输入中](snippets.html#variant-line--state-typing)
- [下划线 · 已输入](snippets.html#variant-line--state-filled)
- [下划线 · 禁用](snippets.html#variant-line--state-disabled)
- [下划线 · 错误](snippets.html#variant-line--state-error)
- [多行文本框 · 默认](snippets.html#variant-area--state-default)
- [多行文本框 · 悬停](snippets.html#variant-area--state-hover)
- [多行文本框 · 激活](snippets.html#variant-area--state-focus)
- [多行文本框 · 输入中](snippets.html#variant-area--state-typing)
- [多行文本框 · 已输入](snippets.html#variant-area--state-filled)
- [多行文本框 · 禁用](snippets.html#variant-area--state-disabled)
- [多行文本框 · 错误](snippets.html#variant-area--state-error)
