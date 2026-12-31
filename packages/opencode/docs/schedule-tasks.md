# 定时任务(Scheduled Task)使用指南

一个能力,两条入口:**对话中创建**(模型调用 `schedule_create` / `schedule_delete` / `schedule_list` 工具,带用户确认)与 **HTTP API 手动创建**。两条路径写同一份 `schedule_task` 记录,由同一个 per-directory 调度器执行。

**调度规格**:推荐使用**每天 / 每周 / 每月**(必须显式给出时间,每周须给星期几、每月须给几号);另有三种自由形态:`once`(单次)、`interval`(每隔 N 秒)、`cron`(5 字段表达式)。所有时间均按**本地时区**解释。

## 基础约定

| 项 | 说明 |
|---|---|
| 地址 | `http://localhost:4096`(`serve` 默认端口) |
| 鉴权 | 设置了 `OPENCODE_SERVER_PASSWORD` 时走 HTTP Basic(用户名固定 `opencode`,密码为该环境变量值);未设置则无鉴权(启动时会警告) |
| 实例路由 | 请求头 `x-opencode-directory: /绝对路径`(或查询参数 `?directory=`)——**任务归属于该目录**;不传则路由到默认实例 |

## 调度规格(schedule_kind 与必填字段)

| kind | 必填字段 | 语义 | 自动过期 |
|---|---|---|---|
| `daily` | `time`(HH:MM) | 每天指定时刻执行 | 90 天 |
| `weekly` | `days`(1=周一…7=周日的数组)+ `time` | 每周指定几天执行 | 182 天 |
| `monthly` | `day`(1-31)+ `time` | 每月指定几号执行(短月缺该日时跳过当月) | 365 天 |
| `once` | `run_at`(ISO 8601) | 单次执行,完成后任务转 `paused`(保留) | — |
| `interval` | `seconds`(最小 60) | 自由间隔,每隔 N 秒 | 30 天 |
| `cron` | `expr`(5 字段表达式) | 自由 cron:`分 时 日 月 周`,支持 `*`、`*/n`、`a-b`、逗号列表 | 90 天 |

缺失必填字段会被 400 拒绝并给出明确提示(如 `weekly schedule requires days (1=Monday … 7=Sunday)`)。

## HTTP API

### 创建 `POST /schedule`

```bash
# 每周一、三、五 09:30 执行
curl -X POST http://localhost:4096/schedule \
  -H 'content-type: application/json' \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test' \
  -d '{
    "name": "每周构建检查",
    "prompt": "运行 bun typecheck,汇报失败的文件和错误摘要",
    "schedule_kind": "weekly",
    "days": [1, 3, 5],
    "time": "09:30"
  }'

# 每月 15 号 09:00
curl -X POST http://localhost:4096/schedule ... \
  -d '{"prompt":"月度审计...","schedule_kind":"monthly","day":15,"time":"09:00"}'

# 每天 08:00
curl -X POST http://localhost:4096/schedule ... \
  -d '{"prompt":"每日简报...","schedule_kind":"daily","time":"08:00"}'

# 单次(必须未来时间)
curl -X POST http://localhost:4096/schedule ... \
  -d '{"prompt":"明天提醒...","schedule_kind":"once","run_at":"2026-12-11T09:00:00"}'
```

其余可选字段:

| 字段 | 说明 |
|---|---|
| `name` | 展示名,默认取 prompt 前 60 字符 |
| `agent` | 执行会话的 agent——**决定执行会话显示在哪个 surface**(`octo_make` → Design,`octo_insight` → Insight);不传用服务端默认 |
| `model` | `{providerID, modelID}` 模型覆盖 |
| `timeout_ms` | 旧版兼容字段，调度器忽略该值 |
| `prompt` | **必填**,任务本体。必须自包含(到点在新会话中无交互执行:写清路径、要跑的命令、汇报什么) |

成功 `200`,返回完整任务对象:

