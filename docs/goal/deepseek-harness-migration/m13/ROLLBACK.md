# M13 统一回退与恢复说明（草稿）

## 开关

| 开关 | 作用 | 生效范围 |
|---|---|---|
| `OPENCODE_RUNTIME_NATIVE_AGENT=0` | 停止把**新根会话**绑定到 native 引擎；新根按 legacy 处理 | 只影响新根；已绑定会话不换引擎 |
| `OPENCODE_RUNTIME=in-tree` | 整个 DSH 运行时停用，回到 in-tree 路径 | 影响所有 DSH 会话；不要用旧版本桌面覆盖新数据 |
| 产品 UI | 目标暂停/清除、Team 关闭、Jobs 停止、子 Agent 中断 | 运行时内立即生效；不删除历史 |

## 回退步骤

1. 记录当前 HEAD、候选构建版本、DSH 版本和用户工作区；备份 `DSH_HOME`（sessions/profiles/storages）与产品数据库。
2. 停止新增 native 工作：用目标栏暂停/清除目标、关闭 Team、停止可控 Jobs；不要删除子会话、任务板或历史计划。
3. 设置 `OPENCODE_RUNTIME_NATIVE_AGENT=0` 并重启。已绑定 native 的根会话仍保持 native，不会转交旧引擎重跑；新建会话按 legacy 绑定。
4. 若必须回到 in-tree 运行时，先确认没有 native 会话需要继续；设置 `OPENCODE_RUNTIME=in-tree`。native 会话的 DSH 历史仍保留在 DSH home，不能由旧引擎重放。
5. 恢复：移除回退开关并重启；已有 native 会话恢复观察，不会自动续轮，需要用户明确 `继续执行`。旧计划按原路径恢复。

## 禁止

- 禁止用旧版本直接覆盖包含 M13 新数据的 DSH home / 产品数据库。
- 禁止把 native 目标、Team 任务或子会话转交旧 TaskPlan 引擎重跑。
- 禁止通过删除历史计划、任务板或未决补偿记录来“清理”。
- 禁止在结果未知时盲目重发外部写操作；先读回真实状态。

## 演练状态

- 已做：引擎绑定/回退开关单测；真实 DSH 回退开关（已有 native goal/team 保持、新建根 legacy）；legacy 会话拒绝 native 写；旧计划回归；真实宿主重启后 paused 目标 `activation=disarmed`；A31 合成四类样本与真实本地库只读备份迁移（32 mappings/5 plans/23 steps，临时副本重放，原库未写）；A26 Goal+Team+后台 Job 并存时回退开关后均可读/停止，新根 legacy；A08/A22 Teams 关闭/重启/重开冷板只读、历史任务保留。
- 未做：完整运行中恢复/回滚到 in-tree 的演练、A31 真实运行宿主四类样本恢复。当前不能宣称完整回退演练通过。
