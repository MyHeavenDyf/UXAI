# OctoAgent 项目与会话管理 M4-06 验收与发布说明

- 日期：2026-12-20
- 分支：`feat/octoagent-project-session-mgmt`
- 基线：`dev @ f9d9c89f974d9adbf7686bb612b00c48006ad58f`
- 固定运行时：`bun@1.3.13`
- 结论：**M4-06 当前验收未关闭；M4 阶段门未关闭。** 已形成发布候选与明确残留清单，不能按“10 节全部通过、无未关闭 P0”发布。

## 1. 已通过范围

| 范围 | 证据 |
|---|---|
| M0/M1/M2/M3 各阶段门 | 对应 M0..M3 进度/验收记录；本分支持续通过 |
| M4-01 迁移统计、重试、UI | `test/sidebar/migration.test.ts`、`test/server/global-sidebar-read.test.ts` |
| M4-02 旧侧栏桥、默认工作区、草稿、旧项目顺序 | `test/sidebar/project.test.ts`、`pages/make/sidebar.test.ts`、`sidebar-v2.test.tsx` |
| M4-03 开关往返 | `test/sidebar/scope.test.ts`、`test/server/global-sidebar-read.test.ts` |
| M4-04 Insight V2/新建页/旧 key | `sidebar-v2.test.tsx`、`new-page.test.tsx`、`legacy-drafts.test.ts`、`global-sidebar-read.test.ts` |
| M4-05 当前系统 macOS 路径/目录/构建 | `test/sidebar/platform.test.ts`、`path.test.ts`、`project.test.ts`；桌面 build/package 成功；Windows/UNC 实机不声明 |
| 服务端侧栏 | `44 pass / 0 fail`，`550 expect()` |
| 服务端全局路由 | `5 pass / 0 fail`，`253 expect()` |
| 客户端 DOM（V2/新建页） | `19 pass / 0 fail`，`137 expect()` |
| 客户端非 DOM | `6 pass / 0 fail`，`26 expect()` |
| prompt 回归 | `76 pass / 0 fail`，`347 expect()` |
| SDK | 已执行 `bun ./packages/sdk/js/script/build.ts` 重建 |
| 构建/打包 | `packages/desktop` build 成功；dev dmg/zip 生成（未签名、未启动） |

## 2. 验收矩阵当前状态

- T01/T02/T04/T07/T08/T15/T16：M2 阶段已通过；T04 的新建/草稿主流程由 V2 新建页与服务端草稿覆盖。
- T05/T06/T09/T10/T11/T14：M3 阶段已通过；T14 的 V2 能力与 Studio/Pattern 旧侧栏回归保留。
- T12/T17：M4-01 迁移/冲突用例通过。
- T18：M4-02/M4-03 开关、草稿、默认工作区、旧项目顺序与旧 key 用例通过。
- T03/T07/T08/T14（Insight）：M4-04 客户端与服务端用例通过。
- T09/T10（当前系统）：M4-05 macOS 用例通过；Windows 实机未执行。
- T13：服务端侧栏/路由 0 实例断言持续通过。
- **T04/T08/T14 的旧会话 composer 兼容路径**：旧 MakePage/旧 Insight 的会话输入草稿/附件仍以 localStorage 为主，未完成服务端化；这是未关闭 P0。

## 3. 未关闭项

### P0

1. **旧 MakePage 会话 composer 草稿/附件同步未完成服务端化。** 会话页切换/重启仍只依赖 localStorage；M2-06 已登记的 MakePage 附件同步仍欠。新会话 V2 页已服务端化，但不能代表旧会话页。
2. **旧 Insight 会话 composer 的 localStorage 会话草稿未迁移。** M4-04 的新建页/新侧栏已服务端化；旧会话页 composer 仍是 `octo:insight:prompt:*` 主路径。旧 key 导入到服务端不代表该页面的主存储切换。

### P1/验证缺口

- 扩展 `./octoapp` 基础测试存在 39 个既有 Studio/Insight/预览/设置记忆失败，未与本次侧栏改动建立因果，但全量验收不能宣称干净通过。
- 真实浏览器内存/主线程采样未完成（M3 指标来自自动化和 happy-dom）。
- 归档对话框当前只搜索已加载页，未走服务端归档全文搜索。
- `loadMore` 并发上限、写入与事件触发摘要刷新重叠未进一步统一。
- Studio/Pattern/旧 Make fallback 的旧 `session.update` 写路径仍在，M4-02 只完成了兼容桥的读/草稿/项目顺序部分。
- Studio 临时草稿在并行 DOM 下有既有 flake。
- 真实 macOS 目录选择器授权弹窗、键盘/焦点/屏幕阅读器手工证据未补齐；Windows/UNC 实机按用户要求未执行。

## 4. 发布边界

- `OCTO_SIDEBAR_V2_SCOPES` 默认空，默认关闭；灰度顺序仍为内部 `make` → Design/Make 放量 → `make,insight`。
- 关闭开关不删除/回滚新表数据；旧侧栏继续读取旧表与旧实例 API。
- 旧数据不删除、不覆盖；旧 key 保留；迁移/项目顺序 marker 可重入。
- 当前不具备“10 节全部通过、无未关闭 P0”的发布条件。M4 阶段门仍未关闭。

## 5. 剩余动作

1. 将旧 MakePage/旧 Insight 会话 composer 的文本、附件、切换/重启恢复切到服务端草稿并补测试（先关闭 P0）。
2. 全量 DOM 39 个失败逐项建立基线/责任人；或至少证明与本改动无关并登记。
3. 补真实浏览器内存/主线程采样与归档全文搜索/loadMore 并发/摘要刷新合并。
4. 更新发布说明后重新执行 M4-06 验收与 M4 阶段门；当前不得标记完成。
