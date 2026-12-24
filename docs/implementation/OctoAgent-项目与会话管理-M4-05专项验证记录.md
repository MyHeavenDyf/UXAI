# OctoAgent 项目与会话管理 M4-05 专项验证记录

- 日期：2026-12-20
- 分支：`feat/octoagent-project-session-mgmt`
- 当前系统：macOS（Darwin 25.6.0，x64）
- 固定运行时：`bun@1.3.13`
- 范围：用户明确 Windows/UNC 双平台证据不需要，随后要求在当前系统完成 M4-05 专项验证。因此本记录只声明 macOS 当前系统结果，不声明 Windows 实机通过；Windows/UNC 的路径规范化保留为平台无关单测。

## 1. 结论

M4-05 当前系统（macOS）通过：T09/T10 的路径、目录、软链接、独立 worktree、离线、无权限、移除/重加/恢复、目录选择取消均有自动化证据；桌面构建和 dev 打包成功。Windows/UNC 实机、真实授权弹窗、键盘/屏幕阅读器手工验收未执行，不纳入本结论；M4-06 发布说明继续记录该边界。

## 2. T09 路径与项目归属

- 同名不同路径、空格/中文/符号：`test/sidebar/platform.test.ts` 创建两个同名但路径不同的目录并分别关联，断言两个项目、两个 pathKey；`5 pass / 22 expect()`。
- 软链接与独立 worktree：同一规范路径经软链接关联返回 existing 并复用项目 ID；另一个 git worktree 保持独立项目。
- 离线路径：关联后删除目录，`probe` 返回不可用，项目记录仍保留；`normalizeSidebarPath` 不假装存在；探测期间 `InstanceLoadMonitor` 为 `{loads:0,bootstraps:0}`。
- Windows 盘符/大小写、UNC 规范化：沿用 `test/sidebar/path.test.ts` 的平台参数单测，通过；未在 Windows 实机执行。

## 3. T10 目录管理与恢复

- 无权限目录：将目录设为不可读后 `associate` 返回 `PROJECT_PATH_UNAVAILABLE`；恢复权限并由用户新建可读目录后可正常关联。
- 用户主动新建目录：`fs.mkdir` 创建后关联成功。
- 移除/重加/恢复：移除后再次关联同一路径返回 hidden 并复用原项目 ID；restore 后重新可见。
- 重定位保留旧路径：沿用 `test/sidebar/project.test.ts` 的重定位、历史路径保留、会话/组不迁移覆盖用例，通过。
- 活动任务阻止移除：沿用服务端待确认任务的移除阻断用例，通过。
- 目录选择器取消：V2 侧栏点击“＋ 新建项目”后选择器返回空值，不触发项目关联/导航，测试通过。旧侧栏按用户要求不提供新建项目入口。
- 离线保留与历史路径：沿用现有路径/项目回归，不删除文件，不自动回退执行。

## 4. 构建与打包

- 桌面构建：`bun run build`（packages/desktop）成功，`✓ built in 39.19s`；输出 `out/main`、`out/preload`、`out/renderer`。
- dev 打包：`CSC_IDENTITY_AUTO_DISCOVERY=false bun run package:dev` 成功，生成：
  - `packages/desktop/dist/mac/Octo Agent Dev.app`
  - `packages/desktop/dist/octo-desktop-mac-x64.dmg`
  - `packages/desktop/dist/octo-desktop-mac-x64.zip`
- 产物为未签名 dev 包（跳过 macOS 代码签名）；本轮未启动/重启该包或现有 app/server。正式签名、notarization 与安装验证留 M4-06 发布说明。
- 现有 dev app 当前未设置 `OCTO_SIDEBAR_V2_SCOPES`，因此走旧侧栏；旧侧栏只保留默认工作区兼容入口，不提供新建项目入口。V2 入口仍由该开关控制。

## 5. 性能记录

沿用 50 项目 / 每项目 10 组 / 15,000 会话的 M3-07 样本，同一 macOS 环境：bootstrap P95 `1.24ms`（冷 `4.39ms`）、summary P95 `6.20ms`、group P95 `1.62ms`、search P95 `9.97ms`、activity P95 `0.09ms`、draft P95 `0.88ms`、group CRUD P95 `9.44ms`、remove/restore P95 `1.08ms`；实例加载计数 `{loads:0,bootstraps:0}`。本轮 M4-05 专项新增用例为路径/文件系统验证，不改变侧栏性能路径。

## 6. 复现命令

```bash
# 当前系统 M4-05 新增验证
bunx --bun bun@1.3.13 test ./test/sidebar/platform.test.ts

# 路径/项目回归
bunx --bun bun@1.3.13 test ./test/sidebar/path.test.ts ./test/sidebar/project.test.ts --timeout 30000

# 旧侧栏与 V2 目录选择入口
bunx --bun bun@1.3.13 test ./octoapp/pages/make/sidebar.test.ts
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/pages/make/sidebar-v2.test.tsx

# 构建与 dev 打包
bun run build
CSC_IDENTITY_AUTO_DISCOVERY=false bun run package:dev
```

## 7. 剩余边界

- Windows 实机盘符大小写、UNC、Windows 目录选择器/安装包未执行，不声称 Windows 通过。
- macOS 的真实授权弹窗、目录选择器手动路径、键盘/焦点/屏幕阅读器手工验收未在本轮执行。
- dev 包未签名、未 notarize、未安装启动；正式发布构建在 M4-06 处理。
- M4-04 Insight 作用域启用仍在进行，M4 阶段门未关闭。
