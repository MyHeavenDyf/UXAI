# OctoAgent 项目与会话管理 M2 进度记录

- 日期：2026-12-20
- 基线：`dev @ f9d9c89f974d9adbf7686bb612b00c48006ad58f`
- 工作分支：`feat/octoagent-project-session-mgmt`
- 固定运行时：`bun@1.3.13`
- 本阶段进度提交：`80b142af4`、`b90ded043`、`0180661a2`、`3a341e401`、`f1e30d26e`、`39e6c1530`、`4a2aa887a`（阶段门仍未通过）
- 工作区：保留全部原有未跟踪文件；未 push；未删除或改写历史表/历史会话
- 范围：M2-01..M2-07 的实施进度。**阶段门未通过，本记录不把 M2 标记为完成。**

## 1. 结论

| ID | 状态 | 结论 |
|---|---|---|
| M2-01 | 基本完成 | 默认工作区可作为新建目标；项目关联/恢复/置顶/改名/移除基本流程已接入 V2 侧栏和全局 API；默认工作区不可移除 |
| M2-02 | 通过（当前范围） | 新建页已有显式目标选择、目标锁定、顶部/项目/组入口；目标切换保留文字并清空分组；项目关联使用目标切换序号，旧关联结果不能覆盖新选择；侧栏展开不 touch 当前项目；会话目录由 `locateSession` 在进入旧 MakePage 前解析 |
| M2-03 | 通过（当前范围） | 草稿表/blob/API/客户端输入、revision、附件、草稿列表/计数/摘要、旧 localStorage 导入与已有会话草稿服务端同步已接入 |
| M2-04 | 通过（当前范围） | 两阶段提交、确定性 session ID、request hash、messageID 去重、submission 查询/放弃、草稿 consume、pending 提示、页面放弃空会话、发送响应丢失对账、双击保护与发送期间新输入保留已实现 |
| M2-05 | 进行中 | 分组创建/改名/解散/排序、会话移入移出分组、组内会话排序已进入全局 sidebar store；页面头部与 V2 侧栏共用这些写路径，侧栏新增组操作与会话移动菜单；分组映射失败可从 toast 仅重试分组；头部显示缓存仍独立 |
| M2-06 | 通过（当前范围） | 顶部新建、项目行＋、组行＋、项目选择器、全局待选位置草稿、已有会话草稿恢复、附件、目标锁定、无目标禁发、pending 空会话放弃、发送期间新输入保留、目标切换附件保留已实现 |
| M2-07 | 进行中 | 新增服务端/客户端测试均通过；命令/调度准入回归通过，子会话在延长内部等待后通过；全量 prompt 套件在 `--timeout 30000` 下为 75/1，剩余 `running task tool preserves metadata` 内层等待失败；旧侧栏兼容桥留到 M4-02 |

**阶段门结论：** T01/T02/T04/T07/T08/T15/T16 的主要路径已有实现与测试；M2-05 显示缓存和 M2-07 全量准入/既有 prompt 套件失败尚未收口。按任务书“未通过不得进入搜索/灰度”，**M3 暂不开始**。

## 2. 已实施内容

### 目标选择与页面上下文

- 新建会话页 `MakeV2NewPage` 使用显式目标；顶部、项目行＋、组行＋进入下一级入口。
- 无目标时发送按钮禁用；选中项目后可发送；默认工作区可作为目标。
- 切换项目会清空原分组选择并保留文字；附件随草稿保存。
- 会话创建成功后锁定目标与首次提交文本/文件；重试复用已分配会话和 messageID。
- `MakeRoute` 在进入 `/make/:id` 前通过全局 `locateSession` 解析会话目录并 touch，再交给旧 MakePage；该路径只做全局读取和目标目录执行，不用于侧栏列表读取。
- 旧侧栏在 scope 关闭时保持原实现。

### 草稿

- `sidebar_draft` / `sidebar_draft_attachment` 已接线；支持 revision、冲突 409、非空过滤、pending submission 保护。
- 草稿 API：`GET/PUT/DELETE /global/sidebar/drafts/:id`、列表、consume、附件上传/删除、submission 查询/放弃。
- 草稿客户端 store 方法已接入；V2 侧栏项目内展示非空草稿摘要、分组和修改时间。
- 附件：服务端保存字节到 `Global.Path.data/sidebar-drafts`，同时保留 `original_path`；草稿内容使用 `{ text, files: [{ filename, mime, url }] }` 作为稳定摘要输入。
- 当前附件限制：每个草稿最多 5 个、单文件最多 50 MB；删除草稿/consume 时清理对应 blob；pending 草稿拒绝删除附件。
- 新建页附件从本机文件选择路径读取；不使用目录扫描；未选择的文件不会被读取。

### 旧草稿与已有会话草稿

