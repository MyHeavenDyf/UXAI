# 持久化语义契约

**版本：** 0.1（骨架）　**最后更新：** 2026-12-12　**责任阶段：** 阶段 4（依赖 spike S2）

## 1. 后端选型

候选：DSH JSONL / `@deepseek-ai/dsh-session-persistence-sqlite` / 自研 provider 适配 `opencode.db`。
结论：（待 S2 后写入 `../DECISIONS.md` D-008）

约束：不无必要地建设两套互不关联的会话数据库；原始事件追加写入；支持增量保存、事件版本升级、会话恢复、分叉、历史回放、异常退出恢复。

## 2. 所有权

- 单写者：必须处理 `SessionAlreadyOwnedError`（多窗口、多进程、迁移器与运行时并发）。
- 打开 / 关闭 / 崩溃后的所有权释放规则：（待定义）

## 3. 耐久语义

- `append` 为 best-effort，**只有 `flush` 承诺耐久**。
- 「已确认消息」定义：（待定义，必须可测）
- checkpoint 策略：per-request 耐久检查点（待定义）
- 验收口径：异常退出不丢已确认消息（对应 `../TEST_PLAN.md` F-01/F-02）

## 4. 崩溃恢复

- DSH 只追加 interrupted turn closers（缺 tool result、缺 `step/end`、合成 `turn/end{reason:interrupted}`），**不会重放工具**。
- 撕裂尾部截断规则：（待定义）
- 工具副作用处理：见 `../SPIKES.md` S6 与幂等规范（阶段 3 产出）

## 5. 读模型

- 会话列表、搜索、分类、分组、洞察、分享预览必须从事件日志或其投影派生。
- 使用 `stat` / `list` 的 revision 令牌做缓存失效。
- 禁止启动时全量扫描日志体。

## 6. 格式演进

- generation 不可变发布；已提交 generation 不可改名、替换或删除。
- 相邻 `vN → vN+1` 迁移链；OctoAgent 自定义物理格式时必须实现等价语义。

## 7. 待补充

- [ ] 选型结论与理由
- [ ] 「已确认」判定与 checkpoint 策略
- [ ] 幂等键规范与外部状态查询接口
- [ ] 读模型投影表设计与失效策略
- [ ] 与现有 drizzle 表共存方案
