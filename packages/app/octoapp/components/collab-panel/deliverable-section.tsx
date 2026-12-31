import { For, Show } from "solid-js"
import { baseName, deliverableStatusText } from "./format"
import { CollabSection, visibleRows } from "./section"
import { deliverableTone, type FileEntry, type Translate } from "./types"

/**
 * Files the root session and its children changed, deduplicated by path. They
 * come from each session's diff, so every row stays marked as unverified.
 */
export function DeliverableSection(props: {
  files: FileEntry[]
  unfinished: number
  expanded: boolean
  onToggle: () => void
  sharing: boolean
  shareQueue: FileEntry[] | undefined
  shareReceipt: { count: number; files: string[] } | undefined
  fileError: string | undefined
  onPreview: (file: string) => void
  onExport: (file: string) => void
  onShare: (entry: FileEntry) => void
  onCancelShare: () => void
  onConfirmShare: () => void
  t: Translate
}) {
  return (
    <CollabSection
      id="deliverables"
      title={props.t("native.deliverables.title")}
      count={props.files.length}
      expanded={props.expanded}
      onToggle={props.onToggle}
      t={props.t}
    >
      <Show when={props.unfinished > 0}>
        <div class="octo-collab-warn">{props.t("native.deliverables.unfinished", { count: props.unfinished })}</div>
      </Show>
      <For each={visibleRows(props.files, props.expanded)}>
        {(entry) => (
          <div class="octo-collab-row" data-native-deliverable>
            <span class={`octo-collab-dot octo-collab-dot-${deliverableTone(entry.status)}`} aria-hidden="true" />
            <div class="octo-collab-row-main">
              <span class="octo-collab-row-title" title={entry.file}>
                {baseName(entry.file)}
              </span>
              <span class="octo-collab-row-meta">
                <Show when={entry.status}>
                  {(status) => (
                    <span class="octo-collab-badge" data-native-deliverable-status>
                      {deliverableStatusText(props.t, status())}
                    </span>
                  )}
                </Show>
                <span class="octo-collab-row-note">{props.t("native.deliverables.source", { source: entry.source })}</span>
                <span class="octo-collab-row-note">{props.t("native.deliverables.unverified")}</span>
              </span>
            </div>
            <div class="octo-collab-row-actions">
              <button
                type="button"
                class="octo-collab-button"
                data-native-deliverable-preview
                onClick={() => props.onPreview(entry.file)}
              >
                {props.t("native.deliverables.preview")}
              </button>
              <button
                type="button"
                class="octo-collab-button"
                data-native-deliverable-export
                onClick={() => props.onExport(entry.file)}
              >
                {props.t("native.deliverables.export")}
              </button>
              <button
                type="button"
                class="octo-collab-button"
                data-native-deliverable-share
                disabled={props.sharing}
                onClick={() => props.onShare(entry)}
              >
                {props.t("native.deliverables.share")}
              </button>
            </div>
          </div>
        )}
      </For>
      <Show when={props.shareQueue}>
        <div class="octo-collab-share" data-native-share-confirm>
          <div class="octo-collab-share-title">{props.t("native.deliverables.shareConfirm")}</div>
          <div class="octo-collab-note">{props.t("native.deliverables.shareScope")}</div>
          <ul>
            <For each={props.shareQueue ?? []}>{(entry) => <li data-native-share-file>{entry.file}</li>}</For>
          </ul>
          <div class="octo-collab-share-actions">
            <button
              type="button"
              class="octo-collab-button octo-collab-button-primary"
              disabled={props.sharing}
              data-native-share-confirm-action
              onClick={() => props.onConfirmShare()}
            >
              {props.t("native.deliverables.shareConfirmAction")}
            </button>
            <button
              type="button"
              class="octo-collab-button"
              disabled={props.sharing}
              data-native-share-cancel
              onClick={() => props.onCancelShare()}
            >
              {props.t("common.cancel")}
            </button>
          </div>
        </div>
      </Show>
      <Show when={props.shareReceipt}>
        {(receipt) => (
          <div class="octo-collab-note" role="status" data-native-share-receipt>
            {props.t("native.deliverables.shareSent", { count: receipt().count })}: {receipt().files.join(", ")}
          </div>
        )}
      </Show>
      <Show when={props.fileError}>
        <div class="octo-collab-alert" role="alert" data-native-deliverable-error>
          {props.fileError}
        </div>
      </Show>
    </CollabSection>
  )
}
