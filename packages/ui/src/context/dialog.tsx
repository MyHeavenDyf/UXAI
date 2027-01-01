import {
  createContext,
  createEffect,
  createRoot,
  createSignal,
  getOwner,
  onCleanup,
  type Owner,
  type ParentProps,
  runWithOwner,
  useContext,
  type JSX,
} from "solid-js"
import { Dialog as Kobalte } from "@kobalte/core/dialog"
import { makeEventListener } from "@solid-primitives/event-listener"

type DialogElement = () => JSX.Element
type DialogOptions = { dismissible?: boolean }

type Active = {
  id: string
  node: JSX.Element
  dispose: () => void
  owner: Owner
  onClose?: () => void
  setClosing: (closing: boolean) => void
  dismissible: boolean
}

const Context = createContext<ReturnType<typeof init>>()

/**
 * C23: a presence exit that never completes can leave the overlay mounted with
 * an inline `pointer-events: auto`, which blocks every click on the page and
 * never heals itself (M16 第十批记录).
 *
 * With no dialog open such an overlay is an orphan. It is neutralized rather
 * than removed, because its owner may still hold the node and a later cleanup
 * would fail on a detached child.
 */
export function neutralizeOrphanDialogOverlays(root: ParentNode = document): number {
  const overlays = root.querySelectorAll<HTMLElement>('[data-component="dialog-overlay"]')
  overlays.forEach((overlay) => {
    overlay.setAttribute("data-orphan", "true")
    overlay.style.pointerEvents = "none"
    overlay.style.display = "none"
  })
  return overlays.length
}

/**
 * C23: neutralizing keeps the node, so the trigger sequence still leaves an
 * element behind. Once the presence exit window has passed, an overlay that is
 * still mounted has no owner left and is removed. Kobalte's own cleanup uses
 * `element.remove()`, which is a no-op on a detached node, so removing here
 * cannot break a later cleanup.
 */
export function removeOrphanDialogOverlays(root: ParentNode = document): number {
  const overlays = root.querySelectorAll<HTMLElement>('[data-component="dialog-overlay"]')
  overlays.forEach((overlay) => overlay.remove())
  return overlays.length
}

/** Presence exits are short; this is the window after which a mounted overlay is an orphan. */
const ORPHAN_REMOVE_DELAY = 300

function init() {
  const [active, setActive] = createSignal<Active | undefined>()
  const timer = { current: undefined as ReturnType<typeof setTimeout> | undefined }
  const lock = { value: false }

  onCleanup(() => {
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = undefined
    active()?.dispose()
  })

  const close = (force = false) => {
    const current = active()
    // A protected dialog is not user-dismissible, but its owner may still close it
    // programmatically (for example after a forced login succeeds).
    if (!current || (!force && !current.dismissible) || lock.value) return
    lock.value = true
    current.onClose?.()
    current.setClosing(true)

    const id = current.id
    if (timer.current !== undefined) {
      clearTimeout(timer.current)
      timer.current = undefined
    }

    timer.current = setTimeout(() => {
      timer.current = undefined
      current.dispose()
      if (active()?.id === id) setActive(undefined)
      lock.value = false
      // C23: nothing is open any more, so a surviving overlay is an orphan that
      // would keep intercepting clicks.
      if (!active()) {
        neutralizeOrphanDialogOverlays()
        setTimeout(() => {
          if (!active()) removeOrphanDialogOverlays()
        }, ORPHAN_REMOVE_DELAY)
      }
    }, 100)
  }

  createEffect(() => {
    if (!active()) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      close()
      event.preventDefault()
      event.stopPropagation()
    }

    makeEventListener(window, "keydown", onKeyDown, { capture: true })
  })

  const show = (element: DialogElement, owner: Owner, onClose?: () => void, options?: DialogOptions) => {
    // Immediately dispose any existing dialog when showing a new one
    const current = active()
    if (current && !current.dismissible) return
    if (current) {
      current.dispose()
      setActive(undefined)
    }
    // C23: the disposed dialog can leave its overlay behind; the new dialog
    // mounts its own, and a leftover one would stack a second blocking layer.
    neutralizeOrphanDialogOverlays()
    setTimeout(() => {
      // The new dialog owns its own overlay by now; whatever is still mounted
      // belongs to the disposed one.
      const overlays = document.querySelectorAll<HTMLElement>('[data-component="dialog-overlay"]')
      overlays.forEach((overlay) => {
        if (overlay.getAttribute("data-orphan") === "true") overlay.remove()
      })
    }, ORPHAN_REMOVE_DELAY)

    if (timer.current !== undefined) {
      clearTimeout(timer.current)
      timer.current = undefined
    }
    lock.value = false

    const id = Math.random().toString(36).slice(2)
    let dispose: (() => void) | undefined
    let setClosing: ((closing: boolean) => void) | undefined

    const node = runWithOwner(owner, () =>
      createRoot((d: () => void) => {
        dispose = d
        const [closing, setClosingSignal] = createSignal(false)
        setClosing = setClosingSignal
        return (
          <Kobalte
            modal
            open={!closing()}
            onOpenChange={(open: boolean) => {
              if (open) return
              close()
            }}
          >
            <Kobalte.Portal>
              <Kobalte.Overlay data-component="dialog-overlay" onClick={() => close()} />
              {element()}
            </Kobalte.Portal>
          </Kobalte>
        )
      }),
    )

    if (!dispose || !setClosing) return

    setActive({ id, node, dispose, owner, onClose: onClose ?? current?.onClose, setClosing, dismissible: options?.dismissible !== false })
  }

  return {
    get active() {
      return active()
    },
    close,
    show,
  }
}

export function DialogProvider(props: ParentProps) {
  const ctx = init()
  return (
    <Context.Provider value={ctx}>
      {props.children}
      <div data-component="dialog-stack">{ctx.active?.node}</div>
    </Context.Provider>
  )
}

export function useDialog() {
  const ctx = useContext(Context)
  const owner = getOwner()

  if (!owner) {
    throw new Error("useDialog must be used within a DialogProvider")
  }
  if (!ctx) {
    throw new Error("useDialog must be used within a DialogProvider")
  }

  return {
    get active() {
      return ctx.active
    },
    show(element: DialogElement, onClose?: () => void, options?: DialogOptions) {
      const base = ctx.active?.owner ?? owner
      ctx.show(element, base, onClose, options)
    },
    close(force?: boolean) {
      ctx.close(force)
    },
  }
}
