# UI_PARITY.md：与 `origin/dev` 的逐模块 UI 差异账本（M10-I-2）

- 日期：2026-12-18
- 执行者：子代理 `m10-i2`（受 lead 委派）
- 任务书：`docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md` §12 M10-I-2（行 266）、§1.1 P1-06（行 39）、§1.2（行 54、56）
- 性质：**文档 + 只读分析**。未修改任何源码（`packages/**` 未动），未 commit / push / 切分支 / 合并 / 解决冲突。

---

## 0. 本次基线（双方 SHA 与重算结果）

**必须先 fetch 再重算**；本次实际使用：

```bash
docs/goal/deepseek-harness-migration/scripts/dev-sync-recompute.sh
```

输出（exit 0，2026-12-18T16:24:43+0800）：

```
fetched_at   : 2026-12-18T16:24:43+0800
branch       : exp/harness-base-switch
HEAD (pinned): cf2501cd9（第一百零二批刷新；原 pin 3c0271eca 已过期——
产品代码最后一次改动仍是 29a3da8cc，其后仅 docs/scripts 提交，故模块级差异结论不变）
origin/dev (pinned): bd3b92db2（第九十三批 fetch 后；HEAD...origin/dev 差异文件 412）
origin/dev   : 4d1b78a07dbd5fc49582b20ecdb2efa65be15257
merge-base   : aab55d6d88e9ed2ba8537ca394c9fbf941b05c84
ahead/behind : 284 / 209
diff files   : 409 (app/octoapp 183, opencode/src 102)
overlap files: 82
```

| 指标 | M10-I-1（14:45:58，lead 记录） | **本次（16:24:43）** | 变化原因 |
| --- | --- | --- | --- |
| 本分支 HEAD | `02bd77c9c` | **`3c0271eca`** | M10-0 八条已提交（+1 提交） |
| `origin/dev` | `a21551ee0` | **`4d1b78a07`** | dev 在 14:45→16:24 之间**又前进 14 个提交** |
| merge-base | `aab55d6d8` | `aab55d6d8` | 未变 |
| 落后 / 领先 | 195 / 283 | **209 / 284** | dev +14、本分支 +1 |
| `HEAD...origin/dev` 差异文件 | 399 | **409** | — |
| ├ `packages/app/octoapp` | 183 | **183** | 未变 |
| └ `packages/opencode/src` | 98 | **102** | dev +4 |
| 两侧重叠文件 | 79 | **82** | dev +3 |

> **口径警示**：`DEV_SYNC_MATRIX.md` §7 与 `m10/M10-I-1.md` 记录的 195 / 399 / 98 / 79 **在本次 fetch 后已失效**；本文件一律使用上表「本次」列。台账留痕见 `dev-sync-history.tsv` 第 2 行。
>
> `git diff A...B` 是 **merge-base→B** 的单向差异（= dev 侧改动），**不是**两侧差异；本文档中「dev 独有 / 本分支独有」一律用**两侧 tree 直接比对**（`git ls-tree -r --name-only <ref>` + `comm`）与**两侧各自相对 merge-base 的 diff** 得出，不混用两种口径。

dev 在 `a21551ee0..4d1b78a07` 新增的 14 个提交（`git log --oneline a21551ee0..origin/dev`）：

```
4d1b78a07 Merge pull request #1301 from MyHeavenDyf/dev_ghy
5c87e1ce9 fix: 修复Design anchor定位问题
86b0c73d6 Merge pull request #1300 from MyHeavenDyf/dev_dyf_builtin_mcp
5c37a9d43 fix(app): 修复合并 dev 后的两处类型错误,恢复 pre-push 全仓 typecheck
cb39d9da7 fix(server): octo-d2c 内置 MCP 直传 + execute_tool 信封参数守卫
c3af77a1e Merge pull request #1295 from MyHeavenDyf/dev_lizf_test2
3f5b75771 Merge pull request #1294 from MyHeavenDyf/dev_djl
140688e31 fix(memory): 更新记忆类目来源说明文案
5d82b4dd1 feat(studio): 画布生成埋点添加
c1cb5bc6d Merge remote-tracking branch 'origin/dev' into dev_lizf_test2
209b2a80a Merge remote-tracking branch 'origin/dev' into dev_djl
b449b1e87 fix(studio): 修复画布资产库置入报错问题
61dd1a75b fix(memory): 还原项目选择按目录存储，仅保留跨项目会话跳转
1f16d5a53 fix(studio): 画布卡片生成支持并行，修复富文本复制错误展示引用效果
```

**tree 级存在性比对**（范围：`packages/app/octoapp`、`packages/opencode/src`、`packages/core/src`、`packages/desktop/src`）：

```bash
git ls-tree -r --name-only HEAD       -- <上述四目录>   # 3230 个文件
git ls-tree -r --name-only origin/dev -- <上述四目录>   # 3242 个文件
comm -13 <(sort HEAD) <(sort dev)   # dev 独有 106 个
comm -23 <(sort HEAD) <(sort dev)   # 本分支独有 94 个
```

---

## 1. 证据方法与硬性限制

| 项 | 说明 |
| --- | --- |
| 事实来源 | `git fetch origin dev`；`git diff --name-only/--name-status/--stat HEAD...origin/dev` 与 `HEAD origin/dev`（两侧 tree 直接比对）；`git ls-tree -r --name-only <ref> -- <path>`；`git log --oneline --no-merges <merge-base>..origin/dev`；`git show <ref>:<path>` 读两侧源码；`git merge-base --is-ancestor` |
| **未执行** | 本机**未**启动 GUI 做真实用户路径验收，**未**截图、**未**采集运行日志、**未**跑任何测试或 typecheck、**未**做试合并/`merge-tree` 冲突预演。所有「实测」栏一律写 **未执行** 并给出最小验证步骤。 |
| 不得推断 | 「预期」栏来自源码与提交说明的静态判读，**不等于**实机行为；任何"应该会…"均标注为静态判断。 |
| 工作区状态 | 本次执行期间工作区出现**其他代理的未提交源码改动**（`packages/opencode/src/runtime/{approval,memory,event-bridge,model-bridge,service,session-map,task-plan,transport}.ts`、`packages/desktop/scripts/stage-runtime-resources.ts`、`bun.lock`、删除 `packages/octo-task-bridge/*` 等）——**非本代理所为**（本代理只执行 fetch / diff / ls-tree / log / show / grep 与只读脚本）。因此本文档「本分支」一侧的事实一律以 **HEAD 提交（`git show HEAD:<path>` / `git ls-tree HEAD`）** 为准；已对被改动的 `runtime/approval.ts`、`runtime/memory.ts` 逐条按 HEAD blob 复核。 |
| 处置决定 | 只给**建议**（移植 / 按任务书口径集成 / 明确不做 / 待用户裁决）+ 依据；**不替用户拍板**，最终取舍见 `m10/M10-I-2_M10-I-3.md` 的 R-88 五条。 |

---

## 2. 逐模块对照

### 2.1 模型状态（model-status）

