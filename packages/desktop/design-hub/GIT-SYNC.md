# ICT Design Hub · Git 私有仓库同步指南（GitHub / Gitee）

本机 Hub 可选地把**数据目录本身**变成 Git 仓库来同步团队资源。代码仓库与数据仓库分离：每台机器运行自己的本机 Hub，只有数据仓库通过 Git 托管平台（GitHub / Gitee）的私有仓库同步。

## 1. 数据仓库布局

数据仓库根目录就是 `HUB_DATA`，里面应包含：

```
<数据仓库根目录>/
  db.json                # 资源索引、文件夹、反馈、security.log
  <资源 id>/<序号>       # 上传的文件内容
  covers/<uuid>.jpg      # 自定义封面
  .gitignore             # 同步引擎自动确保包含 *.lock、*.new、.DS_Store
  .git/                  # 必须存在，否则同步功能自动关闭
```

不要提交 `node_modules/`、应用源码或 `.env*`；数据仓库只放团队资源数据。建议每个仓库控制在 **50 MB** 以内。

## 2. 首次初始化团队数据仓库

准备 Git 身份（提交记录里的作者就是审计里的操作人）：

```sh
git config --global user.name "张三"
git config --global user.email "zhangsan@example.com"
```

方式一：从现有本机数据创建：

```sh
# 把现有 data/ 内容放入一个独立目录
mkdir -p ~/ICT-Design-Hub-Data
cp -R /path/to/ICT-Design-Hub-v1.0/data/. ~/ICT-Design-Hub-Data/

cd ~/ICT-Design-Hub-Data
git init -b main
printf '*.lock\n*.new\n.DS_Store\n' > .gitignore
git add -A
git commit -m "初始化团队设计资源库"
git remote add origin <仓库地址，例如 https://gitee.com/<org>/<repo>.git 或 git@github.com:<org>/<repo>.git>
git push -u origin main
```

方式二：GitHub / Gitee 上已有数据仓库时，直接克隆：

```sh
git clone git@github.com:<org>/<repo>.git ~/ICT-Design-Hub-Data
```

## 3. 在 Octo AI Desktop 中启用

**默认自动配置**：如果未显式选择/配置过数据目录，桌面端首次启动 Hub 时会自动 clone 团队数据仓库
`https://gitee.com/anyexiake/ccae-data-store.git` 到 Electron `userData/design-hub-data`，
完成后左下角自动出现「同步」按钮。若该目录里已有旧的本地数据，会重命名备份为
`design-hub-data.local-<时间戳>` 后再放入仓库内容；clone 失败则退回纯本机模式，不阻塞应用启动。

- 自定义仓库：环境变量 `OCTO_DESIGN_HUB_REPO=https://gitee.com/<org>/<repo>.git`
  （或 Electron store 的 `designHub.repoUrl`）；设为 `off` / `none` 可关闭自动 clone。
- 手动指定目录：菜单栏 **Octo AI → 选择 Design Hub 数据目录...** 选择含 `.git` 的克隆目录，
  或设置环境变量 `OCTO_DESIGN_HUB_DATA=/path/to/repo`（等价于 store 的 `designHub.dataDir`）。
  一旦显式指定过数据目录，后续不再自动 clone。
- Windows / Linux 目前没有该菜单项，直接依赖自动 clone，或设置上述环境变量。
- Windows 需要安装 Git for Windows 并确保 `git` 在 PATH 中；写入推送前需配置好 Gitee
  凭证（Git Credential Manager 会在首次推送时提示登录并缓存）。
- 独立运行 Hub 时：`HUB_DATA=~/ICT-Design-Hub-Data npm start`。

同步行为：

- 启动时、每 60 秒定时、以及每次写操作前执行 `git pull --rebase`。
- 每次写操作（上传、编辑、移动、删除、文件夹、反馈）保存后自动 `git add -A && git commit && git push`。
- 点击左下角「同步」或 `POST /sync` 可手动拉取、提交、推送，并重新探测角色。
- 界面显示「同步异常」、`GET /sync` 返回 `lastError` 时，按第 6 节处理冲突。

## 4. 角色与 GitHub 权限对应

