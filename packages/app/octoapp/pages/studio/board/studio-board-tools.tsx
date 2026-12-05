export function StudioBoardTools(props: {
  tool: "select" | "pan"
  disabled: boolean
  videoDisabled: boolean
  videoHint: string
  onSelect: (tool: "select" | "pan") => void
  onImage: () => void
  onVideo: () => void
  uploadDisabled: boolean
  onUpload: () => void
  onAssets?: () => void
}) {
  return (
    <div class="studio-board-tools" role="toolbar" aria-label="画布工具">
      <button
        type="button"
        class="studio-board-tool-current"
        style={{ "--tool-icon": `url("/studio/board-tool-${props.tool}.svg")` }}
        aria-label="选择工具"
        title="选择（按住空格或鼠标中键平移画布）"
        aria-pressed={props.tool === "select"}
        disabled={props.disabled}
        onClick={() => {
          if (props.tool !== "select") props.onSelect("select")
        }}
      >
        <img src={`/studio/board-tool-${props.tool}.svg`} alt="" draggable={false} />
      </button>
      <button
        type="button"
        aria-label="新建图片卡片"
        style={{ "--tool-icon": 'url("/studio/board-tool-image.svg")' }}
        title="新建图片卡片"
        disabled={props.disabled}
        onClick={props.onImage}
      >
        <img src="/studio/board-tool-image.svg" alt="" draggable={false} />
      </button>
      <button
        type="button"
        aria-label="新建视频卡片"
        style={{ "--tool-icon": 'url("/studio/board-tool-video.svg")' }}
        title={props.videoHint}
        disabled={props.disabled || props.videoDisabled}
        onClick={props.onVideo}
      >
        <img src="/studio/board-tool-video.svg" alt="" draggable={false} />
      </button>
      <button
        type="button"
        aria-label="素材库"
        style={{ "--tool-icon": 'url("/studio/board-tool-assets.svg")' }}
        title="资产库"
        disabled={props.disabled || !props.onAssets}
        onClick={props.onAssets}
      >
        <img src="/studio/board-tool-assets.svg" alt="" draggable={false} />
      </button>
      <button
        type="button"
        aria-label="上传素材"
        style={{ "--tool-icon": 'url("/studio/board-tool-upload.svg")' }}
        title="上传图片（一次最多 10 张）"
        disabled={props.disabled || props.uploadDisabled}
        onClick={props.onUpload}
      >
        <img src="/studio/board-tool-upload.svg" alt="" draggable={false} />
      </button>
    </div>
  )
}
