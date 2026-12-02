# 气泡 Popover

在当前对象附近补充较完整的说明或轻量交互内容。

分组：展示类。源规范：`组件规范/展示类/气泡.md`。

## 怎么用

- 可由悬停、聚焦或点击触发，按内容是否需要操作选择触发方式。
- 短文本解释使用 Tooltip；包含标题、操作或结构化内容时使用 Popover。
- 包含交互内容时使用点击触发，允许指针进入气泡并完成操作。
- 悬停型气泡在离开对应触发区域后收起。
- 根据可视空间调整方向，保持箭头与触发对象关联。

## 不要

- 不要让包含按钮或表单的气泡因指针移入而立即消失。
- 不要用气泡承载长流程或与当前对象无关的复杂任务。
- 不要让气泡超出可视区域或遮住关键操作。

## 结构

- 浮层容器、指向箭头、内容；可选标题、链接、按钮、表格或表单。

## 状态

- 关闭、打开；交互型打开后允许操作内容。

## 视觉参数

- 左右内间距 20px，上下 16px，标题与正文间距 12px，箭头突出尺寸 8px。
- 圆角：`radius-size-medium`；投影：`shadow-5`。

## 用到的 Token

`radius-size-medium` `shadow-5`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（）：

```html
<div><span class="gts-cap">标题 · 内容 · 按钮 · 箭头 8px</span><div style="position:relative;width:260px;padding:16px 20px;background:var(--color-bg-4);border-radius:var(--radius-size-medium);box-shadow:var(--shadow-5);margin-bottom:8px"><div class="gts-bold" style="margin-bottom:12px">确认释放？</div><div class="gts-muted" style="margin-bottom:12px">释放后数据不可恢复。</div><div class="gts-row gts-g8" style="justify-content:flex-end"><button class="gts-btn gts-secondary gts-sm">取消</button><button class="gts-btn gts-primary gts-sm">确定</button></div><i style="position:absolute;left:24px;bottom:-8px;width:0;height:0;border:8px solid transparent;border-bottom:0;border-top-color:var(--color-bg-4)"></i></div></div>
```
