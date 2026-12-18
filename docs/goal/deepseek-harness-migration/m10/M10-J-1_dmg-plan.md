# M10-J-1：DMG 打包重试方案（**soak 结束后执行**；本轮仅准备，未执行）

- 日期：2026-12-18　执行者：lead
- 任务书：`docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md` §13 M10-J-1（行 276）
- 约束：**不签名、不公证、不发布、不推送**；产物只写 `packages/desktop/dist`（未跟踪目录）。
- 前置：**8 小时 soak 结束后**再执行（避免与 soak 抢 CPU/IO 污染内存曲线）。

## 1. 现状与历史失败

| 项 | 事实 | 证据 |
| --- | --- | --- |
| 本轮已验证 | `--dir` 打包全链路通过（staging → build-node → verify-runtime-resources → electron-vite → `electron-builder --dir` → verify-packaged-runtime，`PACKAGED_RUNTIME ok true`） | `m10/M10-A-10.md`、`TEST_MATRIX.md` §31 |
| 历史失败 1 | `dmg-builder@1.2.0` 的 dmgbuild 进程以 `ERR_ELECTRON_BUILDER_CANNOT_EXECUTE` 退出（macOS **26.6.2 x64**，提示 python3.14 helper 无法执行） | `RISK_REGISTER.md` R-58 |
| 历史失败 2 | dmg-builder 创建 `/Applications` 符号链接时报 `OSError: [Errno 28] No space left on device`；直接 `hdiutil create` 亦失败（记为「环境限制」） | `RELEASE_CHECKLIST.md` §12–§13 |
| 本机环境 | **macOS 26.5 arm64**（`sw_vers` 26.5 / `uname -m` = arm64），磁盘可用 1.7 TiB | 本轮实读 |

**结论**：历史失败发生在**另一台机器（26.6.2 x64）**，本机（26.5 arm64）失败模式可能不同，**值得重试**；若仍失败，按 §3 的 hdiutil 兜底并如实记录。

## 1.1 产物现状（本轮实读，2026-12-18）

| 路径 | 时间 | 说明 |
| --- | --- | --- |
| `packages/desktop/dist/mac-arm64/Octo Agent Dev.app` | **12-18 16:44** | 本轮 M10-A-10 的 `--dir` 产物；`Contents/Resources/runtime-manifest.json` 列出 **7 个插件**（`octo-runtime` / `octo-model-bridge` / `octo-tool-bridge` / `octo-mcp-bridge` / `octo-agent-presets` / `octo-agent-persona` / `octo-agent-tools`），**不含 `octo-task-bridge`** ✓ |
| `packages/desktop/dist/octo-desktop-mac-arm64.dmg` | **12-16 10:10**（952 MB） | **旧产物**，早于 M10 全部改动，**不得作为本轮证据**；重试必须覆盖或另存 |
| `packages/desktop/dist/octo-desktop-mac-arm64.zip` | 12-17 18:43 | 同为旧产物 |

## 2. 步骤 1：标准 electron-builder DMG（不签名）

```bash
cd packages/desktop
# 复用已验证的 dev 渠道流程；关闭身份自动发现与发布，避免触发签名/公证/上传
CSC_IDENTITY_AUTO_DISCOVERY=false OCTO_CHANNEL=dev \
  bunx --bun bun@1.3.13 x electron-builder --config electron-builder.config.ts \
  --mac dmg --publish never
```

注意：
- 配置里 `mac.notarize: true`、`dmg.sign: true`（`electron-builder.config.ts:167,174`）——**无凭据时必须确保不触发签名/公证**；
  若报签名相关错误，改用 `-c.dmg.sign=false -c.mac.notarize=false` 重试，并把「配置与未签名 dev 产物的差异」记入报告。
- 产物：`packages/desktop/dist/*.dmg`（注意覆盖 §1.1 的 12-16 旧 DMG，或改用新文件名避免混淆）。
- 验证：挂载后核对 `Contents/Resources/runtime-manifest.json` 与 `runtime-plugins/` 为 **7 个插件且不含 `octo-task-bridge`**；
  并可对挂载出的 `.app` 跑 `node scripts/verify-packaged-runtime.mjs --app <挂载路径>.app`（脚本支持 `--app` / `--resources`，
  期望打印一行 `PACKAGED_RUNTIME {... ok true}`）。

## 3. 步骤 2：hdiutil 兜底（R-58 的既有缓解）

```bash
APP="packages/desktop/dist/mac-arm64/Octo Agent Dev.app"   # 以 --dir 产物为准
hdiutil create -volname "Octo Agent" -srcfolder "$APP" -ov -format UDZO \
  "packages/desktop/dist/OctoAgent-dev-unsigned.dmg"
hdiutil attach -nobrowse "packages/desktop/dist/OctoAgent-dev-unsigned.dmg"
# 核对挂载卷内的 .app 结构与随包 runtime（node / dsh 版本、runtime-plugins 清单）
hdiutil detach "/Volumes/Octo Agent"
```

记录：`hdiutil imageinfo` 的格式/大小、挂载验证输出、退出码。**若 hdiutil 仍失败，如实标注「环境限制，未产出 DMG」**（沿用 R-58 口径），不得以推断代替证据。

