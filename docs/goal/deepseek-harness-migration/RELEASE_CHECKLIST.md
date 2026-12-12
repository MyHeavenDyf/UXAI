# 发布检查清单

**状态：** 骨架，阶段 9 使用。发布评审必须逐项签署。

## 1. 构建与产物

- [ ] `packages/opencode` CLI/server 构建成功
- [ ] 桌面端构建成功（macOS ARM64、Windows x64）
- [ ] DSH runtime 随包分发正确（版本与锁定的 DSH 版本一致）
- [ ] `extraResources` 完整（skills.json、ripgrep、plugin-sdk、previewdist、hui-templates、DSH runtime）
- [ ] 安装包体积增量 ≤ 150 MB（或已记录超限理由）
- [ ] 冷启动增量 ≤ 300 ms（或已记录超限理由）

## 2. 签名与公证

- [ ] macOS：hardenedRuntime、entitlements、notarize 通过
- [ ] Windows：签名脚本 / Azure Trusted Signing 通过
- [ ] 新增原生模块与随包运行时已签名
- [ ] 自动更新可用且 runtime 版本一致

## 3. 发布流水线

- [ ] `.github/workflows/publish.yml` 的 Electron 任务在本仓库已生效（原 `if: github.repository == 'anomalyco/opencode'` 门控已处理）
- [ ] 产物校验（`verify-artifact-delivery`）通过
- [ ] channel（dev / beta / prod）与 appId 正确
- [ ] 发布说明已注入

## 4. 质量

- [ ] P0 测试全部通过，无 P0/P1 缺陷
- [ ] 回归基线（opencode / app / core / ui / desktop）通过
- [ ] 故障注入清单全部场景通过
- [ ] 60 项 Benchmark 与压缩专项达标
- [ ] 性能指标符合任务书第 9 章
- [ ] 8 小时稳定性测试通过

## 5. 数据

- [ ] 历史会话迁移验证通过
- [ ] 回滚演练完成（灰度 → 回退 → 数据校验）
- [ ] 会话级 runtime 标记正确写入
- [ ] 迁移备份与恢复路径可用

## 6. 安全与合规

- [ ] `SECURITY_REVIEW.md` 结论为通过 / 有条件通过
- [ ] 遥测默认行为已审计
- [ ] 许可与供应链检查通过
- [ ] 无密钥或敏感配置泄漏

## 7. 文档

- [ ] 迁移说明、回滚说明、发布说明齐备
- [ ] 用户可见行为变更已说明（取消语义、审批行为、附件格式）
- [ ] 支持与回滚 SLA 明确

## 8. 签署

```markdown
- 发布负责人：
- 日期：
- 结论：发布 / 暂缓
- 遗留风险：
```