| 项 | dev（`4d1b78a07`） | 本分支（`3c0271eca`） |
| --- | --- | --- |
| 存在性 | **整套存在**（服务端 12 文件 + 路由 + SDK + 前端 6 文件） | **完全不存在**（`grep -rn "model-status\|modelStatus" packages/app/octoapp` 无结果；`packages/opencode/src` 无 `model-status/` 目录、无 `util/perf.ts`） |
| 服务端 | `packages/opencode/src/model-status/{classify,config,engine,health,key,manager,probe,providers,reason,redact,schema,speed,tracker}.ts`；`config/model-status.ts`（配置 Schema）；`server/routes/instance/model-status.ts`（`GET /`、`GET /:modelKey`、`POST /refresh`）；`httpapi/groups/model-status.ts` + `handlers/model-status.ts` | 无 |
| 前端 | `context/model-status.tsx`（Provider，`octo.tsx:41` 挂载）、`context/model-status-store.ts`、`components/model-status-indicator.tsx`、`utils/model-status-text.ts`、`utils/model-key.ts` | 无 |
| 用户入口 | 模型选择弹窗 `components/dialog-select-model.tsx:18` 引入 `model-status-indicator` → 每个模型项前的**状态圆点 + Tooltip + 刷新入口**（提交 `e096fc381`「模型选择器状态圆点、Tooltip 与刷新入口」、`235c41244`「刷新入口改用刷新图标」、`314e6c103`「子菜单刷新入口」） | 无入口 |
| 操作步骤（静态） | 打开模型选择弹窗 → 观察各模型圆点颜色/悬停提示 → 点刷新图标触发 `POST /model-status/refresh` | 不适用 |
| 预期（静态判读） | 圆点反映「服务健康 + 响应性能」（`0eaf6d11c`：请求占用不再驱动颜色）；默认 `enabled: true`，每 60s 对 provider 发一次 `GET /models` 轻量探测（并发 3、超时 5s、TTL 150s；`model-status/config.ts` DEFAULTS） | 不适用 |
| 实测 | **未执行**。最小验证步骤：① `git worktree add /tmp/dev-ui origin/dev`（或 `git show origin/dev:<path>` 读码）② 在 dev 工作树 `bun install` 后启动桌面 dev ③ 打开模型选择弹窗，核对圆点/Tooltip/刷新 ④ 抓 `GET /model-status` 与 `model.status.*` SSE 事件 ⑤ 断网/改错 key 观察是否转黄/红 |
| 截图/日志 | **无**（未执行，不得编造） | — |

**关键事实（可复查）**

- dev 侧该线**仍在收敛**：工作区《`docs/goal/OctoAgent 模型闲忙状态感知系统——质量收敛与最终合入长程任务书.md`》§1.3 记录 PR #1270 合入时 **T1/T4 两个 P1 未修复**即进入 dev（行 34-41）。
- 本次复核 `origin/dev`：**T1 仍未关闭**——`model-status/health.ts:125` 仅在 `outcome.modelIds` 存在且未命中时才降级为 `unknown/MODEL_NOT_LISTED`，`modelIds === undefined`（列表不可解析/超限/流读取失败）时仍走到 `:130` 返回 `healthy`（弱探测假绿）。T4 **部分关闭**：`context/model-status.tsx` 已加 `store.version` 快照丢弃（`:72` `ifVersion`）与有上限指数退避（`:46-58`），但 `catch` 仍无条件 `setConnected(false)`（`:79-82`）。
- **移植阻塞点（编译级）**：dev 的 `context/model-status.tsx:52` 与 `:122` 直接读 `globalSDK.connected`；本分支 `context/global-sdk.tsx` **没有** `connected` signal/getter（`grep -n "connected"` 仅命中注释与 `server.connected` 事件名），dev 侧在 `:62` 定义 signal、`:391-392` 暴露 `get connected()`。两侧 `global-sdk.tsx` 同属重叠文件（两侧都改过）。
- 探测会**向每个 provider 发额外请求**（`probe.ts` 的 `GET /models`，`PROBEABLE_NPM` 白名单），默认开启；任务书 §2 明确「不新增推理请求、不扩大探测范围、不输出凭据/正文/隐私到日志」。

**处置决定（建议）**：**按任务书口径集成，不做简单搬运**（依据：任务书 §12 M10-I-5、§1.2 行 56；工作区任务书 §2 边界）。集成前置条件（建议随 M10-C/M10-D 排期）：① 先给本分支 `global-sdk.tsx` 补 `connected`（与 HEAD 的重连循环合并，取两侧并集）；② 至少先关闭 T1（`modelIds` 缺失不得返回 healthy）再合入，否则把已知假绿带进 DSH 分支；③ `model_status.enabled` 默认值与「是否允许自动探测外发请求」列为**待用户裁决**（涉及成本/隐私）；④ speed 颜色反馈属任务书 T8「范围外新增功能」，保留/默认关闭/回退由维护者署名决定（工作区任务书 §2、§8 T8）。

---

### 2.2 Memory

| 项 | dev | 本分支 |
| --- | --- | --- |
| UI 入口 | **两处**：① 侧栏「记忆」图标 → 独立弹窗（`components/sidebar-shell.tsx:6` 引入 `DialogMemory`；`:127-132` 图标项；`:189` `showMemory` 由页面显式开启；`:348-365` 打开弹窗并维护选中态）② 设置 → 记忆（`components/settings-memory.tsx`） | **一处**：仅设置 → 记忆（`dialog-settings.tsx:12` → `settings-memory.tsx`）。`components/sidebar-shell.tsx` 中 `grep -n "memory\|记忆"` **无结果** |
| dev 独有文件 | `components/dialog-memory.tsx`（2041 行）、`components/memory-dialog-store.ts`（268）、`components/memory-message.tsx`（189）、`packages/app/public/memory-sidebar.svg` + `memory-sidebar-active.svg`、`packages/opencode/src/memory/config-reload.ts` | 无（两侧共有 `settings-memory.tsx` / `settings-memory-list.ts` / `settings-memory-toggle.ts`，`git diff HEAD origin/dev` 对后两者无差异） |
| 服务端能力 | `POST /memory`（Create，`:86-89`）、`PATCH /memory/topic/:topic`（Update，`:112-115`）新增；`memory/item.ts` 新增 `scope/title/origin/locked/source/source_session_id/source_session_title` 与 `Input`；`memory/store.ts` 新增 `listScoped`、标题 100/来源 100/内容 2000 字上限、敏感内容拦截、`SaveResult` 原因码、`REASON_MESSAGES`；`memory/persist.ts` 880→1651 行 | `instance/memory.ts` 只有 `GET /`、`DELETE /topic/:topic`、`DELETE /`（`:19/45/85`）；`memory/item.ts` 仅 17 行（`topic/type/content/summary/time_updated`）；`store.ts` 55 行；`persist.ts` 880 行 |
| 用户可见能力（静态） | 手动新增/编辑记忆、标题与内容长度限制、重复标题+内容禁止（`bca42f061`）、用户保护（`locked`：提取批次不得改删）、来源说明、按项目/个人作用域、关联来源会话并可跨项目跳转（`69d45920c` 先确认再切项目）、列表加载圈与空状态、消息提示组件替代 toast | 列表 / 搜索 / 作用域切换 / 删除 / 全景开关；**无手动新增与编辑** |
| 预期（静态判读） | 侧栏记忆弹窗为独立对话框（不占路由），关闭后恢复原选中项 | 只能在设置页管理记忆 |
| 实测 | **未执行**。最小验证步骤：① dev 工作树启动 ② 侧栏点「记忆」→ 弹窗 → 新增/编辑/删除/跨项目跳转 ③ 抓 `POST/PATCH/DELETE /memory` 与 `memory.*` 事件 ④ 核对 100/200 字限制与重复标题拦截 |
| 截图/日志 | **无** | — |