## 4. 验收与记录

- 成功时：`TEST_MATRIX.md` 新增一节（命令、退出码、产物路径与大小、挂载验证结果），`RELEASE_CHECKLIST.md` §14 的「打包（DMG）」由「未执行」改为「通过（unsigned）」；
- 失败时：更新 R-58 的现状（本机 macOS 26.5 arm64 仍失败 + 具体错误），并保持「不发布」结论。
- **不做**：签名、公证、notarization、发布、推送、GUI 冒烟（本环境无 GUI/浏览器自动化）。

## 5. 未执行

- 本方案**未执行**（等 soak 结束）；本轮仅准备命令与判据。

---

## 6. 第六十七批：**hdiutil 兜底路径预检**（本机可用）

历史记录称「dmg-builder 与直接 `hdiutil create` 在本环境均失败（环境限制）」。本轮用**极小载荷**预检本机（macOS 26.5 arm64）：

```bash
mkdir -p /tmp/dmgprobe/src && echo probe > /tmp/dmgprobe/src/hello.txt
hdiutil create -volname "OctoProbe" -srcfolder /tmp/dmgprobe/src -ov -format UDZO /tmp/dmgprobe/probe.dmg   # → created: …  exit 0（16,712 B）
hdiutil attach -nobrowse /tmp/dmgprobe/probe.dmg                                                            # → /Volumes/OctoProbe  exit 0
ls /Volumes/OctoProbe                                                                                        # → hello.txt
hdiutil detach /Volumes/OctoProbe                                                                            # → "disk4" ejected
```

**结论**：**本机 `hdiutil create` / `attach` / `detach` 全部可用**（exit 0），历史「环境限制」结论**在本机不成立**——
它记录在另一台机器（26.6.2 x64，R-58）。因此 soak 结束后的 DMG 重试**两条路径都值得跑**：
① 标准 `electron-builder --mac dmg --publish never`（关闭身份发现，必要时 `-c.dmg.sign=false -c.mac.notarize=false`）；
② hdiutil 兜底（工具链已验证可用；1.8 GB `.app` 的耗时/空间仍需实测）。
预检产物已清理（`/tmp/dmgprobe` 已删除）；**本轮未打包、未签名、未发布**。

---

## 7. **DMG 重试结果（第一百一十批，20:52Z）——hdiutil 兜底成功**

### 7.1 标准 electron-builder 路径：**失败，且与历史记录同因**

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false OCTO_CHANNEL=dev bun x electron-builder \
  --config electron-builder.config.ts --mac dmg --publish never \
  -c.dmg.sign=false -c.mac.notarize=false
```

```
dmgbuild/core.py:728 in build_dmg → os.symlink(target, name_in_image)
OSError: [Errno 28] No space left on device: '/Applications' -> '/Volumes/Octo Agent Dev 1.14.41-arm64/Applications'
```

⇒ **与 R-58 记录的历史失败完全同因**（`/Applications` 符号链接、errno 28），
且**本机可用空间 1.7 TiB**——说明该 errno 并非真实磁盘空间不足，而是 dmgbuild 在挂载卷内建符号链接时的限制。
**标准路径在本机同样不可用**（两台机器、两次复现）。

### 7.2 hdiutil 兜底：**成功并已验证**

```bash
hdiutil create -volname "Octo Agent" -srcfolder "dist/mac-arm64/Octo Agent Dev.app" \
  -ov -format UDZO "dist/OctoAgent-dev-unsigned.dmg"     # → created，exit 0，953,842,178 B（≈910 MB）
hdiutil attach -nobrowse dist/OctoAgent-dev-unsigned.dmg # → /Volumes/Octo Agent，exit 0
node scripts/verify-packaged-runtime.mjs --app "/Volumes/Octo Agent/Octo Agent Dev.app"
hdiutil detach "/Volumes/Octo Agent"                      # → "disk4" ejected，exit 0
```

**验证结果**：

- `PACKAGED_RUNTIME {"node":"24.22.3","dsh":"0.2.2-rc.5","healthOk":true,"usesPackagedNode":true,
  "rejectsMissingToken":true,"dshVersionMatches":true,"licenseBytes":{...},"ok":true}`（exit 0）；
- 随包 `runtime-manifest.json`：DSH **0.2.2-rc.5**、Node **24.22.3**、darwin/arm64；
- `runtime-plugins/` **7 个**：`octo-agent-persona` / `octo-agent-presets` / `octo-agent-tools` /
  `octo-mcp-bridge` / `octo-model-bridge` / `octo-runtime` / `octo-tool-bridge`；**不含 `octo-task-bridge`** ✅；
- 产物：`packages/desktop/dist/OctoAgent-dev-unsigned.dmg`（**新文件名**，未覆盖 12-16 的旧 DMG）。

**口径**：DMG 为**未签名 dev 产物**（按硬约束不签名、不公证、不发布）；随包 DSH 仍是 **0.2.2-rc.5**
（升级未做，等 D-12）。R-58 的「标准路径环境限制」在本机**复现成立**，hdiutil 兜底可用。
