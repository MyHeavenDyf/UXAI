// 定时任务相关的行内图标(设计稿:侧栏分区/行 = 描边时钟,会话头闹钟按钮 = 带双铃
// 的闹钟)。与 sidebar-shell 底部导航的「定时任务」按钮同一视觉家族。
export function IconScheduleClock(props: { size?: number; class?: string }) {
  return (
    <svg
      aria-hidden="true"
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class}
    >
      <circle cx="10" cy="10" r="6.6" />
      <path d="M10 5.6v4.6l3 2.8" />
    </svg>
  )
}

export function IconScheduleAlarm(props: { size?: number; class?: string }) {
  return (
    <svg
      aria-hidden="true"
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class}
    >
      <circle cx="10" cy="10" r="6.6" />
      <path d="M10 5.6v4.6l3 2.8M3.3 4.7l2-2M14.7 2.7l2 2M5.8 15.4l-1.6 1.8M14.2 15.4l1.6 1.8" />
    </svg>
  )
}