```json
{
  "id": "sch_da5f23f58ffe3kOx4NyyjHrlm",
  "name": "每周构建检查",
  "prompt": "运行 bun typecheck,汇报失败的文件和错误摘要",
  "schedule_kind": "weekly",
  "schedule": { "kind": "weekly", "days": [1, 3, 5], "time": "09:30" },
  "source": "user",
  "status": "enabled",
  "next_run_at": 1765292400000,
  "expires_at": 1772598000000,
  "timeout_ms": 0,
  "agent": null,
  "directory": "/Users/myheaven/Documents/test",
  "time_created": 1765290000000,
  "time_updated": 1765290000000
}
```

校验失败 `400`:

```json
{ "_tag": "ScheduleInvalidError", "message": "weekly schedule requires days (1=Monday … 7=Sunday)" }
```

### 列表 `GET /schedule`

```bash
curl http://localhost:4096/schedule \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test'
```

响应(按创建时间倒序,只含当前目录的任务):

```json
{ "tasks": [ { "id": "sch_...", "name": "每周构建检查", "schedule_kind": "weekly", "schedule": { "kind": "weekly", "days": [1,3,5], "time": "09:30" }, "status": "enabled", "next_run_at": 1765292400000, "...": "..." } ] }
```

### 删除 `DELETE /schedule/:id`

```bash
curl -X DELETE http://localhost:4096/schedule/sch_da5f23f58ffe3kOx4NyyjHrlm \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test'
```

- 成功 `200` → `{"ok": true}`;未知 id → `404`
- **删除即停止调度**;已产生的执行会话与 `schedule_run` 执行记录**保留作为审计**(会话仍在对应 surface 的会话列表中可见)

### 启用/暂停 `PATCH /schedule/:id/status`

```bash
curl -X PATCH http://localhost:4096/schedule/sch_da5f23f58ffe3kOx4NyyjHrlm/status \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test' \
  -H 'content-type: application/json' \
  -d '{"enabled": false}'
```

- 成功 `200` → `{"ok": true}`;重新启用时重算 `next_run_at`,计划已过 → `400`

### 立即运行 `POST /schedule/:id/run`

```bash
curl -X POST http://localhost:4096/schedule/sch_da5f23f58ffe3kOx4NyyjHrlm/run \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test'
```

- 成功 `200` → `{"ok": true}`;worker 在 ≤1s 内经正常 claim 路径执行(事务防并发双跑)
- 语义是**计划外补跑**:触发后 `next_run_at` 按"严格晚于当前时刻"重算,不影响既定的下次调度;`once` 任务触发即视为已消费
- 暂停/过期/执行中的任务 → `400`(message 说明原因)

### 重命名 `PATCH /schedule/:id/name`

```bash
curl -X PATCH http://localhost:4096/schedule/sch_da5f23f58ffe3kOx4NyyjHrlm/name \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test' \
  -H 'content-type: application/json' \
  -d '{"name": "每周构建检查 v2"}'
```

- 成功 `200` → `{"ok": true}`;名称两端空白会被裁剪,裁剪后为空 → `400`

### 编辑 `PATCH /schedule/:id`

部分更新:**缺省字段保留原值**,计划字段与存量 spec 合并(只改时间不必重发 days/expr);`model`/`agent` 传 `null` 表示清除覆盖、缺省保留。改动计划时按合并后的 spec 重算 `next_run_at`(任务状态不动——启停仍走 status 端点);`schedule_kind` 变化会按新 kind 重置过期窗口。发出 `schedule.updated` 事件,客户端实时刷新。

```bash
# 只改时间:每周一三五 → 10:30
curl -X PATCH http://localhost:4096/schedule/sch_da5f23f58ffe3kOx4NyyjHrlm \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test' \
  -H 'content-type: application/json' \
  -d '{"time": "10:30"}'

# 换频率 + 清除模型覆盖
curl -X PATCH http://localhost:4096/schedule/sch_da5f23f58ffe3kOx4NyyjHrlm ... \
  -d '{"schedule_kind": "daily", "time": "08:00", "model": null}'
```

- 成功 `200` 返回更新后的完整任务对象;未知 id → `404`;计划校验失败(缺必填字段、`once` 的 `run_at` 已过期等)→ `400`
- 纯改名/prompt 编辑不做计划校验——已执行过的 `once` 任务(存量 `run_at` 在过去)也能只改文案;要重新调度须给出新的 `run_at`

### 执行历史 `GET /schedule/history`