不启用云端账号或 trial，直接使用 GitHub 仓库原生权限：

| GitHub 仓库权限 | Hub 角色 | 界面能力 |
| --- | --- | --- |
| Admin | `admin` | 可读写；设置 `GITHUB_TOKEN` / `GH_TOKEN` 自动识别，或 `HUB_ROLE=admin` |
| Write | `editor` | 浏览、上传、编辑、移动、删除 |
| Read | `viewer` | 只读界面，仅拉取，不提交/推送；本地服务端拒绝 `/edit`、`/upload`、`/feedback` |

- 启动时探测角色：配置了 `GITHUB_TOKEN` 或 `GH_TOKEN`（对该仓库有读取权限即可）时调用 GitHub API 读取 `permissions`，可区分 `admin` / `editor` / `viewer`；未配置 token 时退回 `git push --dry-run`，成功为 `editor`，权限错误为 `viewer`（Git 协议无法区分 GitHub Admin 与 Write）。
- 可用 `HUB_ROLE=admin|editor|viewer` 强制覆盖角色（适合测试或固定只读机器）。
- Git 认证需提前配置好：推荐 SSH key；使用 HTTPS 时配置 git credential helper 或 PAT。应用内设置 `GIT_TERMINAL_PROMPT=0`，不会弹出终端交互。

## 5. 分支保护与审计

建议在 GitHub 仓库 **Settings → Branches / Rulesets** 对 `main` 配置：

- 开启 **Require linear history**（要求线性历史，匹配 `pull --rebase` 工作流）。
- 开启 **Do not allow force pushes / 禁止强制推送**。
- 开启 **Restrict deletions / 禁止删除分支**。
- **不要**强制要求 Pull Request 审核，否则本机自动 push 会被拒绝。

审计信息来自两处：

1. 每次操作形成一个 Git commit，`git log --stat` 可查看谁在何时改了什么；提交作者取自本机 `git config user.name`。
2. `db.json` 内的 `security.log` 记录最近 1000 条操作（操作者、动作、目标），随数据一起同步。

### 可选 CI：检查 50 MB 上限与凭证泄漏

在数据仓库中添加 `.github/workflows/check-data.yml`（只读检查，不阻断正常同步需要的话可以不设为必需检查）：

```yaml
name: check-data-repo
on: [push, pull_request]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Check repo size <= 50 MB
        run: |
          total=$(du -sb --exclude=.git . | cut -f1)
          echo "worktree size: $total bytes"
          test "$total" -le 52428800
      - name: Check for credentials
        run: |
          if git grep -nEI \
            '(ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN (RSA |OPENSSH |EC )?PRIVATE KEY-----|xox[baprs]-[A-Za-z0-9-]{10,})' \
            -- . ':!.github'; then
            echo "发现疑似凭证，请移除后再提交"
            exit 1
          fi
```

## 6. 冲突与异常处理

同步为异步协作，极少数两人同时修改同一资源时可能发生 Git 冲突：

- 同步引擎遇到冲突会 `git rebase --abort` / `git merge --abort`，**不会丢弃本机未提交的数据**；本地未提交更改或未跟踪文件阻止拉取时也会原样保留并报告同步异常，需手动处理。
- 若提示本地有未提交更改，可先在数据仓库手动 `git add -A && git commit -m "本地更改"` 或在 Hub 中点击「同步」提交后再继续；若提示 rebase 冲突，按下面步骤处理：

```sh
cd ~/ICT-Design-Hub-Data
git status
git pull --rebase
# 编辑冲突文件（通常是 db.json；二进制资源用 git checkout --theirs/--ours 选择）
#   DB 侧按 revision/更新时间保留各自的资源条目，或与同事确认后保留一份
git add -A
git rebase --continue   # 若没有进行中的 rebase 则用 git commit
git push
```

- 处理完成后回到 Hub 点击「同步」或重启应用，状态恢复即可。
- **不要**在未确认前执行 `git reset --hard`、`git checkout -- .` 或删除 `.git`，否则可能丢失未推送的本地上传。
- 离线时会自动退避重试（30 秒内不重复拉取）；恢复网络后点击「同步」或等待下一轮定时同步。