**关键事实（可复查）**

- **两侧分叉且本分支依赖同一批文件**：本分支 DSH 记忆 `packages/opencode/src/runtime/memory.ts:6-8`（HEAD blob 核验）直接 `import { extract } from "@/memory/extract"`、`MemoryStore from "@/memory/store"`、`* as Persist from "@/memory/persist"`——即 **dev 对 `memory/persist.ts`（+1207 行差异）、`store.ts`、`item.ts`、`extract.ts` 的重写会同时改到本分支 DSH 记忆路径**，不是"前端独有"。
- dev 记忆线**仍在收敛**（`140688e31`、`61dd1a75b` 就在本次新增的 14 个提交里；后者「还原项目选择按目录存储，仅保留跨项目会话跳转」说明作用域/项目切换语义刚被回退过一次）。
- 迁移/事务语义：dev `3f64efc74`「迁移恢复防复活、文件系统异常语义、journal 路径安全、项目切换数据隔离」、`87c1c0486`「迁移可恢复事务、clear 保留墓碑并异步化、锁初始化协议、记忆入口显式开关」——本分支 `memory/persist.ts` 无这些机制。
- 本分支另有 `runtime/memory.ts`（780 行，DSH 事件驱动抽取）属**本分支独有**；任务书 S-08 已记其「每次 idle 全量读事件日志且无 single-flight」。

**处置决定（建议）**：**按任务书口径集成（分两步），不整体搬运**。① 服务端 `memory/*`（persist/store/item/extract）属**高风险分叉**：建议先在 DSH 分支单独评审 dev 的可恢复事务/墓碑/锁协议与 `runtime/memory.ts` 的耦合，再决定移植范围（**待用户裁决**）；② 前端 `dialog-memory.tsx` + `memory-message.tsx` + 侧栏入口属纯 UI，**建议移植**，但需注意其依赖 `utils/open-session.ts` / `hooks/use-session-opener.ts`（dev 独有）与 `settings-memory-list.ts` 的既有契约；③ 跨项目跳转与 `61dd1a75b` 的回退说明该语义未稳定，**建议不随 UI 一起合入**，等 dev 收敛。

---

### 2.3 Design 对话（`pages/make`）

| 项 | dev | 本分支 |
| --- | --- | --- |
| 分支对话（fork） | **有**：`pages/make/index.tsx:2723-2748`「在新对话中继续（fork 分支）」→ `sdk.client.session.fork({ …, title: \`分支·${sessionDisplayTitle(sid)}\` })`；`:2754-2797`「接续自」分割线 + 点击跳回来源会话；`components/insight-turn.tsx:559/1333-1337/2173-2182` 分支按钮（`branch.svg`）；服务端 `session.ts` `ForkInput.title` + `forked_from` 列迁移 | **无**：`pages/make/index.tsx` 中 `grep -n "fork\|branch\|分支"` 只命中无关注释；`ForkInput` 无 `title`（`session/session.ts:244-247`），`fork` 签名无 `title`（`:474`），`forkRuntimeSession` 只收 `atSeq/messageID` 并**主动锁定继承父标题**（`runtime/session-view.ts:1401,1428-1439`） |
| 分享 | **有但默认隐藏**：`result-viewer/action-bar.tsx` 分享按钮 + `dialog-share-artifact.tsx`（295 行）+ `utils/share-utils.ts`（135 行）+ `icons/share.svg`；显示条件 `featureVisible(config().features.share ?? false) && !!props.tab.filePath` 且需 `localStorage.uiplusToken`；`subtype-config.ts` 仅**新增了类型字段 `share?: FeatureFlag`，没有任何 subtype 配置它**（`b59c3299d`「关闭分享入口」） | 无（`subtype-config.ts` 无 `share` 字段） |
| 性能/修复 | `5754abfbd` Design Session 加载性能、`145393f5d` 资产库禁用 bug + Session 切换性能、`f30d5696e` @面板文件显示性能、`5c87e1ce9`（本次新增）anchor 定位、`1f7844687` 推送处兼容项目选择为空 | 无对应提交；本分支 `pages/make/index.tsx` 与 dev 差异 37 文件 / +2714 −685 |
| dev 独有 make 文件 | `utils/make-model-bridge.ts`、`utils/make-mount-bridge.ts`、`utils/question-bridge.ts`（question tool ↔ **WeLink** 桥接）、`utils/reply-text.ts`、`utils/share-utils.ts`、`utils/auto-archive.test.ts`、`personal-assistant-runner.tsx`、`icons/{alertb.svg,branch.svg,share.svg,pending.png,ready.png}` | 无 |
| 本分支独有 make 文件 | — | `utils/message-order.ts`、`components/result-viewer/design-plan-renderer.test.tsx` |
| 预期（静态判读） | 回复上「在新对话中继续」可带自定义标题创建分支会话，并在新会话顶部显示「接续自」 | 分支按钮与标题能力缺失（DSH fork 继承父标题） |
| 实测 | **未执行**。最小验证步骤：① dev 工作树启动 ② Design 会话中点某条回复的分支按钮 ③ 核对新会话标题为「分支·<原标题>」、历史截断点正确、「接续自」分割线可跳回 ④ 抓 `POST /session/:id/fork` 请求体是否含 `title` |
| 截图/日志 | **无** | — |

**处置决定（建议）**：① **分支对话 = 待用户裁决**（与 R-88-E 同一个取舍点：DSH runtime fork 是否支持 `title`；若不支持，dev 的 UI 会静默丢标题）；② **分享 = 明确不做**（依据：dev 自身默认关闭 `features.share` 未配置、需 `uiplusToken` 登录、依赖内网 `https://octo.hdesign.huawei.com/design/agent/share/index.html` 与 `OCTO_SHARE_API_URL` 上传，属外发产物能力）；③ 性能/修复类（Session 加载、@面板、anchor 定位、资产库禁用）**建议移植**，但 `pages/make/index.tsx` 在两侧都改过（重叠文件），需按 M10-I-4 的冲突流程处理；④ `question-bridge.ts` 属个人助手线（见 2.8），不随 Design 一起合入。

---

### 2.4 资产与预览

