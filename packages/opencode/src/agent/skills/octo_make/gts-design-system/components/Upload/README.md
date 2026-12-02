# 上传 Upload

将本地文件或图片提交到系统，并展示上传进度与结果。

分组：录入类。源规范：`组件规范/录入类/上传.md`。

## 怎么用

- 根据文件类型、展示空间和操作方式选择按钮、拖放或图片上传。
- 上传前明确允许的文件格式与业务限制。
- 拖放区域同时支持拖入和点击选择。
- 上传后展示文件名及状态；图片可展示缩略图，多文件分别显示结果。
- 处理中按实际能力提供暂停或取消；失败后提供重试、删除等适用操作。
- 上传成功后可在悬停时显示预览、下载和删除，操作必须与实际能力一致。

## 不要

- 不要隐藏上传失败原因或让失败文件看起来已成功。
- 不要在上传前隐瞒格式和大小等限制。
- 不要让多文件共用一个无法对应文件的状态。
- 不要展示无法执行的暂停、预览或下载操作。

## 结构

- 上传入口、格式／限制说明、文件列表；可选拖放区、缩略图、进度和文件操作。

## 类型

- 按钮上传、拖放上传、单图上传、多图上传。

## 状态

- 待上传、上传中、暂停（支持时）、成功、失败；文件悬停显示适用操作。

## 视觉参数

- 上传区域圆角：`radius-size-normal`。

## 用到的 Token

`radius-size-normal`

## 代码片段

复制下面的 HTML 使用（需已引入 tokens.css 和 gts.css）。真实页面里交互态由 CSS 自动处理，不要手写 `gts-hover`、`gts-focus`、`gts-active` 这些「定格展示」类；`gts-disabled`/`gts-dis`、`gts-sel`、`gts-on` 这类表示真实状态的类按需保留。

默认（按钮上传 · 待上传）：

```html
<div class="gts-col" style="gap:8px;align-items:flex-start"><button class="gts-btn gts-secondary"><svg class="gts-i" viewBox="0 0 24 24"><path d="M12 16V4M7 9l5-5 5 5M4 20h16"></path></svg>上传文件</button><span class="gts-help">支持 .zip，单个不超过 50 MB</span></div>
```

其他类型与状态见 `snippets.html`：

- [按钮上传 · 上传中](snippets.html#variant-button--state-uploading)
- [按钮上传 · 成功](snippets.html#variant-button--state-success)
- [按钮上传 · 失败](snippets.html#variant-button--state-failed)
- [拖放上传 · 待上传](snippets.html#variant-drag--state-pending)
- [拖放上传 · 上传中](snippets.html#variant-drag--state-uploading)
- [拖放上传 · 成功](snippets.html#variant-drag--state-success)
- [拖放上传 · 失败](snippets.html#variant-drag--state-failed)
