# 定时任务(Scheduled Task)使用指南

一个能力,两条入口:**对话中创建**(模型调用 `schedule_create` / `schedule_delete` / `schedule_list` 工具,带用户确认)与 **HTTP API 手动创建**。两条路径写同一份 `schedule_task` 记录,由同一个 per-directory 调度器执行。

## 基础约定

| 项 | 说明 |
|---|---|
| 地址 | `http://localhost:4096`(`serve` 默认端口) |
| 鉴权 | 设置了 `OPENCODE_SERVER_PASSWORD` 时走 HTTP Basic(用户名固定 `opencode`,密码为该环境变量值);未设置则无鉴权(启动时会警告) |
| 实例路由 | 请求头 `x-opencode-directory: /绝对路径`(或查询参数 `?directory=`)——**任务归属于该目录**;不传则路由到默认实例 |

## HTTP API

### 创建 `POST /schedule`

```bash
curl -X POST http://localhost:4096/schedule \
  -H 'content-type: application/json' \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test' \
  -d '{
    "name": "构建检查",
    "prompt": "运行 bun typecheck,汇报失败的文件和错误摘要",
    "schedule_kind": "cron",
    "schedule": "7 * * * *"
  }'
```

请求体字段:

| 字段 | 必填 | 说明 |
|---|---|---|
| `prompt` | ✅ | 任务本体。**必须自包含**:到点在新会话中无交互执行,要写清路径、要跑的命令、汇报什么 |
| `schedule_kind` | ✅ | `once` / `interval` / `cron` |
| `schedule` | ✅ | 语义随 kind 变化,见下 |
| `name` |  | 展示名,默认取 prompt 前 60 字符 |
| `agent` |  | 执行会话的 agent——**决定执行会话显示在哪个 surface**(`octo_make` → Design,`octo_insight` → Insight);不传用服务端默认 |
| `model` |  | `{providerID, modelID}` 模型覆盖 |
| `timeout_ms` |  | 单次执行超时,默认 `900000`(15 分钟) |

`schedule` 三种形态:

| kind | 格式 | 示例 | 行为 |
|---|---|---|---|
| `once` | 未来 epoch **毫秒**时间戳字符串 | `"1765292400000"` | 执行一次后任务转 `paused`(保留记录) |
| `interval` | 秒数字符串,**最小 60** | `"3600"` | 固定间隔循环 |
| `cron` | 5 字段(分 时 日 月 周),**本地时区**,支持 `*`、`*/n`、`a-b`、逗号列表 | `"*/5 * * * *"`、`"0 9 * * 1-5"` | cron 循环 |

成功 `200`,返回完整任务对象:

```json
{
  "id": "sch_da5f23f58ffe3kOx4NyyjHrlm",
  "name": "构建检查",
  "prompt": "运行 bun typecheck,汇报失败的文件和错误摘要",
  "schedule_kind": "cron",
  "schedule": "7 * * * *",
  "source": "user",
  "status": "enabled",
  "next_run_at": 1765292400000,
  "expires_at": 1767884400000,
  "timeout_ms": 900000,
  "agent": null,
  "directory": "/Users/myheaven/Documents/test",
  "time_created": 1765290000000,
  "time_updated": 1765290000000
}
```

校验失败 `400`:

```json
{ "_tag": "ScheduleInvalidError", "message": "Interval must be integer seconds >= 60: 30" }
```

### 列表 `GET /schedule`

```bash
curl http://localhost:4096/schedule \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test'
```

响应(按创建时间倒序,只含当前目录的任务):

```json
{ "tasks": [ { "id": "sch_...", "name": "构建检查", "status": "enabled", "next_run_at": 1765292400000, "...": "..." } ] }
```

### 删除 `DELETE /schedule/:id`

```bash
curl -X DELETE http://localhost:4096/schedule/sch_da5f23f58ffe3kOx4NyyjHrlm \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test'
```

- 成功 `200` → `{"ok": true}`;未知 id → `404`
- **删除即停止调度**;已产生的执行会话与 `schedule_run` 执行记录**保留作为审计**(会话仍在对应 surface 的会话列表中可见)

## JS SDK

SDK 已重新生成(`@opencode-ai/sdk/v2/client`),三个方法挂在 `client.schedule` 下:

```ts
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client"

const client = createOpencodeClient({
  baseUrl: "http://localhost:4096",
  directory: "/Users/myheaven/Documents/test", // 自动注入 x-opencode-directory
})

// 创建
const task = await client.schedule.create({
  scheduleCreatePayload: {
    name: "构建检查",
    prompt: "运行 bun typecheck,汇报失败项",
    schedule_kind: "interval",
    schedule: "3600",
  },
})

// 列表
const { tasks } = await client.schedule.list()

// 删除
await client.schedule.remove({ id: "sch_da5f23f58ffe3kOx4NyyjHrlm" })
```

## 前端集成示例(octoapp / SolidJS)

结合仓库现有习惯:`useSDK()` 拿到当前目录的 client,`@tanstack/solid-query` 管数据,
`sdk.event` 订阅 schedule 事件做实时刷新(SSE 事件已进 SDK 的 Event 联合类型)。

