import { createStore } from "solid-js/store"

export function createApprovalDraft(
  project: () => string,
  defaultFor: (directory: string) => boolean | "pending",
  worktree?: () => string | undefined,
) {
  const directory = () => {
    const target = worktree?.()
    return !target || target === "main" || target === "create" ? project() : target
  }
  const [choice, setChoice] = createStore<{ directory?: string; creating?: boolean; value?: boolean }>({})
  const creating = () => worktree?.() === "create"
  const value = () => (choice.directory === directory() && choice.creating === creating() ? choice.value : undefined)
  const accepting = () => value() ?? defaultFor(directory())

  return {
    get value() {
      // A new worktree has no target directory until creation. Carry over the displayed choice.
      if (!creating()) return value()
      const current = accepting()
      return current === "pending" ? undefined : current
    },
    get accepting() {
      return accepting()
    },
    set(value: boolean | undefined) {
      setChoice({ directory: directory(), creating: creating(), value })
    },
  }
}
