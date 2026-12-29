import { JSX, createSignal, createMemo, createEffect, on, onCleanup, Show, For } from "solid-js"
import { truncateFilenameForDisplay, formatFileSize } from "../../utils/truncate-filename"
import { getFileIcon } from "../../icons/file-type-icons"
import { IconSendDefault, IconSendActive, IconAnnotationAttach, IconCloseCancel, IconDeleteAnnotation } from "../../icons/annotation-icons"
import "./comment-popover.css"

export interface CommentAttachment {
  id: string
  filename: string
  mime: string
  size: number
  filePath: string
  uploadedAt: number
}

export interface FileComment {
  id: string
  filePath: string
  elementId: string
  selector: string
  contentSignature?: string
  nativeId?: string
  label: string
  text: string
  position: { x: number; y: number; w: number; h: number }
  htmlHint: string
  note: string
  attachments?: CommentAttachment[]
  createdAt: number
  updatedAt: number
  hoverPoint?: { x: number; y: number }
  commenterName?: string
  commenterAccount?: string
  commenterAvatar?: string
  /** 线程消息（画布直接编辑改版）；存量单条 note 由后端 load 平移为 msgs[0] */
  msgs?: CommentMsg[]
  resolved?: boolean
  resolvedAt?: number
  resolvedBy?: string
  /** 模块名（全部评论分组用） */
  section?: string
}

/** 线程消息（画布直接编辑评论线程） */
export interface CommentMsg {
  id: string
  who: string
  text: string
  /** 是否 @Octo（发表即发送给模型） */
  at?: boolean
  t: number
  /** 'sent' = 已发送给 Octo */
  state?: string
  edited?: boolean
}

export interface CommentPopoverTarget {
  elementId: string | null
  tag?: string
  selector: string
  contentSignature?: string
  nativeId?: string
  label: string
  text: string
  position: { x: number; y: number; w: number; h: number }
  htmlHint: string
  hoverPoint?: { x: number; y: number }
  pinPosition?: { left: number; top: number; width: number; height: number }
}