| 项 | dev | 本分支 |
| --- | --- | --- |
| 递归文件索引上限 | `DEFAULT_MAX_RECURSIVE_FILES = 5000`（`artifact-shared.ts:106`）+ **可配置** `artifact.recursive_limit`（`config/config.ts:175-180`；`instance/artifact.ts:84`；`httpapi/handlers/artifact.ts:235`） | `= 500` 硬编码（`artifact-shared.ts:106`），两处路由直接传常量（`instance/artifact.ts:127`、`httpapi/handlers/artifact.ts:265`），`config.ts` 无 `recursive_limit` |
| 其它扫描参数 | 两侧**一致**：depth 24、dirs 2000、duration 5000ms、`RECURSIVE_SCAN_EXCLUDED_DIRS`（node_modules/bower_components/vendor/venv/\_\_pycache\_\_）、`artifact.recursive_exclude` 可配置、`truncated` 透传 | 同 |
| 资产面板 | `design-files/design-files-panel.tsx` 新增 `onAddToNewSession`（「添加到新会话」菜单项，`:1357-1359,1454-1456,1591+`） | 无该入口 |
| 产物刷新/文件 API | `utils/artifact-refresh.ts`、`utils/artifact-file-api.ts` 两侧都改过（重叠文件）；dev 另有 `ac06734bf`「@ 搜索透传截断状态并补强递归扫描」、`b74f5c456`「Session 级递归达到深度上限时返回 truncated」、`1e08b8edb`「修复多会话切换时项目文件列表重复请求」、`2fa74a239`「默认只排除依赖缓存目录并支持配置」 | 两侧 `truncated` 字段均已存在 |
| 预览渲染 | `result-viewer/design-plan-renderer.tsx` dev 侧改动 131 行；本分支独有 `design-plan-renderer.test.tsx`（160 行） | 同文件两侧分叉 |
| 用户入口 | Design 结果查看器工具栏 / 资产面板右键菜单 / `@` 文件搜索 | 同（入口一致，能力与上限不同） |
| 预期（静态判读） | 大仓库 `@` 搜索默认可见 5000 个文件、可通过配置下调；截断时前端可见 `truncated` | 超过 500 即截断 |
| 实测 | **未执行**。最小验证步骤：① 在 >500 与 >5000 文件的仓库分别打开 `@` 文件搜索 ② 核对返回条数、`truncated` 标志与响应体积/渲染耗时 ③ 改 `artifact.recursive_limit` 验证生效 |
| 截图/日志 | **无** | — |

**处置决定（建议）**：**待用户裁决**（R-88-C：500 vs 5000 + 是否可配置）。技术上建议取 dev 的**可配置**形式（两后端必须同源，否则 Hono 与 HttpApi 上限不一致），默认值由用户定；`onAddToNewSession` 与 `@` 搜索截断透传属纯 UI/接口增强，**建议移植**。

---

### 2.5 定时任务（Schedule）

| 项 | dev | 本分支 |
| --- | --- | --- |
| 「在对话中创建」 | **已修**：跳当前 surface 路由主页（`/make` 或 `/insight`，无会话 ID）+ `setNewConversation`，不再预建空会话（`schedule-content.tsx` 差异块；提交 `069c33c85`） | **仍有旧实现**：先 `session.create({ agent })` 再 `navigate(.../${id})`（`schedule-content.tsx:205-215`）→ 落在空白会话页并留一条空会话 |
| 执行历史拉取 | **常驻**：`createResource` key 不含 `historyTab()`（`:68-72`）→ 派生 `runningTaskIds`（`:79`）把「立即运行」置灰（`:395-405`） | **懒加载**：key 含 `historyTab() && …`（`:64-66`）→ 只有打开「执行历史」tab 才拉；无 `runningTaskIds`；「立即运行」仅按 `status !== "enabled"` 置灰（`:360`） |
| 立即运行失败处理 | 捕获「正在执行」→ 友好 toast「任务正在执行中」（`triggerRun`） | `throwOnError: true` + `catch(failure)` → 报错 toast |
| 创建/编辑弹窗 | 附件（`splitTrailingFileAttachments`，`@core/util/file-attachments`）+ 附件卡片；结果发送目的地改为**多选下拉**（`session` / `welink`，welink 仍标「暂未接入」）；执行时间格式校验（`09:23`）；模型 ID 含 `/` 的解析修正；创建成功专用 toast region | 附件以 `@path` 文本追加进 prompt；目的地为单选且 welink `disabled`；无时间格式校验；模型 ID 用 `split("/")` 两段 |
| 模型必选 | **已从"必选"回退为"可选"**：`4aa243cae` 曾强制必选（`请选择模型`），`a1a1ecc34` 撤销并恢复「默认模型」空选项，同时新增服务端最近使用模型落盘 | 可选（空值 = 默认模型；编辑提交 `model: null` 清除覆盖） |
| worker 模型解析 | **建会话前**预解析 `row.model ?? provider.defaultModel()`，失败则 run 直接报错、`session_id` 留空、不留空会话（`schedule/worker.ts:184-206`） | runtime 路径**先建 DSH 会话再选模型**，`model` 缺省时完全不解析（`schedule/worker.ts:186-208` + `runtime/entry.ts:49-69`） |
| null 清除语义 | **丢失**：Hono `...(model ? { model: decode(model) } : { model: model ?? undefined })`（`instance/schedule.ts:209`）——`null` 变成 `undefined`（保留原值），与 validator 的 `nullable().optional()`（"null clears it"）自相矛盾 | **保留**：`...(model === undefined ? {} : { model: model === null ? null : decode(model) })`（`instance/schedule.ts:210-212`） |
| 侧栏分区 / 执行会话索引 | `hooks/use-schedule-sessions.ts` —— **两侧文件逐字节相同**（`diff` 无输出），都常驻拉 `schedule.list + schedule.history` | 同 |
| 服务端 schedule | `schedule/schedule.ts`、`schedule/worker.ts`、`schedule/projectors.ts`、`instance/schedule.ts`、`httpapi/groups|handlers/schedule.ts` **全部为重叠文件**（两侧都改过） | 同 |
| 用户入口 | 顶栏/侧栏「定时任务」分区、`/schedule` 页（已配置 / 执行历史两 tab）、会话头部闹钟入口 | 同 |
| 预期（静态判读） | 「在对话中创建」不产生空会话；执行中任务二次点击被置灰而非报错 | 反之（见上） |
| 实测 | **未执行**。最小验证步骤：① 两侧各启动一次 ② `/schedule` →「在对话中创建」核对是否留空会话 ③ 执行中任务点「立即运行」核对置灰/提示 ④ 编辑任务清空模型后保存，核对 `model` 是否被清除（null 语义）⑤ 抓 `schedule.history` 请求次数 |
| 截图/日志 | **无** | — |

