# 评分 Rate

录入评价分数，或只读展示评价结果。

分组：录入类。源规范：`组件规范/录入类/评分.md`。

## 怎么用

- 录入评分与只读展示明确区分，只读结果不响应评分操作。
- 按精度需要支持整星或半星，并保持显示和输入精度一致。
- 可配合文字说明不同分值的含义。
- 悬停预览分值，点击确认评分。
- 大尺寸适合独立展示，小尺寸适合表单内部；同组评价使用一致的尺度与颜色。

## 不要

- 不要让只读评价结果表现为可编辑控件。
- 不要仅用颜色说明评价等级。
- 不要让半星与整星的分值含义不明确。

## 结构

- 评分图形、已选／未选状态；可选分值和评价文字。

## 类型

- 星形／分值评分；大尺寸、小尺寸；可编辑、只读。

## 状态

- 未评分、悬停预览、已评分、只读。

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（大尺寸 · 未评分）：

```html
<div class="gts-row gts-g4"><span style="display:flex;color:var(--color-fill-disabled);"><svg class="gts-i" viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"></path></svg></span><span style="display:flex;color:var(--color-fill-disabled);"><svg class="gts-i" viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"></path></svg></span><span style="display:flex;color:var(--color-fill-disabled);"><svg class="gts-i" viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"></path></svg></span><span style="display:flex;color:var(--color-fill-disabled);"><svg class="gts-i" viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"></path></svg></span><span style="display:flex;color:var(--color-fill-disabled);"><svg class="gts-i" viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"></path></svg></span><span class="gts-muted" style="margin-left:8px">未评分</span></div>
```

其他类型与状态见 `snippets.html`：

- [大尺寸 · 悬停预览](snippets.html#variant-big--state-hover)
- [大尺寸 · 已评分](snippets.html#variant-big--state-rated)
- [大尺寸 · 只读](snippets.html#variant-big--state-readonly)
- [小尺寸 · 未评分](snippets.html#variant-small--state-none)
- [小尺寸 · 悬停预览](snippets.html#variant-small--state-hover)
- [小尺寸 · 已评分](snippets.html#variant-small--state-rated)
- [小尺寸 · 只读](snippets.html#variant-small--state-readonly)
