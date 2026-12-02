# 分页 Pagination

将过多数据拆分为多页，并支持逐页或指定页导航。

分组：导航类。源规范：`组件规范/导航类/分页.md`。

## 怎么用

- 完整分页用于大数据量表格或列表；垂直空间充足时提供每页条数选择。
- 空间受限且总页数不超过 5 时，优先使用小分页器，直接选页，不显示前后翻页按钮。
- Mini 分页用于侧栏、抽屉、弹窗、穿梭框等狭窄区域。
- 数据只有一页时可隐藏分页；保留时将无效翻页和跳页操作置灰。
- 每页通常默认 10 条，可选条数一般为 10 的倍数。
- 快速跳页框默认显示当前页；超出最大页码后确认跳至最后一页；非数字输入无效，仍显示当前页。
- 图片或卡片翻页可仅保留上一页、下一页。

## 不要

- 不要在小分页器中叠加不必要的翻页控件。
- 不要让非法页码进入不存在的页面。
- 不要把分页与其控制的数据区域分离。

## 结构

- 总条数、每页条数选择器、上一页／下一页、页码组、当前页、跳页输入区；按类型删减。

## 类型

- 完整分页、小分页、Mini 分页、图片／卡片翻页。

## 状态

- 默认、悬停、按下、选中、禁用；首页和末页分别禁用无效方向。

## 视觉参数

- 表格与分页间距：`space-size-16`；分页圆角：`radius-size-normal`。

## 用到的 Token

`radius-size-normal` `space-size-16`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（完整分页 · 默认）：

```html
<div class="gts-row gts-g4"><span class="gts-pg gts-dis"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"></path></svg></span><span class="gts-pg gts-sel">1</span><span class="gts-pg">2</span><span class="gts-pg">3</span><span class="gts-pg">4</span><span class="gts-pg">5</span><span class="gts-pg"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"></path></svg></span><span class="gts-muted gts-small" style="margin-left:8px">共 50 条</span><span class="gts-input" style="width:100px;height:24px"><span class="gts-v gts-small">10 条/页</span><span class="gts-ic"><svg class="gts-i gts-s14" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"></path></svg></span></span></div>
```

其他类型与状态见 `snippets.html`：

- [完整分页 · 悬停](snippets.html#variant-full--state-hover)
- [完整分页 · 按下](snippets.html#variant-full--state-pressed)
- [完整分页 · 选中](snippets.html#variant-full--state-selected)
- [完整分页 · 禁用](snippets.html#variant-full--state-disabled)
- [小分页 · 默认](snippets.html#variant-small--state-default)
- [小分页 · 悬停](snippets.html#variant-small--state-hover)
- [小分页 · 按下](snippets.html#variant-small--state-pressed)
- [小分页 · 选中](snippets.html#variant-small--state-selected)
- [小分页 · 禁用](snippets.html#variant-small--state-disabled)