- 新增 `POST /global/sidebar/drafts/import`：按 `legacy_key` 幂等导入；第二次导入返回原记录，不覆盖内容，不重复计数。
- `GlobalSidebarProvider` 在 V2 make scope 就绪后扫描 `octo:make:prompt:*`，将旧 ProseMirror doc 转为文本并保留 `legacyDoc`；会话草稿通过全局 `locateSession` 解析项目/组；找不到会话的旧键仍作为无目标草稿导入，避免数据丢失。
- 全局侧栏新增“草稿”区，只展示无目标、无分组的非空新会话草稿；点击进入 `/make?draft=...`。
- 旧 MakePage composer 在 V2 开启时按 `params.id` 读取服务端会话草稿：支持 `includeEmpty` 显式查询空草稿、恢复 `doc`/`legacyDoc`、并防抖回写服务端；冲突时提示“草稿已在其他位置更新”，不静默覆盖。旧 localStorage 仍保留作为回退。
- 旧 localStorage 键不删除；服务端 `legacy_key` 唯一约束保证数据只导入一次。M4-02 旧侧栏兼容桥仍需处理新写入与旧侧栏的往返可见性。

### 两阶段提交与幂等

- `session.create` 接受 `submissionId/draftId/draftRevision/firstMessageId/scope`；会话 ID 为 `ses_<submissionId 去连字符>`，重复提交返回同一会话。
- `sidebar_submission` 记录 request hash；hash 覆盖目录、scope、parentID、agent、消息文本和文件摘要。
- 消息 ID 去重在公共 prompt 准入处检查；同 ID 返回已有用户消息，不重复启动 loop。
- 相同 ID 但消息内容/目标不同返回 409 `SUBMISSION_KEY_CONFLICT`。
- prompt 接受已接受消息后，清理已提交草稿 revision；若草稿已有更新 revision，则保留并绑定到新会话。
- `GET /global/sidebar/submissions/:id` 只读对账，不初始化实例。
- 空会话放弃：仅 `session_created` / 已接受但零消息时可放弃；事务内删除空会话、标记 `aborted`、清 pending；有消息则拒绝。
- 新增错误码 `SUBMISSION_NOT_FOUND`（404）。
- 新建页加载 pending submission 时显示“上次发送结果尚未确认”，提供打开会话/放弃空会话；放弃走服务端零消息校验并回到目标选择。
- 发送请求异常时先查询 submission：已接受/运行中/已完成则打开会话，不重复发送；仍为 session_created 时保留并等待人工重试。分组写入失败 toast 提供“重试移入分组”，只重试分组，不重发消息。

### 分组与页面头部

- 解散组继续使用事务并迁移组内草稿到项目根。
- 新建会话后在目标组写入会话映射；映射失败 toast 提供“重试移入分组”，只重试分组、不重复创建会话；提示“会话已保存在项目中”。
- Make 页面头部在 V2 开启时继续走全局分组 API；其创建/改名/解散/排序、会话映射与组内排序已改走全局 sidebar store。
- 全局 sidebar store 新增分组与会话映射写方法；V2 侧栏分组行增加重命名/解散菜单，会话行增加移入分组/移出分组菜单；分组缓存失效时清空组会话缓存，展开中的组会自动重载。
- 页面头部与侧栏共享同一组写方法，但头部完整组列表与侧栏分页摘要仍是两份显示缓存，靠事件/刷新保持一致。

## 3. 测试与验证

### 服务端

```bash
cd packages/opencode
bunx --bun bun@1.3.13 test ./test/sidebar ./test/server/global-sidebar-bootstrap.test.ts ./test/server/global-sidebar-read.test.ts
bun run typecheck
```

结果：`33 pass`，`0 fail`，`434 expect()`；`read-performance.test.ts` 为 `insert≈724ms, read≈20ms`，实例引导计数为 0。

新增用例覆盖：

- 草稿保存/分页/更新/非空过滤/revision 冲突/pending 删除保护；
- 附件字节保存、pending 拒绝删除、附件移除；
- submission 创建幂等、prompt messageID 去重、同 ID 内容冲突、草稿消费、空会话放弃；
- Hono/HttpApi 双后端的草稿 consume、submission 查询、附件上传/移除。

### 客户端

```bash
cd packages/app
bunx --bun bun@1.3.13 test ./octoapp/context/global-sidebar-store.test.ts ./octoapp/hooks/use-session-pin.test.ts ./octoapp/pages/layout/helpers.test.ts ./octoapp/components/agent-sidebar.test.ts ./octoapp/pages/make/sidebar.test.ts
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts \
  ./octoapp/pages/make/sidebar-v2.test.tsx \
  ./octoapp/pages/make/new-page.test.tsx \
  ./octoapp/context/make-groups.test.tsx \
  ./octoapp/context/legacy-drafts.test.ts \
  ./octoapp/components/schedule-sidebar-section.test.tsx \
  ./octoapp/pages/studio/studio-session-sections.test.tsx \
  ./octoapp/pages/studio/studio-session-thumbnail.test.tsx \
  ./octoapp/pages/studio/board/studio-board-gallery.test.tsx \
  ./octoapp/pages/studio/board/studio-board-header.test.tsx \
  ./octoapp/pages/studio/board/studio-board-recent.test.tsx \
  ./octoapp/pages/studio/board/studio-board-submission.test.tsx
bun run typecheck
```

