# dyf-bridge 内网合并标记 —— 位置存档与删除记录

> 标记格式:`jk-j60099994-replace-with-dyf-bridge-<段名>-start` / `-end` 成对注释,
> 供内网打包流水线向段内注入 WeLink 桥代码(内网版增量不在本仓库)。
> **2026-12-26 已全部删除**(应用户要求废弃该内网开发方案),本文档存档删除前的
> 位置清单,供内网侧同步清理或将来恢复时参照。

## 一、来源提交(恢复标记时的 git 基准)

| 提交 | 日期 | 内容 |
|---|---|---|
| `fb21f19a0` | 2026-11-10 | 主批预埋:server/ipc/preload/设置页/i18n/env/vite 配套(纯注释占位段 + 相关文件格式化) |
| `f6c75a7a4` | 2026-11-10 | electron-builder 配置预埋:files/extraResources 两段 |
| `86ad03ae7` | 2026-11-10 | 修正 `.env.example` 标记为 start/end 成对 |
| `60d2bf641` | 2026-11-10 | 修正设置页标记名拼写(settion → settings) |

恢复任一段:`git show fb21f19a0 -- <文件>`(或 f6c75a7a4 对 builder)可看到插入
位置的上下文。

## 二、删除前位置清单(共 20 段、10 文件、42 行标记注释)

行号为删除前的仓库行号。**「段内内容」列标了代码的段,删除时只移除了首尾两行
标记注释、内容原地保留**(它们是他人/上游的活代码,与内网注入无关)。

### packages/desktop(Electron 主进程 / preload / 构建配置)

| 文件 | 段名 | 删除前行号 | 段内内容 |
|---|---|---|---|
| `src/preload/index.ts` | preload-import | 2-4 | **有代码**:`import type { AsrResultEvent, ... } from "./types"`(AsrResultEvent 为 ljc 语音听写功能加,在标记内演化) |
| `src/preload/index.ts` | preload-api | 149-150 | 空(流水线注入 mcpConfigWrite 等 API 的目标段) |
| `src/preload/types.ts` | types-def | 88-89 | 空 |
| `src/preload/types.ts` | types-api | 352-353 | 空 |
| `src/main/server.ts` | server-import-url | 2-4 | **有代码**:`import { fileURLToPath } from "node:url"`(上游原有) |
| `src/main/server.ts` | server-import-fs | 7-8 | 空 |
| `src/main/server.ts` | server-env | 326-327 | 空(环境变量注入段;紧邻其上是 `if (!env.OCTO_TOOL_SEARCH) env.OCTO_TOOL_SEARCH = "1"`,与标记无关,保留) |
| `src/main/server.ts` | server-config | 339-340 | 空 |
| `src/main/ipc.ts` | ipc-import-jsonc | 12-14 | **有代码**:`import { applyEdits, modify } from "jsonc-parser"` |
| `src/main/ipc.ts` | ipc-import-qrcode | 63-64 | 空 |
| `src/main/ipc.ts` | ipc-handlers | 1533-1534 | 空(IPC handler 注册注入段) |
| `electron-builder.config.ts` | builder-files | 46-50 | **有代码**:plugin-sdk 排除出 asar 的 `files: [...]` 配置及注释 |
| `electron-builder.config.ts` | builder-extra | 96-97 | 空 |
| `electron.vite.config.ts` | vite-define | 134-135 | 空(define 常量注入段) |
| `.env.example` | env-example | 110-111 | 空(示例环境变量注入段) |

### packages/app/octoapp(前端)

| 文件 | 段名 | 删除前行号 | 段内内容 |
|---|---|---|---|
| `components/dialog-settings.tsx` | settings-import | 13-14 | 空 |
| `components/dialog-settings.tsx` | settings-css | 194-213 | **有代码**:设置页 models/mcp/memory 三块滚动条 CSS(18 行) |
| `components/dialog-settings.tsx` | settings-tab | 351-352 | 空(Tab 项注入段,jsx 注释形态) |
| `components/dialog-settings.tsx` | settings-content | 396-397 | 空(设置面板内容注入段,jsx 注释形态) |
| `i18n/zh.ts` | i18n-zh | 1068-1069 | 空 |
| `i18n/en.ts` | i18n-en | 1199-1200 | 空 |

## 三、删除方式与保留物

- 删除命令口径:仅删除**包含 `jk-j60099994-replace-with-dyf-bridge` 的整行**
  (sed 行删除),段内代码、其余标记家族(yjt-pixso / 60062650 / index-1 等他人
  标记)一律未动;
- 5 个含代码段的内容全部原地保留(见上表加粗项),编译/运行/打包行为与删除前等价;
- `src/preload/index.ts` 的 **mcpConfigWrite 按需兜底逻辑保留**(zmliu0904,
  `fc06919e0`):`if (!api.mcpConfigWrite) { api.mcpConfigWrite = (input) =>
  ipcRenderer.invoke("mcp-config-write", input) }`——原本防御"流水线注入同名
  key 与字面量 duplicate key 撞车",标记删除后它成为唯一定义,防御写法维持;
  相关注释已改写并指向本文档;
- 仓库内已验证:无测试、CI、运行时代码引用 `dyf-bridge` 标记(rg 全仓确认)。

## 四、遗留事项(内网侧自理)

1. **内网打包流水线的注入脚本**仍以这些标记为锚点——需同步下线,否则找不到
   锚点会硬报错或静默丢注入功能(脚本不在本仓库,行为未知);
2. **内网 fork 的同名文件**里这些段已含注入内容,下次外网→内网同步合并时每处
   都是「删除 vs 段内修改」冲突,内网侧清理时一并删除可消除;
3. 若将来要恢复标记,基准见 §一;注意 `preload-import`、`server-import-url`、
   `ipc-import-jsonc` 三段是包在**既有 import 行**外面的,恢复时同样只加注释行。