```bash
curl http://localhost:4096/schedule/history \
  -H 'x-opencode-directory: /Users/myheaven/Documents/test'
```

响应包含最近 200 条记录和所有仍在执行的任务，按开始时间倒序排列。

```json
[ { "id": "sru_...", "task_id": "sch_...", "name": "每周构建检查", "status": "success", "started_at": 1765292400000, "session_id": "ses_...", "agent": "octo_insight" } ]
```

- `session_id` 指向该次执行创建的会话(可跳转查看);执行会话被删除后为 `null`,记录本身保留作审计
- `task_id` 为所属任务 id:执行会话 → 任务的映射(会话头部的定时任务入口、侧栏分类都靠它)
- `agent` 为任务的 agent,决定执行会话在哪个 surface;前端据此路由跳转(`octo_make` → `/make`,其余 → `/insight`)

## JS SDK

SDK 已重新生成(`@opencode-ai/sdk/v2/client`),方法挂在 `client.schedule` 下:
`create` / `list` / `update` / `remove` / `setEnabled` / `runNow` / `rename` / `history`。

```ts
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client"

const client = createOpencodeClient({
  baseUrl: "http://localhost:4096",
  directory: "/Users/myheaven/Documents/test", // 自动注入 x-opencode-directory
})

// 每周一三五 09:30
const task = await client.schedule.create({
  scheduleCreatePayload: {
    name: "每周构建检查",
    prompt: "运行 bun typecheck,汇报失败项",
    schedule_kind: "weekly",
    days: [1, 3, 5],
    time: "09:30",
  },
})

// 列表
const { tasks } = await client.schedule.list()

// 立即补跑一次(不影响既定调度)
await client.schedule.runNow({ id: "sch_da5f23f58ffe3kOx4NyyjHrlm" })

// 重命名
await client.schedule.rename({ id: "sch_da5f23f58ffe3kOx4NyyjHrlm", name: "每周构建检查 v2" })

// 部分更新(缺省字段保留原值;model/agent 传 null 清除覆盖)
await client.schedule.update({ id: "sch_da5f23f58ffe3kOx4NyyjHrlm", scheduleUpdatePayload: { time: "10:30" } })

// 执行历史(含 task_id/session_id 与任务 agent,可跳转到对应 surface 的执行会话)
const runs = await client.schedule.history()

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

const KIND_OPTIONS = ["daily", "weekly", "monthly", "once", "interval", "cron"] as const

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
    schedule_kind: "weekly" as (typeof KIND_OPTIONS)[number],
    time: "09:30",
    days: [1, 3, 5],
    day: 15,
    run_at: "",
    seconds: 3600,
    expr: "",
  })

  // 按 kind 决定要提交哪些显式字段;缺字段服务端会 400 并给出明确提示
  const create = useMutation(() => ({
    mutationFn: () =>
      sdk.client.schedule.create({
        scheduleCreatePayload: {
          name: form().name || undefined,
          prompt: form().prompt,
          schedule_kind: form().schedule_kind,
          ...(form().schedule_kind === "daily" || form().schedule_kind === "weekly" || form().schedule_kind === "monthly"
            ? { time: form().time }
            : {}),
          ...(form().schedule_kind === "weekly" ? { days: form().days } : {}),
          ...(form().schedule_kind === "monthly" ? { day: form().day } : {}),
          ...(form().schedule_kind === "once" ? { run_at: form().run_at } : {}),
          ...(form().schedule_kind === "interval" ? { seconds: form().seconds } : {}),
          ...(form().schedule_kind === "cron" ? { expr: form().expr } : {}),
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
          <Show when={form().schedule_kind !== "once" && form().schedule_kind !== "interval" && form().schedule_kind !== "cron"}>
            <input
              placeholder="09:30"
              value={form().time}
              onInput={(e) => setForm("time", e.currentTarget.value)}
            />
          </Show>
          <Show when={form().schedule_kind === "weekly"}>
            <input
              placeholder="1,3,5(周一=1…周日=7)"
              value={form().days.join(",")}
              onInput={(e) => setForm("days", e.currentTarget.value.split(",").map(Number).filter(Boolean))}
            />
          </Show>
          <Show when={form().schedule_kind === "monthly"}>
            <input
              type="number"
              placeholder="15"
              value={form().day}
              onInput={(e) => setForm("day", Number(e.currentTarget.value))}
            />
          </Show>
          <Show when={form().schedule_kind === "once"}>
            <input
              placeholder="2026-12-11T09:00:00"
              value={form().run_at}
              onInput={(e) => setForm("run_at", e.currentTarget.value)}
            />
          </Show>
          <Show when={form().schedule_kind === "interval"}>
            <input
              type="number"
              placeholder="3600"
              value={form().seconds}
              onInput={(e) => setForm("seconds", Number(e.currentTarget.value))}
            />
          </Show>
          <Show when={form().schedule_kind === "cron"}>
            <input
              placeholder="*/5 * * * *"
              value={form().expr}
              onInput={(e) => setForm("expr", e.currentTarget.value)}
            />
          </Show>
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
                  {task.schedule.kind === "daily" && `每天 ${task.schedule.time}`}
                  {task.schedule.kind === "weekly" && `每周${task.schedule.days.join("、")} ${task.schedule.time}`}
                  {task.schedule.kind === "monthly" && `每月 ${task.schedule.day} 号 ${task.schedule.time}`}
                  {task.schedule.kind === "once" && `单次 ${new Date(task.schedule.run_at).toLocaleString()}`}
                  {task.schedule.kind === "interval" && `每 ${task.schedule.seconds} 秒`}
                  {task.schedule.kind === "cron" && `cron "${task.schedule.expr}"`} ·{" "}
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
| `schedule.created` / `schedule.updated` / `schedule.deleted` | SyncEvent(落库可回放) | `{taskID, info: ScheduleTask}` |
| `schedule.paused` | SyncEvent | `{taskID, reason: "expired" \| "completed"}` |
| `schedule.run.started` | BusEvent | `{taskID, runID}` |
| `schedule.run.finished` | BusEvent | `{taskID, runID, status: "success" \| "error" \| "skipped", error?}` |

## 调度语义速查

- **执行**:每 1 秒 tick;到点在新的 headless 会话中执行 prompt(标题 `Scheduled: <name>`),会话归属由 `agent` 决定
- **并发**:上一轮未跑完 → 本轮记 `skipped` 跳过
- **漏跑**:错过的触发只补跑最近一次(catch-up-once),不逐个补
- **过期**:按 kind 自动过期(daily 90 天 / weekly 182 天 / monthly 365 天 / interval 30 天 / cron 90 天);`once` 跑完即转 `paused`
- **执行状态** 单次运行不限时。任务执行期间保持 `running`，完成后记为 `success`，报错、中断或执行进程退出后记为 `error`。
- **附件**:前端把附件序列化成 `@"绝对路径"` 行拼在 prompt 末尾(创建弹窗维护);执行时 `resolvePromptParts(template, { agent })` 把它们变换成与普通会话相同的 parts 结构——正文剥离附件行、非图片附件聚合为 `[附件]` synthetic 清单、txt/md 与图片按 agent(Insight 内联 / Design 仅清单)保留 FilePart(实现见 `src/session/prompt.ts` 与 `@opencode-ai/core/util/file-attachments`),执行会话里的气泡/文件卡片/缩略图与手动发送一致
- **可靠性**:claim 用 IMMEDIATE 事务原子抢占,多进程共享同一数据库也不会双发;执行会话与 run 记录在任务删除后保留
- **安全**:对话创建的任务冻结创建会话的权限快照,运行会话 deny `schedule` / `question` / `plan` 权限(headless 无交互、防止任务自我增殖)

## 对话路径

在任意 surface 的对话里直接用自然语言创建,例如:
- "帮我创建一个定时任务,**每周一三五早上 9 点半**统计一次 .ts 文件数量并汇报"
- "**每天 8 点**跑一次构建检查"
- "**下个月 1 号 9 点**做一次数据归档"

模型会调用 `schedule_create` 工具并弹出确认(平实复述调度,如"每周一、三、五 09:30")。**如果没说清时间或星期几/几号,模型会先追问,不会自行猜测**。说"删掉它"即可通过 `schedule_delete` 删除。