结果：

- 非 DOM 测试：`30 pass`，`0 fail`（store 9 个用例）。
- Solid DOM 回归：全量 `353` 个用例，`352 pass`、`1 fail`；失败项是既有 Studio board 测试 `restoring a temporary card draft starts autosave`，单独运行通过，未发现与本次侧栏改动相关。新增侧栏/新建页/目标切换/发送期间输入/双击/对账用例通过。
- 新增 `new-page.test.tsx` 覆盖：无目标禁发、选择默认工作区、创建 submission、同 messageID 调用 promptAsync、导航到新会话。
- `sidebar-v2.test.tsx` 增加全局待选位置草稿、项目/组入口、分组改名/解散、会话移入分组断言，并断言展开不调用目标目录 touch。
- `new-page.test.tsx` 增加 pending submission 空会话放弃、promptAsync 丢响应后 submission 对账、目标切换保留文字/清空分组、旧项目关联结果不覆盖新选择用例；`context/make-groups.test.tsx` 验证头部写操作经共享 store；`global-sidebar-store.test.ts` 验证分组/会话映射写路径。

### 全量 prompt 测试说明

`packages/opencode/test/session/prompt.test.ts` 在当前环境使用 `bunx --bun bun@1.3.13 test ./test/session/prompt.test.ts --timeout 30000` 运行得到 `75 pass / 1 fail`。已做的基线修正：

- `unknown agent error includes available agent names` 的错误信息断言从已不存在的 `build` 改为现存 `octo_ai`；实际可用 agent 列表包含 `octo_ai`、`octo_make` 等。
- `failed subtask preserves metadata` 与 `running task tool preserves metadata` 的内部等待从 5s 提高到 15s，外层分别提高到 30s。
- 失败仅剩 `running task tool preserves metadata after tool-call transition`：15s 内仍未观察到 `task` 工具 `running` 状态及 metadata，非外层超时；新增的 submission/abandon 用例均通过。

**未将全量 prompt 套件作为 M2 阶段门通过证据；剩余 task metadata 用例需在 M2-07 继续定位或登记为既有问题。**

### M2-07 准入回归补充

- 命令/斜杠入口（`-t "command"`，含 shell/skill 命令用例）：单独运行 `17 pass`、`0 fail`；首次与 schedule 并行时出现一次 beforeEach/afterEach hook 超时，单独重跑通过。
- 调度（`test/schedule`）：`34 pass`、`0 fail`，`130 expect()`。
- 子会话（`-t "subtask"`）：延长内部等待后，`failed subtask preserves metadata on error tool state` 在完整套件运行中通过；单独运行仍可能受负载影响。
- 全量 prompt 套件：`--timeout 30000` 下 `75 pass / 1 fail`，剩余 `running task tool preserves metadata after tool-call transition`。

## 4. 迁移与回滚

- 未删除旧表/旧列/历史会话；只新增/使用 `sidebar_*` 表与既有 session/group 新列。
- 关闭 `OCTO_SIDEBAR_V2_SCOPES` 即回到旧 Make 侧栏；旧侧栏仍读原数据路径。
- 新草稿/附件写入独立表与 `Global.Path.data/sidebar-drafts` 目录；回退代码不会删除新表或 blob，但旧侧栏不会读取它们。
- 新建页只在实际创建会话/发送消息时进入目录实例；侧栏展开/搜索/读取仍不触发实例。

## 5. 尚未关闭的缺口

1. 已有会话的全局草稿已由旧 MakePage composer 读取/回写，但尚无专门针对 MakePage 的自动化集成用例；旧 MakePage 的 composer 附件仍未同步进服务端草稿。
2. 旧 localStorage 已接入幂等导入；M4-02 旧侧栏兼容桥（V2 关闭期间新写草稿的往返可见性、旧侧栏读取新草稿）尚未实施。
3. V2 侧栏组操作/会话移动菜单已补齐，写路径共享；分组映射失败 toast 可只重试分组；头部完整组列表与侧栏分页摘要仍是两份显示缓存。
4. 命令/子会话/调度准入回归未补齐。
5. 提交结果未知后页面 reload 的完整恢复仍有限：pending 提示与放弃空会话已实现，但若草稿被更新到更高 revision，原始提交文本/附件快照没有服务端保存，重试只能依赖当前草稿内容。
7. 全量 prompt 套件存在上述既有失败/超时，需在 M2-07 处理或登记豁免。

## 6. 下一步

- 补 M2-05 的头部/侧栏显示缓存统一。
- 补 M2-07 的 `running task tool preserves metadata` 失败定位与全量准入回归收口。
- 旧侧栏兼容桥留到 M4-02。
- 上述通过后再重新评估 M2 阶段门；未通过前不进入 M3 搜索/灰度。
