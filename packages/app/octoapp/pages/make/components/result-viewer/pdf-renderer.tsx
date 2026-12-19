import type { JSX } from "solid-js"
import { resolveMediaUrl } from "./media-url"
import { STRICT_SANDBOX } from "./preview-sandbox"

interface Props {
  filePath: string
  refreshKey: number
}

export function PdfRenderer(props: Props): JSX.Element {
  return (
    <iframe
      src={resolveMediaUrl(props.filePath, props.refreshKey)}
      sandbox={STRICT_SANDBOX}
      style={{ width: "100%", height: "100%", border: "none" }}
    />
  )
}
