# 契约规范

本目录保存跨阶段、跨团队的硬契约。任何变更必须更新版本号并记录到 `../DECISIONS.md`。

| 文件 | 内容 | 责任阶段 |
|---|---|---|
| `event-schema.md` | 事件模型、OctoAgent 扩展事件、版本与兼容策略 | 阶段 2、4 |
| `persistence-semantics.md` | 持久化选型、所有权、耐久、崩溃恢复、读模型、格式演进 | 阶段 4 |
| `adapter-contract.md` | Runtime Adapter 接口、错误码、生命周期、取消与审批 | 阶段 2 |
| `event-mapping.md` | 产品层 SSE 事件 ↔ Runtime 事件 ↔ DSH 事件映射表 | 阶段 2、8 |
| `boundary-charter.md` | DSH 零改动边界:四个公开面、禁止清单、注入服务清单、manifest 与守护测试 | M16 起,全程 |
| `capability-ownership.md` | 七项核心能力 + 跨切面能力的 DSH/隔离层分界、D1 回环桥定位、引擎互斥 | M16 起,全程 |

## 契约版本规则

- 每个文件顶部标注 `版本` 与 `最后更新`。
- 破坏性变更必须递增主版本，并同步更新 `../RISK_REGISTER.md` 与受影响阶段的验收项。
- 事件与映射表必须同时提供「旧读新」「新读旧」的处理策略。

## 状态

全部为骨架，待对应阶段填充。填充前禁止在实现中固化未记录的隐式契约。