**处置决定（建议）**：① 「在对话中创建」空会话修复、立即运行置灰与友好提示、附件卡片、时间校验、模型 ID 含 `/` 解析 —— **建议移植**（纯 UI/交互，缺陷明确）；② **历史常驻 vs 懒加载 = 待用户裁决**（R-88-D）；③ **模型必选 vs 可选 = 待用户裁决**（R-88-A，注意 dev 已自行回退"必选"）；④ **null 清除语义以本分支为准**（dev 丢失清除语义，属 dev 侧缺陷）；⑤ worker 的"建会话前预解析"在 DSH runtime 路径**不能照搬**（`runBackgroundEntry` 契约不同），需单独设计（见 R-88-A）。

---

### 2.6 Insight

| 项 | dev | 本分支 |
| --- | --- | --- |
| `@` mention 文件 | **按需加载**：`pages/insight/utils/mention-files.ts`（`createMentionFiles`，切会话/文件变动时只替换缓存，旧请求晚到只写回旧会话）；`pages/insight/index.tsx` 去掉 `createResource` 与 `fetchInsightFiles` 常驻调用；提交 `b112e2bf5` | 常驻 `createResource` 拉取（`insight/index.tsx` 差异块） |
| 会话加载失败可见性 | **无**：`insight/index.tsx` 不含 `SessionLoadErrorGate` / `SessionLoadErrorPanel`（dev 侧 import 被移除，差异块可见） | **有**：`components/session-load-error.tsx`（本分支独有，M10-0-6 / AT-18）+ `context/sync-load-error.m10.test.ts`；`insight/index.tsx` 消费 `sync.session.error(id)` |
| 记忆入口 | 侧栏「记忆」图标（`323b3800b`「恢复 Insight/Design 侧栏的记忆入口」） | 无（见 2.2） |
| 跨项目会话跳转 | `utils/open-session.ts` + `hooks/use-session-opener.ts`（dev 独有）；`insight/index.tsx:344-346` `consumePendingSessionJump` 放行守卫 | 无 |
| 权限/提问 | `pages/insight/components/permission-dock.tsx` +27；服务端 `permission/index.ts`（中断 ask 补发 `replied(reject)`、`reply` 返回 boolean 以便路由回 404）、`question/index.ts`（中断补发 `rejected`） | 本分支 `permission/index.ts`、`question/index.ts` **同为重叠文件**；且本分支 `runtime/question.ts:99-101` 依赖 `question.ask({ id, … })` 的**调用方自带 id**，而 dev 已删除该参数（`question/index.ts` 差异块）→ **直接取 dev 会编译失败** |
| 其它 | `conversation-header.tsx`、`mention-popover/index.tsx`、`prosemirror-editor/index.tsx`、`lib/upload.ts`、`sidebar.tsx` 均有改动（部分为重叠文件） | — |
| 用户入口 | Insight 会话页（`/insight`）、`@` 提及面板、侧栏 | 同 |
| 预期（静态判读） | 切会话不再全量重拉 mention 文件；中断的权限/提问弹窗会被撤销 | 会话加载失败有错误态与重试（AT-18）；但无 mention 按需加载 |
| 实测 | **未执行**。最小验证步骤：① 两侧启动 ② 连续切换 3 个含大量产物的 Insight 会话，抓 `fetchInsightFiles` 请求次数与首屏耗时 ③ 断开 sidecar 后重开会话，核对错误态（本分支应有、dev 应无）④ 中断一次 ask，核对弹窗是否自动撤销 |
| 截图/日志 | **无** | — |

**处置决定（建议）**：① `mention-files.ts` 按需加载 —— **建议移植**（性能，dev 已有单测 `mention-files.test.ts`）；② **本分支的 `session-load-error`（AT-18）必须保留，不得被 dev 覆盖**（dev 侧无此能力，属本分支独有 P0 修复）；③ `permission`/`question` 的中断补发与 404 —— **按任务书口径集成并专项复核**（依据：任务书 §1.2「dev 的 permission 改动与本分支 approval/question 桥存在语义交集」；本次已核验 dev 删除了 `question.ask` 的 `id` 入参，与 `runtime/question.ts:99-101` 直接冲突）；④ 跨项目跳转随记忆弹窗一起**暂缓**（见 2.2）。

---

### 2.7 Studio

| 项 | dev | 本分支 |
| --- | --- | --- |
| 差异方向 | **纯 dev 领先**：两侧 tree 比对中 `pages/studio/**`、`core/src/studio*`、`opencode/src/studio/**` **没有任何 "D"（本分支独有）条目**；本分支自 merge-base 起未改过 `pages/studio/**`（不在 82 个重叠文件内） | 停留在 merge-base 状态 |
| dev 独有（新增） | `studio-doodle-edit-dialog.tsx` + `studio-doodle-edit-model.ts`（涂鸦编辑、主体识别，`329726479`/`37fe3dc35`/`7b70bd519`）、`studio-mentions.ts`（`@` 引用，`0c344439d` 风险与校验修复）、`board/studio-board-prompt.tsx`、`board/studio-board-template-input.tsx`、`studio-style-template-parts.tsx`；`core/src/{studio-board-mention,studio-board-template,studio-mentions,studio-style-template}.ts`；4 份 `docs/*.md` 计划；多张 png 资源 | 无 |
| 两侧分叉 | `studio-board-{api,card,composer,header,recent,results,state,video,entry}.tsx/ts`、`studio-composer*.tsx`、`studio-conversation.tsx`、`studio-media.ts`、`studio-style-template-{menu,utils}.tsx/ts`、`turns.ts`、`types.ts`、`studio-video-player.tsx`、多份 css；服务端 `studio/{image-provider,prompt-expansion,prompt-recommendation-state,studio-board-service,studio-service}.ts`、`instance/studio.ts`、`httpapi/handlers/studio.ts`（后两者为重叠文件） | 同文件未改（除重叠文件外） |
| 规模 | `pages/studio + core studio + opencode studio` 两侧差异 **68 文件 / +13084 −1496** | — |
| 用户入口 | Studio 画布（`pages/studio-page.tsx`）、画布卡片、涂鸦编辑弹窗、风格模板菜单、`@` 引用输入 | 同入口，无涂鸦编辑/风格模板/画布 `@` 引用 |
| 预期（静态判读） | 画布卡片可选风格模板、支持并行生成（`1f16d5a53`）、涂鸦编辑带参考图列表、资产库置入不再报错（`b449b1e87`，本次新增） | 无这些能力 |
| 实测 | **未执行**。最小验证步骤：① dev 工作树启动 Studio ② 画布生成卡片 → 选风格模板 → 涂鸦编辑 → `@` 引用 ③ 核对并行生成与撤销/连线残影（`08ec5f3e2`）④ 抓 `studio.*` 接口与埋点（`5d82b4dd1`） |
| 截图/日志 | **无** | — |

**处置决定（建议）**：**建议移植（低冲突）**——依据：本分支未改过 `pages/studio/**`，dev 侧为纯增量；任务书 §1.4 已定「Studio 维持 in-tree，本轮只做产品回归，不改底座」。注意：① `instance/studio.ts` 与 `httpapi/handlers/studio.ts` 属重叠文件，需冲突处理；② dev 的 Studio 视频资源依赖桌面 `renderer-media.ts`（见 2.9）与 `core/src/util/file-attachments.ts`（dev 独有）；③ 埋点（`5d82b4dd1`）涉及外发数据，**建议单独裁决**。

