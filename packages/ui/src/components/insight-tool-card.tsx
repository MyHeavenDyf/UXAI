import type { ToolPart } from "@opencode-ai/sdk/v2"
import { createMemo, createResource, For, Index, Match, Show, Switch, type JSX } from "solid-js"
import { useData } from "../context"
import { BashOutput } from "./bash-output"
import { Icon } from "./icon"
import { belongsToSubtask, insightCall, insightStatus } from "./insight-tool-groups"

const states = { failed: "失败", running: "运行中", cancelled: "已取消", done: "完成" }
const nativeDetails = new Set(["edit", "write", "apply_patch", "websearch", "webfetch", "glob", "grep", "list"])

type CardProps = {
  calls: ToolPart[]
  expanded: Record<string, boolean>
  toggle: (id: string, open: boolean) => void
  syncSubtask: (id: string) => Promise<void>
  renderTool: (call: ToolPart) => JSX.Element
}

function Header(props: { calls: ToolPart[]; open: boolean; toggle: () => void }) {
  const call = createMemo(() => insightCall(props.calls[0]))
  const status = createMemo(() => {
    const values = props.calls.map(insightStatus)
    if (values.includes("failed")) return "failed"
    if (values.includes("running")) return "running"
    if (values.includes("cancelled")) return "cancelled"
    return "done"
  })
  return (
    <button type="button" data-slot="call-header" aria-expanded={props.open} onClick={props.toggle}>
      <span data-slot="call-label">{call().label}</span>
      <span data-slot="call-summary" title={props.calls.length === 1 ? call().summary : undefined}>
        {props.calls.length > 1 ? `×${props.calls.length}` : call().summary}
      </span>
      <span data-status={status()}>{states[status()]}</span>
      <Icon name="chevron-right" size="small" />
    </button>
  )
}

function Subtask(props: { id?: string; call: ToolPart; output: string; sync: CardProps["syncSubtask"] }) {
  const data = useData()
  const [loaded, { refetch }] = createResource(
    () => props.id,
    (id) =>
      props.sync(id).then(
        () => true,
        () => false,
      ),
  )
  const records = createMemo(() => {
    if (!props.id) return []
    return (data.store.message[props.id] ?? [])
      .filter((message) => message.role === "assistant" && !message.summary && belongsToSubtask(props.call, message))
      .flatMap((message) => data.store.part[message.id] ?? [])
      .filter((part) => part.type === "tool" || (part.type === "text" && part.text.trim()))
  })
  const result = () => props.output.match(/<task_result>([\s\S]*?)<\/task_result>/)?.[1].trim() ?? props.output
  return (
    <>
      <Show when={result()}>
        <pre>{result()}</pre>
      </Show>
      <Show when={props.id && !records().length && loaded.loading}>正在加载子任务记录…</Show>
      <Show when={props.id && !records().length && !loaded.loading && loaded() === false}>
        <button type="button" onClick={() => void refetch()}>
          重新加载子任务记录
        </button>
      </Show>
      <Show when={records().length}>
        <details data-slot="subtask-history">
          <summary>
            <Icon name="chevron-right" size="small" />
            子任务执行记录
          </summary>
          <For each={records()}>
            {(part) => {
              if (part.type === "text") return <pre>{part.text}</pre>
              if (part.type !== "tool") return
              const call = () => insightCall(part)
              return (
                <div>
                  {call().label} {call().summary} · {states[insightStatus(part)]}
                </div>
              )
            }}
          </For>
        </details>
      </Show>
    </>
  )
}

function Details(props: { call: ToolPart } & Pick<CardProps, "renderTool" | "syncSubtask">) {
  const call = createMemo(() => insightCall(props.call))
  const metadata = createMemo(() => {
    const state = props.call.state
    return state.status === "pending" ? undefined : state.metadata
  })
  const output = createMemo(() => {
    const state = props.call.state
    const partial = metadata()?.output
    return state.status === "completed" && state.output ? state.output : typeof partial === "string" ? partial : ""
  })
  const error = () => {
    const state = props.call.state
    if (state.status === "error") return state.error
    if (insightStatus(props.call) === "failed" && typeof metadata()?.exit === "number")
      return `退出码 ${metadata()?.exit}`
  }
  const child = () => {
    const id = metadata()?.sessionId
    return typeof id === "string" ? id : output().match(/^task_id:\s*(ses_[\w-]+)\b/)?.[1]
  }
  return (
    <div data-slot="call-details" data-scrollable>
      <Switch>
        <Match when={call().name === "bash"}>
          <BashOutput command={String(call().input.command ?? metadata()?.command ?? "")} output={output()} />
        </Match>
        <Match when={call().name === "task"}>
          <Subtask id={child()} call={props.call} output={output()} sync={props.syncSubtask} />
        </Match>
        <Match when={nativeDetails.has(call().name) && props.call.state.status !== "error"}>
          {props.renderTool(props.call)}
        </Match>
        <Match when={true}>
          <Show when={Object.keys(call().input).length}>
            <pre>{JSON.stringify(call().input, null, 2)}</pre>
          </Show>
          <Show when={output()}>
            <pre>{output()}</pre>
          </Show>
        </Match>
      </Switch>
      <Show when={error()}>
        <pre>{error()}</pre>
      </Show>
      <Show when={!output() && !error() && insightStatus(props.call) === "running"}>
        <span>正在执行…</span>
      </Show>
      <Show when={!output() && insightStatus(props.call) === "done" && !nativeDetails.has(call().name)}>
        <span>调用完成，未返回文本。</span>
      </Show>
    </div>
  )
}

export function InsightToolCard(props: CardProps) {
  const first = () => props.calls[0].id
  const group = () => "group:" + first()
  const multiple = () => props.calls.length > 1
  // Keep the first call open when a second call turns a single card into a group.
  const open = () => !!props.expanded[multiple() ? group() : first()]
  const toggle = () => {
    const next = !open()
    props.toggle(group(), next)
    if (!multiple()) props.toggle(first(), next)
  }
  return (
    <div data-component="insight-tool-card">
      <Header calls={props.calls} open={open()} toggle={toggle} />
      <Show when={open()}>
        <Index each={props.calls}>
          {(call) => (
            <div data-slot="call-row">
              <Show when={multiple()}>
                <Header
                  calls={[call()]}
                  open={!!props.expanded[call().id]}
                  toggle={() => props.toggle(call().id, !props.expanded[call().id])}
                />
              </Show>
              <Show when={!multiple() || props.expanded[call().id]}>
                <Details call={call()} renderTool={props.renderTool} syncSubtask={props.syncSubtask} />
              </Show>
            </div>
          )}
        </Index>
      </Show>
    </div>
  )
}
