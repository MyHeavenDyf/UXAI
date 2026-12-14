# 第三方许可与声明（随包运行时）

**状态：** 已随产物分发（`Resources/THIRD_PARTY_NOTICES.md`、`Resources/THIRD_PARTY_PACKAGES.md`、`Resources/licenses/`）。
**范围：** `packages/desktop` 打包的 DSH 运行时闭包（599 个 npm 包）、独立 Node 24.19.0、OctoAgent 自建插件（仓库内，MIT/项目许可）。
**生成物：** 完整包清单见 [`THIRD_PARTY_PACKAGES.md`](THIRD_PARTY_PACKAGES.md)（`packages/desktop/scripts/third-party-notices.mjs` 生成）。
**日期：** 2026-12-14。**发布形态：** macOS x64，unsigned 内部构建。

## 1. 许可证汇总（来自各包 `package.json`）

| 许可证 | 包数 |
|---|---|
| MIT | 508 |
| Apache-2.0 | 54 |
| BSD-3-Clause | 16 |
| ISC | 11 |
| MPL-2.0 | 3 |
| LGPL-3.0-or-later | 1 |
| BSD-2-Clause / (BSD-2-Clause AND MIT) | 1 / 1 |
| Python-2.0 / BlueOak-1.0.0 / 0BSD / (MIT OR CC0-1.0) | 各 1 |
| **合计** | **599** |

## 2. 随包分发的许可文本

| 文件 | 覆盖 |
|---|---|
| `licenses/NODE-LICENSE.txt` | Node.js 24.19.0（MIT + Node 内置第三方声明，官方 `v24.19.0/LICENSE`） |
| `dsh/LICENSE` | `@deepseek-ai/dsh@0.2.2-rc.5`（MIT） |
| `licenses/LGPL-3.0.txt`、`licenses/GPL-3.0.txt` | LGPL-3.0-or-later 组件及其引用的 GPL-3.0 |
| `licenses/MPL-2.0.txt` | MPL-2.0 组件 |
| `dsh/node_modules/**/LICENSE*` | 各 npm 包自带的许可证/版权声明（MIT/Apache/BSD/ISC 等） |

## 3. 需要特别履行的义务

| 组件 | 许可证 | 义务与处置 |
|---|---|---|
| `@img/sharp-libvips-darwin-x64@1.3.4` | **LGPL-3.0-or-later** | 以**动态库**分发（`lib/libvips-cpp.8.18.7.dylib`），未修改源码；随包提供 LGPL/GPL 文本。用户可用兼容版本替换该 `.dylib`（满足重链接要求）。源码获取：`https://github.com/libvips/libvips`、`https://github.com/lovell/sharp-libvips`；如需书面要约可按发布流程提供。 |
| `@deepseek-ai/libreoffice-kit*@0.2.3` | **MPL-2.0** | 未修改；随包提供 MPL-2.0 文本，LibreOffice 自身的 `LICENSE` 位于其 `program/LibreOfficeDev.app/Contents/Resources/LICENSE`。源码：上游包仓库。 |
| Node.js 24.19.0 | MIT | 随包提供官方 LICENSE（含 Node 内置第三方声明）。 |
| DSH 0.2.2-rc.5 | MIT | 随包提供其 LICENSE。 |

## 4. 生成与校验

```bash
cd packages/desktop
node scripts/third-party-notices.mjs          # 重新生成 THIRD_PARTY_PACKAGES.md
bun scripts/stage-runtime-resources.ts        # 复制许可文本/声明到 runtime/
bun scripts/verify-runtime-resources.ts       # 缺任何许可资产即失败
node scripts/verify-packaged-runtime.mjs      # 校验产物中的随包 runtime + 许可（见下）
```

## 5. 已知限制

- 汇总依据各包 `package.json` 的 `license` 字段；个别包（如 `sharp-libvips`）不带独立 LICENSE 文件，由上面的合并文本覆盖。
- 本清单不构成法律意见；对外正式分发前建议法务复核 LGPL/MPL 的履行方式。
- Windows/ARM64 产物不在本次范围（R-33），其闭包许可需在对应平台重新生成。