---

### 2.8 个人助手

| 项 | dev | 本分支 |
| --- | --- | --- |
| 存在性 | **dev 独有**：`utils/personal-assistant.ts`（WebSocket 客户端，协议纯函数 + 单测）、`pages/make/personal-assistant-runner.tsx`、`utils/assistantapi.md`、配套 `utils/{make-model-bridge,make-mount-bridge,question-bridge,reply-text}.ts` | **完全不存在**（`grep -rn "personal-assistant\|personalAssistant\|个人助手" packages/app/octoapp` 无结果） |
| 用户入口（静态） | 设置 → 云同步（`components/settings-cloud-sync.tsx:5` 引入 `assistantGreet/assistantUnbind/readAssistantCreateResult/readAssistantPhase`）+ 登录态；`octo.tsx:61` 在 RouterRoot 挂 `PersonalAssistantRunner`（随开关 + 登录态启停）；Make 页 idle 时经 `assistantSend` 推送（`pages/make/index.tsx:161`） | 无入口 |
| 外部依赖（静态判读，来自源码常量） | 硬编码内网地址 `ASSISTANT_WS_BASE = "wss://octo.hdesign.huawei.com/octo-welink-assist"`（`personal-assistant.ts`）；`init` 帧带 `account` + **`mac`**（桌面新增 `get-mac-address` IPC，见 2.9）；pending 状态用**默认浏览器**打开 `webUrl`；每 20s 心跳 | 无 |
| 预期（静态判读） | 登录后可在 WeLink 侧接收模型回复并回推用户消息 | 不适用 |
| 实测 | **未执行**。最小验证步骤：① dev 工作树启动并登录 ② 设置 → 云同步打开个人助手开关 ③ 核对 `init` 握手、浏览器跳转、`send`/`message` 双向与 20s 心跳 ④ 抓 WebSocket 帧与 `get-mac-address` 调用 |
| 截图/日志 | **无** | — |

**处置决定（建议）**：**明确不做（默认）**，除非用户另行裁决。依据：① 任务书 §1.4「插件市场、HMR、浏览器侧栏、Worktree、LiveShare 列为候选扩展——本轮不排期」，个人助手不在 M10 任何阶段条目内；② 涉及**内网硬编码端点 + 采集网卡 MAC 地址 + 默认浏览器跳转**，属隐私/合规与外发数据面，需产品与安全单独裁决；③ 依赖 5 个 dev 独有 make/utils 桥接文件 + `get-mac-address` IPC，移植面不小且与 M10 主线（合入可靠性、DSH 升级、工作台）无耦合。若用户要求做，建议单列里程碑并先做隐私评审。

---

### 2.9 Desktop

| 项 | dev | 本分支 |
| --- | --- | --- |
| 目录列举（安全） | `ipc.ts:1084-1112` `list-directory` = **无授权、无上限、无软链策略**的异步递归 walk（任意 `dirPath`），preload 侧 `listDirectory: (path) => ipcRenderer.invoke("list-directory", path)` | **M9-27 加固版**：`src/main/list-directory.ts`（本分支独有）+ `ipc.ts:158-161` 已授权工作区根登记表（持久化 `authorized-list-roots.json`）+ `:1090-1093` 只允许三类根、字面+realpath 双重归属校验、根内软链一律拒绝；preload 暴露 `listDirectory`（带 `truncated/truncatedBy/limits` 告警）、`listDirectoryDetailed`、`authorizeListRoot` |
| 媒体流 | **dev 独有** `src/main/renderer-media.ts`（mp4/m4v/webm/mov/mp3/m4a/wav/ogg，`Accept-Ranges` + `Range` → 206/416，HEAD 忽略 Range），`windows.ts:31` 引入 | 无 |
| 设备信息 | **dev 独有** `get-mac-address` IPC（`ipc.ts` `networkInterfaces()`，macOS 优先 en0）+ preload `getMacAddress` | 无 |
| 性能 | `9091ce290` markdown 基础解析卸主进程（`packages/ui/src/components/markdown.tsx` 改动）+ 桌面持久化写去抖（`utils/persist.ts`、`utils/persist-desktop-debounce.test.ts`）；`ce72962db` `@` 引用字节数改 `stat-file`、`list-directory` 异步化 | 本分支 `list-directory` 已异步；无 markdown 卸主进程、无写去抖 |
| 打包/校验脚本 | **缺失**：`scripts/stage-runtime-resources.ts`、`verify-packaged-runtime.mjs`、`verify-runtime-resources.ts`、`electron-runtime-smoke.cjs`、`third-party-notices.mjs`、`predev-stale.ts(.test)`、`resources/licenses/*.txt`（GPL-3.0/LGPL-3.0/MPL-2.0/NODE-LICENSE）在 dev tree 中**不存在** | **本分支独有**（DSH 运行时打包与校验链；任务书 S-11 已记 `stage-runtime-resources.ts:34` 默认路径不可复现、`:77` 硬编码 `0.2.2-rc.5`） |
| 侧车环境 | `server.ts` 无 `resolveRuntimeEnv`（dev 侧该 import 与 DSH 开关块被移除，差异块可见） | `src/main/runtime-env.ts`（本分支独有）+ `createSidecarEnv(proxyEnv, userDataPath)` 注入 DSH 环境，运行时缺失时显式 `OPENCODE_RUNTIME=in-tree` |
| 重叠文件 | `package.json`、`src/main/ipc.ts`、`src/main/windows.ts`、`src/preload/index.ts`、`src/preload/types.ts` 两侧都改过 | 同 |
| 用户入口 | 桌面应用本身（文件选择、产物目录、预览/视频播放、设置） | 同 |
| 预期（静态判读） | 视频/音频产物可拖动播放（Range）；大目录遍历不阻塞主进程 | 目录列举有授权与截断边界；无视频 Range 流 |
| 实测 | **未执行**。最小验证步骤：① 两侧打包或 dev 启动 ② 播放 Studio 视频产物并拖动进度（核对 206）③ 在未授权目录调用 `list-directory`（本分支应拒绝、dev 应返回）④ 核对 `get-mac-address` 是否被调用 |
| 截图/日志 | **无** | — |

**处置决定（建议）**：① **`list-directory` 必须以本分支 M9-27 版本为准，不得被 dev 的无授权实现覆盖**（dev 侧为安全回退：任意路径递归枚举，注释自称"等于一个全盘目录枚举器(~/.ssh 也能列)"是本分支对旧实现的描述）；dev 的"异步化"优点可单独移植进加固版；② `renderer-media.ts`（视频 Range）**建议移植**（Studio 视频依赖，纯新增、低风险）；③ `get-mac-address` **明确不做**（仅个人助手使用，见 2.8）；④ markdown 卸主进程与持久化写去抖 **建议移植**（性能，`packages/ui` + `utils/persist.ts`）；⑤ 本分支独有的打包/校验脚本与 `runtime-env.ts` 是 DSH 底座的一部分，**必须保留**。