```tsx
import { useSDK } from "@/context/sdk"
import { createQuery, useMutation, useQueryClient } from "@tanstack/solid-query"
import { createSignal, For, Show, onCleanup } from "solid-js"
import type { ScheduleTask } from "@opencode-ai/sdk/v2/client"

const KIND_OPTIONS = ["interval", "cron", "once"] as const

// 定时任务管理面板:列表 + 创建 + 删除 + 事件驱动实时刷新
export function SchedulePanel() {
  const sdk = useSDK()
  const queryClient = useQueryClient()

  const tasks = createQuery(() => ({
    queryKey: ["schedule", sdk.directory],
    queryFn: async () => (await sdk.client.schedule.list()).tasks ?? [],
  }))

  // 实时刷新:任务生命周期(created/deleted/paused)与每次执行(run.finished)
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["schedule"] })
  onCleanup(() => sdk.event.on("schedule.created", invalidate))
  onCleanup(() => sdk.event.on("schedule.deleted", invalidate))
  onCleanup(() => sdk.event.on("schedule.paused", invalidate))
  onCleanup(() => sdk.event.on("schedule.run.finished", invalidate))

  const [form, setForm] = createSignal({
    name: "",
    prompt: "",
    schedule_kind: "interval" as (typeof KIND_OPTIONS)[number],
    schedule: "3600",
  })

  const create = useMutation(() => ({
    mutationFn: () =>
      sdk.client.schedule.create({
        scheduleCreatePayload: {
          name: form().name || undefined,
          prompt: form().prompt,
          schedule_kind: form().schedule_kind,
          schedule: form().schedule,
          // 继承当前 surface 的 agent,执行会话会出现在本 surface 的会话列表里
          // agent: "octo_make",
        },
      }),
    onSuccess: invalidate,
  }))

  const remove = useMutation(() => ({
    mutationFn: (id: string) => sdk.client.schedule.remove({ id }),
    onSuccess: invalidate,
  }))

  return (
    <div class="flex flex-col gap-4 p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (form().prompt.trim()) create.mutate()
        }}
        class="flex flex-col gap-2"
      >
        <input
          placeholder="任务名(可选)"
          value={form().name}
          onInput={(e) => setForm("name", e.currentTarget.value)}
        />
        <textarea
          placeholder="要执行的 prompt(必须自包含:路径、命令、汇报什么)"
          value={form().prompt}
          onInput={(e) => setForm("prompt", e.currentTarget.value)}
        />
        <div class="flex gap-2">
          <select
            value={form().schedule_kind}
            onChange={(e) => setForm("schedule_kind", e.currentTarget.value as (typeof KIND_OPTIONS)[number])}
          >
            <For each={KIND_OPTIONS}>{(kind) => <option value={kind}>{kind}</option>}</For>
          </select>
          <input
            placeholder="3600 / '*/5 * * * *' / epoch-ms"
            value={form().schedule}
            onInput={(e) => setForm("schedule", e.currentTarget.value)}
          />
        </div>
        <Show when={create.isError}>
          <span class="text-critical">{String((create.error as Error)?.message ?? "创建失败")}</span>
        </Show>
        <button type="submit" disabled={create.isPending}>
          创建定时任务
        </button>
      </form>

      <ul class="flex flex-col gap-1">
        <For each={tasks.data ?? []}>
          {(task: ScheduleTask) => (
            <li class="flex items-center justify-between rounded-lg px-3 py-2">
              <div class="min-w-0">
                <div class="truncate">{task.name ?? task.prompt.slice(0, 60)}</div>
                <div class="text-text-weak">
                  {task.schedule_kind} · {task.schedule} ·{" "}
                  {task.status === "enabled"
                    ? `下次 ${new Date(task.next_run_at).toLocaleString()}`
                    : "已暂停"}
                </div>
              </div>
              <button onClick={() => remove.mutate(task.id)} disabled={remove.isPending}>
                删除
              </button>
            </li>
          )}
        </For>
      </ul>
    </div>
  )
}
```

事件 payload 形态(订阅进阶用法):

| 事件 | 类型 | payload |
|---|---|---|
| `schedule.created` / `schedule.deleted` | SyncEvent(落库可回放) | `{taskID, info: ScheduleTask}` |
| `schedule.paused` | SyncEvent | `{taskID, reason: "expired" \| "completed"}` |
| `schedule.run.started` | BusEvent | `{taskID, runID}` |
| `schedule.run.finished` | BusEvent | `{taskID, runID, status: "success" \| "error" \| "skipped", error?}` |

## 调度语义速查

- **执行**:每 1 秒 tick;到点在新的 headless 会话中执行 prompt(标题 `Scheduled: <name>`),会话归属由 `agent` 决定
- **并发**:上一轮未跑完 → 本轮记 `skipped` 跳过
- **漏跑**:错过的触发只补跑最近一次(catch-up-once),不逐个补
- **过期**:循环任务 30 天自动转 `paused`;`once` 跑完即转 `paused`
- **超时**:单次执行默认 15 分钟,超时记 error
- **可靠性**:claim 用 IMMEDIATE 事务原子抢占,多进程共享同一数据库也不会双发;执行会话与 run 记录在任务删除后保留
- **安全**:对话创建的任务冻结创建会话的权限快照,运行会话 deny `schedule` / `question` / `plan` 权限(headless 无交互、防止任务自我增殖)
