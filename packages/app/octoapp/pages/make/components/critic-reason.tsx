import { Show, createSignal, type JSX } from "solid-js"

const LIMIT = 200

/** 评审 / 修改没有完成的原因:报错原文,不改写;较长时先收起,可以展开(SPEC-DES-014 §10.6) */
export function CriticReason(props: { text: string }): JSX.Element {
  const [expanded, setExpanded] = createSignal(false)
  const long = () => props.text.length > LIMIT
  return (
    <span data-critic-reason="" style={{ "overflow-wrap": "anywhere" }}>
      {long() && !expanded() ? `${props.text.slice(0, LIMIT)}…` : props.text}
      <Show when={long()}>
        <button
          type="button"
          class="cursor-pointer"
          style={{ color: "#0a59f7", background: "transparent", border: "none", padding: "0 4px", font: "inherit" }}
          aria-expanded={expanded()}
          onClick={() => setExpanded(!expanded())}
        >
          {expanded() ? "收起" : "展开"}
        </button>
      </Show>
    </span>
  )
}