---

## 3. 汇总：dev 独有 / 本分支独有 / 两侧分叉

### 3.1 dev 独有（106 个文件，四目录范围内；下列为与九个模块相关的代表）

- **模型状态**：`opencode/src/model-status/*`（13）、`config/model-status.ts`、`server/routes/instance/model-status.ts`、`httpapi/{groups,handlers}/model-status.ts`、`app/context/model-status{,-store}.tsx/ts`、`components/model-status-indicator.tsx`、`utils/{model-status-text,model-key}.ts`
- **Memory**：`components/{dialog-memory,memory-message,memory-dialog-store}.tsx/ts`、`memory/config-reload.ts`、`packages/app/public/memory-sidebar{,-active}.svg`
- **Design/资产**：`pages/make/{personal-assistant-runner.tsx,utils/{make-model-bridge,make-mount-bridge,question-bridge,reply-text,share-utils}.ts,components/result-viewer/dialog-share-artifact.tsx,icons/*}`、`core/src/util/file-attachments.ts`
- **Insight**：`pages/insight/utils/mention-files.ts`、`utils/open-session.ts`、`hooks/use-session-opener.ts`
- **Studio**：`studio-doodle-edit-*`、`studio-mentions.ts`、`board/studio-board-{prompt,template-input}.tsx`、`studio-style-template-parts.tsx`、`core/src/studio-{board-mention,board-template,mentions,style-template}.ts`
- **个人助手**：`utils/personal-assistant.ts`、`utils/assistantapi.md`
- **服务端其它**：`provider/recent-model.ts`、`server/event-replay.ts`、`util/{perf,event-loop}.ts`、`agent/prompt/critic_batch.txt`
- **Desktop**：`src/main/renderer-media.ts`

### 3.2 本分支独有（94 个文件，四目录范围内；代表）

- **DSH runtime 全栈**：`packages/opencode/src/runtime/*`（48 个文件：service/session-view/event-bridge/submit-gate/task-plan/dispatch/evidence/overlay/read-model/session-map/submit-receipt/approval/question/memory/model-bridge/transport/profile/portable/migrate-* 等）+ `server/routes/instance/{runtime,agent-tasks,message-inspect,runtime-session-policy}.ts` + `httpapi/{groups,handlers}/{runtime,agent-tasks}.ts`
- **任务中心 UI**：`components/agent-task-center/*`（agent-topology、session-task-plan、task-plan-card、plan-runtime、submit-receipt-status）、`components/{task-list/task-panel,session-load-error,submit-receipt-status}.tsx`、`context/{agent-task,submit-receipt}.ts`、`utils/agent-task-client.ts`
- **Design**：`pages/make/utils/message-order.ts`、`result-viewer/design-plan-renderer.test.tsx`
- **Desktop**：`src/main/{list-directory,runtime-env}.ts(.test)` + 打包/校验脚本（`scripts/{stage-runtime-resources,verify-runtime-resources,verify-packaged-runtime,electron-runtime-smoke,third-party-notices,predev-stale}`、`resources/licenses/*`，这些在四目录范围之外）

### 3.3 两侧分叉（重叠文件 = 82，节选与九模块相关）

`context/{global-sdk,global-sync,sync,local}.tsx`、`global-sync/{queue,session-meta,bootstrap}.ts`、`components/{schedule-content,schedule-create-dialog,schedule-history,schedule-icons,schedule-sidebar-section.test,agent-sidebar,skills-content,titlebar-simple}.tsx`、`hooks/use-schedule-sessions.ts`、`utils/{perf-log,long-task,inflight-cache,child-session-restore,persist}.ts`、`pages/insight/{index,sidebar}.tsx`、`pages/insight/components/conversation-header.tsx`、`pages/make/{index,sidebar}.tsx`、`pages/make/components/{insight-turn,mention-popover,addon-menu,design-files/design-files-panel}.tsx`、`pages/make/utils/{artifact-file-api,artifact-refresh}.ts`、`opencode/src/{schedule/{schedule,worker,projectors},permission/index,question/index,config/config,agent/agent,tool/registry,session/message-v2}.ts`、`server/routes/instance/{schedule,session,studio,artifact,artifact-shared,index}.ts`、`httpapi/{api,server}.ts`、`httpapi/{groups,handlers}/{schedule,artifact,session,studio}.ts`、`sdk/js/src/v2/gen/{sdk,types}.gen.ts`、`desktop/{package.json,src/main/{ipc,windows}.ts,src/preload/{index,types}.ts}`、`bun.lock`。

**已核验的编译级/语义级交叉冲突（本次新增事实）**

1. dev `question/index.ts` **删除**了 `ask({ id })` 的调用方自带 id；本分支 `runtime/question.ts:99-101` 依赖它 → 取 dev 会编译失败。
2. dev `context/model-status.tsx:52,122` 依赖 `globalSDK.connected`；本分支 `global-sdk.tsx` 无该成员 → 取 dev 会编译失败。
3. dev `perf-log.ts` **不导出** `perfLogEnabled`；本分支 `long-task.ts:8` import 它 → 取 dev 的 perf-log 会编译失败。
4. dev `permission.reply` 返回类型 `void → boolean`；本分支 `runtime/approval.ts:224` 忽略返回值（兼容），但路由 404 语义需复核。
5. dev `instance/schedule.ts:209` 把 `model: null` 变 `undefined`（丢失清除语义），与本分支 `:210-212` 冲突。
6. dev `Session.ForkInput` 新增 `title`，本分支 `forkRuntimeSession` 不接受 → 静默丢标题。

---

## 4. 未执行清单（明确标注，不得当作通过）

| 项 | 状态 |
| --- | --- |
| 真实用户路径验收（九个模块全部） | **未执行**（本机未启动 GUI；未截图、未采日志） |
| 两侧测试 / typecheck | **未执行**（本轮为只读文档任务） |
| 试合并 / `git merge-tree` 冲突预演 | **未执行**（`DEV_SYNC_MATRIX.md` §2/§3 旧表仍基于 `e0b2600b4`，本次未重做） |
| 冲突解决 / 合并 / 推送 / 切分支 | **未执行**（纪律禁止） |
| 源码修改 | **无**（`packages/**` 一律未动） |
| 唯一写入 | 本文件（新建）+ `docs/goal/deepseek-harness-migration/m10/M10-I-2_M10-I-3.md`（新建）+ `dev-sync-history.tsv` 追加一行（由 lead 指定的 `dev-sync-recompute.sh` 产生） |

## 5. 复现命令

