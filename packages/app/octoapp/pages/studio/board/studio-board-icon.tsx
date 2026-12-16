import { Match, Switch } from "solid-js"

// Geometry from the canvas reference HTML's I / ic icon set.
const paths = {
  plus: "M12 5v14M5 12h14",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  group: "M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3",
  arrange: "",
  chevron: "m6 9 6 6 6-6",
  horizontal: "M5 6v12M12 6v12M19 6v12",
  vertical: "M6 5h12M6 12h12M6 19h12",
  fullscreen: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7",
  more: "",
  close: "M6 6l12 12M18 6 6 18",
  add: "",
  download: "M12 4v11M7 11l5 5 5-5M5 20h14",
  back: "m15 5-7 7 7 7",
}

export function StudioBoardIcon(props: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      class="studio-board-icon"
      viewBox="0 0 24 24"
      width={props.size ?? 14}
      height={props.size ?? 14}
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <Switch fallback={<path d={paths[props.name]} />}>
        <Match when={props.name === "arrange"}>
          <rect x="4" y="4" width="7" height="7" rx="1.5" />
          <rect x="13" y="4" width="7" height="7" rx="1.5" />
          <rect x="4" y="13" width="7" height="7" rx="1.5" />
          <rect x="13" y="13" width="7" height="7" rx="1.5" />
        </Match>
        <Match when={props.name === "more"}>
          <circle cx="5" cy="12" r="1" />
          <circle cx="12" cy="12" r="1" />
          <circle cx="19" cy="12" r="1" />
        </Match>
        <Match when={props.name === "add"}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M12 5v14" />
        </Match>
      </Switch>
    </svg>
  )
}
