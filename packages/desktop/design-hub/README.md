# ICT Design Hub · V1.0（Octo AI Desktop 内置运行时源码）

> 此目录被 Octo AI Desktop 作为本机 Hub 运行时打包：`predev` / `prebuild` 会通过 `scripts/prepare-design-hub.ts` 把源码复制到 `resources/design-hub` 并安装最小运行时依赖（express / multer / adm-zip），Electron 主进程启动时以子进程拉起 `server.js`。完整桌面端集成说明见 [GIT-SYNC.md](GIT-SYNC.md)。

设计侧发起的团队设计资产与 AI 复用平台。此包为 2026-12-28 内部共建基线，对应 2026-12-26 发布的应用源码。原项目版本为 1.0.0。本次整理调整了 npm 包名、说明、入口和私有发布标记，新增交接文档及清单。

## 第一次运行

建议使用 macOS 或 Linux、Node.js 24 和 npm。在解压目录执行

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm start
```

访问 [本机工作区](http://127.0.0.1:4317/)。首次启动自动创建 data/ 及样例，可用 PORT 和 HUB_DATA 指定独立端口和数据目录。仅监听回环地址，请勿把本机版代理到公网。无需云端账号、模型密钥或真实团队凭证。

建议先打开样例、上传一个测试 ZIP、修改封面并下载，再从右下角提交测试反馈，在本机反馈管理页更新处理状态。本机管理页仅展示本地反馈，完整成员管理由团队服务提供。

## GitHub 同步（可选）

将团队数据仓库（私有 GitHub 仓库）作为本机库的数据目录，实现多人异步同步，角色直接映射 GitHub 仓库权限：

1. 新建私有数据仓库并初始化/克隆到本机（见 [GitHub 同步指南](GIT-SYNC.md)），把 `HUB_DATA` 指向克隆根目录（该目录需包含 `.git`、`db.json`、资源目录与 `covers/`）。Electron 中可通过菜单「选择 Design Hub 数据目录...」、环境变量 `OCTO_DESIGN_HUB_DATA` 或设置项 `designHub.dataDir` 指定。
2. 首次把现有 `data/` 内容放入克隆目录并提交；`sync.js` 会自动补全 `.gitignore`（`*.lock`、`*.new`、`.DS_Store`）。不包含 `.git` 的普通目录会自动回退为纯本机模式。
3. 写操作（上传/编辑/移动/删除/文件夹/反馈等）成功后自动 commit 并 push；启动与每 60 秒执行 `git pull --rebase`，界面左下角「同步」或 `POST /sync` 可手动同步。
4. 角色：GitHub Admin → `admin`、Write → `editor`、Read → `viewer`（只读界面，服务端拒绝 `/edit`、`/upload`、`/feedback`，只拉取不推送）。配置 `GITHUB_TOKEN`/`GH_TOKEN` 时通过 GitHub API 自动识别三种角色；未配置时退回 `git push --dry-run` 探测 editor/viewer。也可用 `HUB_ROLE=admin|editor|viewer` 强制覆盖。
5. 审计：每次操作生成一条 commit（作者取本机 git 身份），并在 `db.json` 的 `security.log` 记录操作者与动作。建议为 `main` 开启分支保护（要求线性历史、禁止 force push、禁止删除分支）。
6. 冲突策略：写入前先拉取，推送失败提示「同步异常」，冲突时只中止 rebase/merge 并保留本机数据，需按 [GitHub 同步指南](GIT-SYNC.md) 手动处理。单个仓库建议控制在 50 MB 内。

## 独立调试

```sh
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
PORT=4317 HUB_DATA=/tmp/ict-hub-data node server.js
```

`HUB_DATA` 指向数据目录；若目录包含 `.git`，自动启用 GitHub 同步（见 [GIT-SYNC.md](GIT-SYNC.md)）。本目录为桌面端内置运行时子集，云端服务（cloud/）、MCP 服务与浏览器测试脚本保留在独立交付包中。

## 代码导航

| 入口 | 用途 |
| --- | --- |
| public/index.html、app.js、style.css | 浏览、分类、搜索、文件夹、详情、上传及反馈 |
| public/admin.*、controls.css | 管理界面和通用控件 |
| server.js、db.js、folders.js | 本机 HTTP、文件索引、权限辅助逻辑 |
| hub-tools.js | 适宽导出和反馈校验 |
| sync.js | 可选 GitHub 私有仓库同步（pull / commit / push / 角色探测） |
