import { For, Show } from "solid-js"
import { Icon } from "@opencode-ai/ui/icon"
import type { RuntimeAgentInstance } from "@/utils/runtime-composition"
import { formatElapsed } from "../native-agent-text"
import { memberStatusText } from "./format"
import { CollabSection, visibleRows } from "./section"
import { memberTone, type Translate } from "./types"

/**
 * One row per child member. The row itself opens the child session; the
 * secondary actions live in an overflow menu so a narrow composer width no
 * longer wraps four text buttons onto a second line.
 */
export function MemberSection(props: {
  members: RuntimeAgentInstance[]
  expanded: boolean
  onToggle: () => void
  titleOf: (instance: RuntimeAgentInstance) => string
  openMenu: string | undefined
  onToggleMenu: (id: string) => void
  onOpen?: (instance: RuntimeAgentInstance) => void
  onInspect?: (instance: RuntimeAgentInstance) => void
  onReference?: (instance: RuntimeAgentInstance) => void
  /** C11: the alternative to a retry the host cannot perform. */
  onRedeliver?: (instance: RuntimeAgentInstance) => void
  confirmInterrupt: string | undefined
  interrupting: string | undefined
  onRequestInterrupt: (instance: RuntimeAgentInstance) => void
  onConfirmInterrupt: (instance: RuntimeAgentInstance) => void
  onCancelInterrupt: () => void
  t: Translate
}) {
  const openable = (instance: RuntimeAgentInstance) => Boolean(props.onOpen && instance.productSessionID)
  return (
    <CollabSection
      id="members"
      title={props.t("native.team.members")}
      count={props.members.length}
      expanded={props.expanded}
      onToggle={props.onToggle}
      t={props.t}
    >
      <For each={visibleRows(props.members, props.expanded)}>
        {(instance) => (
          <div
            class="octo-collab-row"
            classList={{ "octo-collab-row-clickable": openable(instance) }}
            data-native-team-member
            onClick={() => {
              if (openable(instance)) props.onOpen?.(instance)
            }}
          >
            <span class={`octo-collab-dot octo-collab-dot-${memberTone(instance)}`} aria-hidden="true" />
            <div class="octo-collab-row-main">
              <button
                type="button"
                class="octo-collab-row-title"
                data-native-team-enter
                disabled={!openable(instance)}
                title={instance.id}
                onClick={(event) => {
                  event.stopPropagation()
                  props.onOpen?.(instance)
                }}
              >
                {props.titleOf(instance)}
              </button>
              <span class="octo-collab-row-meta">
                <span class="octo-collab-badge" data-native-team-member-status>
                  {memberStatusText(props.t, instance.status)}
                </span>
                <Show when={instance.currentTask}>
                  <span class="octo-collab-row-note">{instance.currentTask!.subject}</span>
                </Show>
                <Show when={instance.model}>
                  <span class="octo-collab-row-note">{instance.model}</span>
                </Show>
                <Show when={instance.startedAt !== undefined}>
                  <span class="octo-collab-row-time">{formatElapsed(instance.startedAt, instance.finishedAt)}</span>
                </Show>
              </span>
              <Show when={instance.status === "failed"}>
                <span class="octo-collab-row-note" data-native-team-failed-note>
                  {props.t("native.team.redeliverHint")}
                </span>
              </Show>
            </div>
            <div class="octo-collab-row-actions" onClick={(event) => event.stopPropagation()}>
              <button
                type="button"
                class="octo-collab-icon-button"
                data-native-team-menu
                aria-haspopup="menu"
                aria-expanded={props.openMenu === instance.id}
                aria-label={props.t("native.collab.menu")}
                title={props.t("native.collab.menu")}
                onClick={() => props.onToggleMenu(instance.id)}
              >
                <Icon name="ellipsis" size="small" />
              </button>
              <Show when={props.openMenu === instance.id}>
                <div class="octo-collab-menu" role="menu">
                  <Show when={props.onInspect && instance.productSessionID}>
                    <button type="button" role="menuitem" data-native-team-inspect onClick={() => props.onInspect?.(instance)}>
                      {props.t("native.team.inspect")}
                    </button>
                  </Show>
                  <Show when={props.onReference && instance.productSessionID}>
                    <button
                      type="button"
                      role="menuitem"
                      data-native-team-reference
                      title={props.t("native.team.referenceHint")}
                      onClick={() => props.onReference?.(instance)}
                    >
                      {props.t("native.team.reference")}
                    </button>
                  </Show>
                  <Show when={instance.running === true}>
                    <button
                      type="button"
                      role="menuitem"
                      data-native-team-interrupt
                      disabled={props.interrupting === instance.id}
                      onClick={() => props.onRequestInterrupt(instance)}
                    >
                      {props.t("native.team.interrupt")}
                    </button>
                  </Show>
                  <Show when={instance.status === "failed" && props.onRedeliver}>
                    <button
                      type="button"
                      role="menuitem"
                      data-native-team-redeliver
                      onClick={() => props.onRedeliver?.(instance)}
                    >
                      {props.t("native.team.redeliver")}
                    </button>
                  </Show>
                </div>
              </Show>
            </div>
            <Show when={props.confirmInterrupt === instance.id}>
              <div class="octo-collab-confirm" data-native-team-interrupt-confirm onClick={(event) => event.stopPropagation()}>
                <span>{props.t("native.team.interruptConfirm", { name: props.titleOf(instance) })}</span>
                <button
                  type="button"
                  class="octo-collab-button octo-collab-button-danger"
                  disabled={props.interrupting === instance.id}
                  onClick={() => props.onConfirmInterrupt(instance)}
                >
                  {props.t("native.team.interrupt")}
                </button>
                <button type="button" class="octo-collab-button" onClick={() => props.onCancelInterrupt()}>
                  {props.t("common.cancel")}
                </button>
              </div>
            </Show>
          </div>
        )}
      </For>
    </CollabSection>
  )
}