export function formatCommentTime(timestamp: number): string {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${month}-${day}`
}

export function CommentPopover(props: {
  target: CommentPopoverTarget | null
  comment: FileComment | null
  iframeBounds?: { width: number; height: number }
  externalClickSignal?: number
  allComments?: FileComment[]
  readOnly?: boolean
  onSave: (note: string, attachments: CommentAttachment[], pendingFiles: File[], opts?: { sendToOcto?: boolean }) => void
  onReply?: (text: string, sendToOcto: boolean) => void
  onResolve?: (resolved: boolean) => void
  /** ⋯ 菜单「定位元素」：滚动到元素并闪烁高亮 */
  onLocateElement?: () => void
  onDelete?: () => void
  onClose: () => void
  onUploadAttachment?: (file: File) => void
  onDeleteAttachment?: (attachmentId: string) => void
  onPrevPin?: () => void
  onNextPin?: () => void
}): JSX.Element {
  const [note, setNote] = createSignal(props.comment?.note || "")
  const [pendingFiles, setPendingFiles] = createSignal<File[]>([])
  const [isEditing, setIsEditing] = createSignal(false)
  const [originalNote, setOriginalNote] = createSignal("")
  const [sendToOcto, setSendToOcto] = createSignal(false)
  const [replyText, setReplyText] = createSignal("")
  const [replyToOcto, setReplyToOcto] = createSignal(false)
  const [moreOpen, setMoreOpen] = createSignal(false)

  // 点 popover 外部时收起 ⋯ 菜单
  createEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (target.closest(".comment-popover-more-wrap")) return
      setMoreOpen(false)
    }
    document.addEventListener("click", handler)
    onCleanup(() => document.removeEventListener("click", handler))
  })
  
  // 当 comment 变化时，重置所有状态
  createEffect(() => {
    setNote(props.comment?.note || "")
    setPendingFiles([])
    setIsEditing(false)
  })
  
  let newTextarea: HTMLTextAreaElement | undefined
  let editTextarea: HTMLTextAreaElement | undefined

  // 新建标注时自动 focus
  createEffect(() => {
    if (!props.comment && newTextarea) {
      newTextarea.focus()
    }
  })
  
  // 编辑标注时自动 focus
  createEffect(() => {
    if (isEditing() && editTextarea) {
      editTextarea.focus()
    }
  })
  
  const autoResizeTextarea = (el: HTMLTextAreaElement, max = 66) => {
    el.style.height = "auto"
    el.style.height = Math.min(el.scrollHeight, max) + "px"
  }
  const attachments = () => props.comment?.attachments || []

  if (!props.target) return null

  const sortedComments = createMemo(() => {
    const all = props.allComments || []
    return [...all].sort((a, b) => a.createdAt - b.createdAt)
  })

  const currentIndex = createMemo(() => {
    if (!props.comment) return -1
    return sortedComments().findIndex(c => c.id === props.comment?.id)
  })

  const canGoPrev = createMemo(() => currentIndex() > 0)
  const canGoNext = createMemo(() => currentIndex() >= 0 && currentIndex() < sortedComments().length - 1)

  const commenterName = () => props.comment?.commenterName || "用户名"
  const commenterAvatar = () => props.comment?.commenterAvatar || ""
  const commentTime = () => props.comment?.createdAt ? formatCommentTime(props.comment.createdAt) : ""

  const hasContent = createMemo(() => Boolean(note().trim()) || pendingFiles().length > 0 || attachments().length > 0)

  createEffect(on(
    () => props.externalClickSignal,
    () => {
      // iframe 内外部点击（bridge 转发）：直接关闭（两击判定已删——readOnly 下 note() 恒非空，
      // 旧逻辑第一击永远只抖动不关闭，且与工具栏 mode 切换互相干扰）
      if (props.externalClickSignal && props.externalClickSignal > 0) props.onClose()
    }
  ))

  createEffect(() => {
    const handleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement

      if (!target.parentElement) return

      if (target.tagName === 'IFRAME') return

      // popover DOM 之外的弹出控件（删除确认等）不计入外部点击
      if (target.closest('.comment-popover-attachment-delete')) return
      if (target.closest('.comment-input-send-btn')) return
      if (target.closest('.comment-input-attach-btn')) return
      if (target.closest('.comment-popover-action-btn')) return
      if (target.closest('.comment-btn-confirm-delete')) return
      if (target.closest('.comment-btn-cancel-delete')) return
      if (target.closest('.comment-input-icon-btn')) return
      if (target.closest('.comment-input-file-x')) return

      // popover 内部点击不关闭；外部点击直接关闭（两击判定已删）
      if (target.closest('.comment-popover')) return
      props.onClose()
    }

    document.addEventListener('click', handleClick)
    onCleanup(() => document.removeEventListener('click', handleClick))
  })

  createEffect(on(() => isEditing(), (editing) => {
    if (editing && editTextarea) autoResizeTextarea(editTextarea)
  }))

  const handleFileInput = async (e: Event) => {
    const input = e.target as HTMLInputElement
    const files = input.files
    if (!files || files.length === 0) return
    
    if (props.comment) {
      for (const file of Array.from(files)) {
        props.onUploadAttachment?.(file)
      }
    } else {
      setPendingFiles(prev => [...prev, ...Array.from(files)])
    }
    
    input.value = ""
  }

  const handleSend = (e: MouseEvent) => {
    e.stopPropagation()
    if (!hasContent()) return
    props.onSave(note(), attachments(), pendingFiles(), { sendToOcto: sendToOcto() })
    props.onClose()
  }

  const handleReply = () => {
    const t = replyText().trim()
    if (!t) return
    props.onReply?.(t, replyToOcto())
    setReplyText("")
    setReplyToOcto(false)
  }

  const handleDelete = (e: MouseEvent) => {
    e.stopPropagation()
    props.onDelete?.()
    props.onClose()
  }

  const handleNoteDoubleClick = (e: MouseEvent) => {
    e.stopPropagation()
    setOriginalNote(note())
    setPendingFiles([])
    setIsEditing(true)
  }

  const handleConfirmEdit = (e: MouseEvent) => {
    e.stopPropagation()
    props.onSave(note(), attachments(), pendingFiles())
    setIsEditing(false)
    setPendingFiles([])
  }

  const handleCancelEdit = () => {
    setNote(originalNote())
    setPendingFiles([])
    setIsEditing(false)
  }

  const iframeWidth = props.iframeBounds?.width || 800
  const iframeHeight = props.iframeBounds?.height || 600

  const hasFiles = createMemo(() => pendingFiles().length + attachments().length >= 2)

  const left = createMemo(() => {
    const pw = hasFiles() ? 468 : 320
    const pp = props.target!.pinPosition
    const hoverX = props.target!.hoverPoint?.x
    
    // 有 pinPosition（点击现有 pin）
    if (pp && hoverX !== undefined) {
      if (hoverX + pw > iframeWidth) {
        return pp.left - pw - 8
      }
      return hoverX
    }
    
    // 新建标注（只有 hoverPoint，没有 pinPosition）
    if (hoverX !== undefined) {
      if (hoverX + pw > iframeWidth) {
        return hoverX - pw - 8
      }
      return hoverX
    }
    
    // Fallback
    return props.target!.position.x * iframeWidth + 20
  })
  const top = createMemo(() => {
    const hoverY = props.target!.hoverPoint?.y
    const popoverHeight = 84
    
    if (hoverY !== undefined) {
      if (hoverY + popoverHeight > iframeHeight) {
        return hoverY - popoverHeight - 8
      }
      return hoverY
    }
    
    return props.target!.position.y * iframeHeight + 20
  })

  return (
    <div
      class={`comment-popover ${props.readOnly ? 'comment-detail-view' : ''}`}
      style={{ left: `${left()}px`, top: `${top()}px`, width: hasFiles() ? '468px' : '320px' }}
    >
      <Show when={props.readOnly}>
        <div class="comment-popover-header">
          <div class="comment-popover-switcher">
            <button
              type="button"
              class="comment-popover-switcher-btn"
              classList={{ "comment-popover-switcher-btn-disabled": !canGoPrev() }}
              disabled={!canGoPrev()}
              onClick={(e) => { e.stopPropagation(); if (canGoPrev()) props.onPrevPin?.() }}
              title="上一条评论"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20" fill="none" style={{ transform: "rotate(90deg)" }}>
                <path d="M10.0001 13.0418C10.2556 13.0418 10.4751 12.9474 10.6584 12.7585L15.4418 8.04183C15.5584 7.91961 15.6168 7.77238 15.6168 7.60016C15.6168 7.42794 15.5584 7.27516 15.4418 7.14183C15.3195 7.01961 15.1723 6.9585 15.0001 6.9585C14.8279 6.9585 14.6751 7.01961 14.5418 7.14183L10.0001 11.6585L5.44176 7.14183C5.31953 7.01961 5.17231 6.9585 5.00009 6.9585C4.82787 6.9585 4.68064 7.01961 4.55842 7.14183C4.44176 7.27516 4.38342 7.42794 4.38342 7.60016C4.38342 7.77238 4.44176 7.91961 4.55842 8.04183L9.34176 12.7585C9.52509 12.9474 9.74453 13.0418 10.0001 13.0418Z" fill="currentColor"/>
              </svg>
            </button>
            <button
              type="button"
              class="comment-popover-switcher-btn"
              classList={{ "comment-popover-switcher-btn-disabled": !canGoNext() }}
              disabled={!canGoNext()}
              onClick={(e) => { e.stopPropagation(); if (canGoNext()) props.onNextPin?.() }}
              title="下一条评论"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20" fill="none" style={{ transform: "rotate(-90deg)" }}>
                <path d="M10.0001 13.0418C10.2556 13.0418 10.4751 12.9474 10.6584 12.7585L15.4418 8.04183C15.5584 7.91961 15.6168 7.77238 15.6168 7.60016C15.6168 7.42794 15.5584 7.27516 15.4418 7.14183C15.3195 7.01961 15.1723 6.9585 15.0001 6.9585C14.8279 6.9585 14.6751 7.01961 14.5418 7.14183L10.0001 11.6585L5.44176 7.14183C5.31953 7.01961 5.17231 6.9585 5.00009 6.9585C4.82787 6.9585 4.68064 7.01961 4.55842 7.14183C4.44176 7.27516 4.38342 7.42794 4.38342 7.60016C4.38342 7.77238 4.44176 7.91961 4.55842 8.04183L9.34176 12.7585C9.52509 12.9474 9.74453 13.0418 10.0001 13.0418Z" fill="currentColor"/>
              </svg>
            </button>
          </div>
          <div class="comment-popover-header-right">
            <Show when={!isEditing()}>
              {/* ✓ 解决（demo .thh .rsv：圆形，位于 ⋯ 菜单左边；已解决 = 蓝底白字） */}
              <button
                type="button"
                class="comment-resolve-btn"
                classList={{ done: !!props.comment?.resolved }}
                title={props.comment?.resolved ? "已解决，点击重新打开" : "标记为已解决"}
                onClick={(e) => {
                  e.stopPropagation()
                  props.onResolve?.(!props.comment?.resolved)
                }}
              >
                ✓
              </button>
              {/* ⋯ 菜单（demo .tmenu）：编辑 / 定位元素 / 删除评论 */}
              <div class="comment-popover-more-wrap">
                <button
                  type="button"
                  class="comment-popover-action-btn"
                  title="更多"
                  onClick={(e) => { e.stopPropagation(); setMoreOpen(!moreOpen()) }}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                    <circle cx="3" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" /><circle cx="13" cy="8" r="1.4" />
                  </svg>
                </button>
                <Show when={moreOpen()}>
                  <div class="comment-popover-tmenu">
                    <button type="button" onClick={(e) => { e.stopPropagation(); setMoreOpen(false); setIsEditing(true) }}>编辑</button>
                    <button type="button" onClick={(e) => { e.stopPropagation(); setMoreOpen(false); props.onLocateElement?.() }}>定位元素</button>
                    <button type="button" class="danger" onClick={(e) => { e.stopPropagation(); setMoreOpen(false); handleDelete(e as MouseEvent) }}>删除评论</button>
                  </div>
                </Show>
              </div>
              <button class="comment-popover-action-btn" onClick={(e) => { e.stopPropagation(); props.onClose() }} title="关闭">
                <IconCloseCancel size={16} />
              </button>
            </Show>
            <Show when={isEditing()}>
              <button class="comment-popover-action-btn" onClick={handleCancelEdit} title="取消编辑">
                <IconCloseCancel size={16} />
              </button>
            </Show>
          </div>
        </div>
      </Show>

      <Show when={props.readOnly}>
        <div class="comment-detail-content-wrapper">
          <Show when={!isEditing()}>
            {/* 线程消息（画布直接编辑改版）：全部 msgs 统一渲染为 thread item——首条与后续样式一致，
                每条用户消息带头像（Octo 用 ✦ 紫标识）；顶部冗余作者行已删（首条 item 承载同信息）；
                无 msgs 的极端数据回退 note 块（dblclick 编辑保留在回退分支） */}
            <Show
              when={(props.comment?.msgs?.length ?? 0) > 0}
              fallback={
                <Show when={note()}>
                  <div
                    class="comment-popover-note-readonly"
                    onDblClick={handleNoteDoubleClick}
                  >
                    {note()}
                  </div>
                </Show>
              }
            >
              <div class="comment-thread-list">
                <For each={props.comment!.msgs!}>
                  {(m) => (
                    <div class="comment-thread-item">
                      <div class="comment-thread-item-head">
                        <Show
                          when={m.who !== "Octo"}
                          fallback={<span class="comment-thread-item-who octo">✦ Octo</span>}
                        >
                          <span class="comment-thread-ava">
                            <Show when={commenterAvatar()} fallback={
                              <span class="comment-thread-ava-default">{(m.who || "用").charAt(0)}</span>
                            }>
                              <img src={commenterAvatar()} alt={m.who} />
                            </Show>
                          </span>
                          <span class="comment-thread-item-who">{m.who}</span>
                        </Show>
                        <Show when={m.at}>
                          <span class="comment-thread-at">@Octo</span>
                        </Show>
                        <Show when={m.state === "sent"}>
                          <span class="comment-thread-state">已发送给 Octo</span>
                        </Show>
                        <span class="comment-thread-item-t">{formatCommentTime(m.t)}</span>
                      </div>
                      <div class="comment-thread-item-text">{m.text}</div>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </Show>
          <Show when={props.comment?.resolved}>
            <div class="comment-thread-resolved">✓ 已解决{props.comment!.resolvedBy ? ` · ${props.comment!.resolvedBy}` : ""}{props.comment!.resolvedAt ? ` · ${formatCommentTime(props.comment!.resolvedAt)}` : ""}</div>
          </Show>

          <Show when={isEditing()}>
            <div class="comment-input-field comment-input-field-with-content comment-edit-container">
              <textarea
                ref={editTextarea}
                class="comment-input-text"
                value={note()}
                onInput={(e) => {
                  setNote(e.currentTarget.value)
                  autoResizeTextarea(e.currentTarget)
                }}
                placeholder="请在此处添加备注"
                rows={1}
              />

              <Show when={attachments().length > 0}>
                <div class="comment-input-files comment-input-files-single">
                  <For each={attachments()}>
                    {(att) => {
                      const FileIcon = getFileIcon(att.filename.endsWith('.docx') || att.filename.endsWith('.doc') ? 'document' : 'binary', att.filename)
                      return (
                        <div class="comment-input-file comment-input-file-single">
                          <div class="comment-input-file-icon">
                            <FileIcon size={20} />
                          </div>
                          <span class="comment-input-file-name" title={att.filename}>
                            {truncateFilenameForDisplay(att.filename)}
                          </span>
                          <button
                            class="comment-input-file-x"
                            onClick={(e) => { e.stopPropagation(); props.onDeleteAttachment?.(att.id) }}
                          >
                            <IconCloseCancel size={10} />
                          </button>
                        </div>
                      )
                    }}
                  </For>
                </div>
              </Show>

              <div class="comment-input-icons">
                <label class="comment-input-icon-btn" title="添加附件" style={{ display: "none" }}>
                  <IconAnnotationAttach size={16} />
                  <input
                    type="file"
                    multiple
                    accept="*/*"
                    onChange={handleFileInput}
                    style={{ display: "none" }}
                  />
                </label>
                <button
                  class="comment-input-icon-btn comment-input-send-btn"
                  classList={{ "comment-input-send-active": hasContent() }}
                  onClick={handleConfirmEdit}
                  disabled={!hasContent()}
                >
                  <Show when={hasContent()} fallback={<IconSendDefault size={16} />}>
                    <IconSendActive size={28} />
                  </Show>
                </button>
              </div>
            </div>
          </Show>
        </div>
      </Show>

      <Show when={props.readOnly && !isEditing()}>
        <Show when={attachments().length > 0}>
          <div class="comment-popover-attachments-readonly">
            <div class="comment-popover-attachments-grid">
              <For each={attachments()}>
                {(att) => {
                  const FileIcon = getFileIcon(att.filename.endsWith('.docx') || att.filename.endsWith('.doc') ? 'document' : 'binary', att.filename)
                  return (
                    <div class="comment-popover-attachment-item">
                      <div class="comment-popover-attachment-icon">
                        <FileIcon size={20} />
                      </div>
                      <span class="comment-popover-attachment-name">
                        {truncateFilenameForDisplay(att.filename)}
                      </span>
                    </div>
                  )
                }}
              </For>
            </div>
          </div>
        </Show>

        {/* 回复框 + 解决按钮（画布直接编辑改版） */}
        <div class="comment-reply-field">
          <textarea
            class="comment-reply-text"
            value={replyText()}
            onInput={(e) => setReplyText(e.currentTarget.value)}
            placeholder={props.comment?.resolved ? "回复以重新打开…" : "回复，输入 @Octo 让 Octo 处理"}
            rows={1}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.isComposing) {
                e.preventDefault()
                handleReply()
              }
              e.stopPropagation()
            }}
          />
          <div class="comment-reply-actions">
            <label class="comment-reply-octo" onclick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                checked={replyToOcto()}
                onChange={(e) => setReplyToOcto(e.currentTarget.checked)}
                onInput={(e) => {
                  const v = e.currentTarget.value
                  // 输入 @octo 触发勾选（简单匹配尾部 token）
                  if (/@octo\s*$/i.test(v)) setReplyToOcto(true)
                }}
              />
              发送给 Octo
            </label>
            <button type="button" class="comment-reply-send" disabled={!replyText().trim()} onClick={handleReply}>
              {props.comment?.resolved ? "回复并重新打开" : "回复"}
            </button>
          </div>
        </div>
      </Show>

      <Show when={!props.readOnly}>
        <div class="comment-input-field" classList={{ "comment-input-field-with-content": hasContent() }}>
          <textarea
            ref={newTextarea}
            class="comment-input-text"
            value={note()}
            onInput={(e) => {
              setNote(e.currentTarget.value)
              autoResizeTextarea(e.currentTarget, 88)
            }}
            placeholder="请在此处添加备注"
            rows={1}
          />

          <Show when={pendingFiles().length > 0 || attachments().length > 0}>
            <div class="comment-input-files" classList={{ "comment-input-files-single": pendingFiles().length + attachments().length === 1 }}>
              <For each={pendingFiles()}>
                {(file) => {
                  const FileIcon = getFileIcon(file.name.endsWith('.docx') || file.name.endsWith('.doc') ? 'document' : 'binary', file.name)
                  return (
                    <div class="comment-input-file" classList={{ "comment-input-file-single": pendingFiles().length + attachments().length === 1 }}>
                      <div class="comment-input-file-icon">
                        <FileIcon size={20} />
                      </div>
                      <span class="comment-input-file-name" title={file.name}>
                        {truncateFilenameForDisplay(file.name)}
                      </span>
                      <button
                        class="comment-input-file-x"
                        onClick={(e) => {
                          e.stopPropagation()
                          setPendingFiles(prev => prev.filter(f => f !== file))
                        }}
                      >
                        <IconCloseCancel size={10} />
                      </button>
                    </div>
                  )
                }}
              </For>

              <For each={attachments()}>
                {(att) => {
                  const FileIcon = getFileIcon(att.filename.endsWith('.docx') || att.filename.endsWith('.doc') ? 'document' : 'binary', att.filename)
                  return (
                    <div class="comment-input-file" classList={{ "comment-input-file-single": pendingFiles().length + attachments().length === 1 }}>
                      <div class="comment-input-file-icon">
                        <FileIcon size={20} />
                      </div>
                      <span class="comment-input-file-name" title={att.filename}>
                        {truncateFilenameForDisplay(att.filename)}
                      </span>
                      <button
                        class="comment-input-file-x"
                        onClick={(e) => { e.stopPropagation(); props.onDeleteAttachment?.(att.id) }}
                      >
                        <IconCloseCancel size={10} />
                      </button>
                    </div>
                  )
                }}
              </For>
            </div>
          </Show>

          <div class="comment-input-icons">
            <label class="comment-input-icon-btn" title="添加附件" style={{ display: "none" }}>
              <IconAnnotationAttach size={16} />
              <input
                type="file"
                multiple
                accept="*/*"
                onChange={handleFileInput}
                style={{ display: "none" }}
              />
            </label>
            <label class="comment-new-octo" onclick={(e) => e.stopPropagation()} title="勾选后点发表即发送给 Octo，回复会写回这条评论">
              <input
                type="checkbox"
                checked={sendToOcto()}
                onChange={(e) => setSendToOcto(e.currentTarget.checked)}
              />
              发送给 Octo
            </label>
            <button
              class="comment-input-icon-btn comment-input-send-btn"
              classList={{ "comment-input-send-active": hasContent() }}
              onClick={handleSend}
              disabled={!hasContent()}
            >
              <Show when={hasContent()} fallback={<IconSendDefault size={16} />}>
                <IconSendActive size={28} />
              </Show>
            </button>
          </div>
        </div>
      </Show>
    </div>
  )
}