```bash
# 基线与重算（只读；会 fetch 并追加 dev-sync-history.tsv）
docs/goal/deepseek-harness-migration/scripts/dev-sync-recompute.sh

# dev 侧改动（merge-base → dev，单向）
git diff --name-only HEAD...origin/dev
git diff --name-status HEAD...origin/dev -- packages/app/octoapp

# 两侧 tree 直接比对（模块级"独有"判定）
git ls-tree -r --name-only HEAD       -- packages/app/octoapp packages/opencode/src packages/core/src packages/desktop/src
git ls-tree -r --name-only origin/dev -- packages/app/octoapp packages/opencode/src packages/core/src packages/desktop/src

# 两侧各自相对 merge-base 的改动与重叠文件
MB=$(git merge-base HEAD origin/dev)
git diff --name-only $MB HEAD
comm -12 <(git diff --name-only $MB origin/dev | sort) <(git diff --name-only $MB HEAD | sort)

# 读某一侧源码
git show origin/dev:packages/opencode/src/schedule/worker.ts
git show HEAD:packages/opencode/src/runtime/session-view.ts

# dev 侧提交史（按能力域）
git log --oneline --no-merges $MB..origin/dev --regexp-ignore-case --grep="model-status"
```

---

## 实机验收状态（2026-12-18 复核，lead）

本轮尝试推进 M10-I-2 的「实测」栏，结论：**环境不具备，全部维持「未执行」**。证据（可复查）：

```bash
which agent-browser            # → not found（packages/app/AGENTS.md 推荐的浏览器自动化工具未安装）
ls node_modules/.bin | grep -iE "agent-browser|playwright|puppeteer"   # → 无
npm ls -g --depth=0            # → brew / corepack / npm / opencode-* / pnpm，无浏览器自动化
```

- 本会话**没有 GUI 会话**、**没有浏览器自动化工具**，因此无法做真实用户路径验收、截图或运行日志采集。
- 已具备的替代证据（**不等于实机验收**）：`packages/app` 全量套件 `2034 pass / 278 fail / 3 errors`（与干净基线 1913/278/3 相比**无新增失败**）、`packages/app` typecheck exit 0、`packages/desktop` `241 pass / 0 fail`。
- 因此 G1 的「`UI_PARITY.md` 完成且**无 P0 回归**」当前只能给出**静态 + 自动化**结论：**无自动化可检出的 P0 回归**；**实机 P0 回归未验证**。

**解除 BLOCKED 的最小步骤**（需人工或具备 GUI 的环境）：
1. `bun install` 后在两个工作树（本分支 / `origin/dev`）分别启动桌面 dev（`packages/opencode`: `bun run --conditions=browser ./src/index.ts serve --port 4096`；`packages/app`: `bun dev -- --port 4444`）；
2. 按各模块「最小验证步骤」逐条走查并截图；
3. 把截图/日志路径填回本表「截图/日志」栏，并把「实测」栏由「未执行」改为实测结论。

---

## M11-A-4 处置更新（2026-12-20，第二百一十七批）

Trial merge `0f9721858` / 后续 `844458da4` 已把 dev 功能引入本地 trial 分支（未合入 dev）。本轮不改变「实测」栏仍为未执行的结论，仅更新处置：

| 模块 | 处置 | 证据 |
| --- | --- | --- |
| model-status | 引入（服务端/前端/DSH 事件）；UI 圆点/Tooltip/刷新待 A-6 | 服务端 model-status 套件 190/0；DSH runtime 全量 732/9/0；DSH 路径发出 `model.status.snapshot` |
| Memory | 引入；侧栏入口/弹窗待 A-6 | memory 测试 187/0 内；runtime 全量含 memory 测试 |
| Design fork/接续自 | 引入；`forkRuntimeSession` 支持 `title`；UI 待 A-6 | fork 测试 10/0；A-5 runtime 全量 |
| Studio | 引入；DSH board FK 属 D-R165-1（用户明确不做） | in-tree server 通过；A-5 |
| 个人助手 | 代码随 dev 引入，默认关闭；隐私/合规评审待 A-6 | `settings.tsx` `cloudSyncPush: false`；`get-mac-address` 存在 |
| 分享 | 默认隐藏；隐私评审待 A-6 | `features.share ?? false`；runtime `share: false` |
| 递归索引 | 引入可配置 `artifact.recursive_limit`（默认 5000） | A-5 server in-tree 345/1/5 |
| perf 遥测 | 引入 dev API，生产默认关（D-I4-1） | perf-log 38/0；`perfLogEnabled()` |

**A-6 仍需执行**：用 CDP（`127.0.0.1:9222`）逐模块走查并回填「实测」栏；个人助手/分享/get-mac-address 按 **D-A4-1** 保持默认关闭/隐藏，后续启用个人助手需单独隐私评审。

---

## M11-A-6 实机走查结果（2026-12-20，第二百一十九批）

环境：headless Chrome 159 + CDP `127.0.0.1:9222`；trial app dev `http://localhost:4444`；trial backend `http://127.0.0.1:4096`（in-tree，隔离 XDG）；mock provider `mock/mock-model`。详细记录见 `m11/M11-A-6_ui-walkthrough.md`。

| 模块 | 实测结论 | 证据 |
| --- | --- | --- |
| 模型状态 | **通过**：圆点 `data-availability=available`、Tooltip（provider/model、支持文本、不支持推理、上下文 128,000）、刷新按钮更新 sequence/checkedAt；SSE 捕获 `model.status.check.started/completed/snapshot` 各 4 次 | `m11/evidence/a6/model-status-tooltip.png` |
| Memory | **通过**：侧栏入口、弹窗、新增/保存「A6 UI 记忆测试」、搜索无匹配提示 | `m11/evidence/a6/memory-saved.png`、`m11/evidence/a6/memory-search.png` |
| Design | **部分通过**：会话创建、mock 回复完成、右键菜单含「分享」；fork/「接续自」UI 未触发（有 `fork.test.ts` 10/0 与源码证据） | `m11/evidence/a6/session-context-menu.png` |
| 资产与预览 | **入口通过**：平台/产品资产空态；预览未执行（无资产） | `m11/evidence/a6/assets.png` |
| 定时任务 | **通过**：手动创建弹窗、计划时间、发送至、执行会话、模型选择、提示词、保存/取消 | `m11/evidence/a6/schedule-create.png` |
| Insight | **通过**：模块切换与需求输入 | `m11/evidence/a6/insight.png` |
| Studio | **通过**：对话/画布、新建画布「未命名画布 / 双击画布开启创作 / 100%」、退出；DSH board FK 属 D-R165-1 豁免 | `m11/evidence/a6/studio-board.png` |
| 个人助手/云同步 | **通过（默认关闭）**：设置 → 云同步&推送，开关 `aria-checked=false`；按 D-A4-1 保持默认关 | `m11/evidence/a6/settings-cloud.png` |
| Desktop 专项 | **未执行**：本次为 headless Web；视频/目录授权/窗口安全需 Electron 实机 | — |

**回归**：已走查模块未发现 P0 回归；未登记新 P0。

**未执行**：Design fork/「接续自」实机、资产预览、Desktop 专项（视频/目录授权/窗口安全）、真实 provider 下模型状态。A-6 仍为 WIP。
