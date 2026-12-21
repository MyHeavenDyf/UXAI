# PR #1304 回退证据性能对比

## 优化点

- `captureRevertEvidenceSnapshot` 在完整历史校验通过后只保存 store 引用，不再对主会话及全部子会话的每条消息、每个 Part 深拷贝 `state/input/metadata`。
- `collectRevertEvidence` 改为单遍遍历主/子会话消息，直接累计回退前路径集合、回退后路径与 `writeEvidence`，不再构造全量 `beforeParts` / `afterParts` 中间数组。
- 完整历史校验仍由 `sync.session.history.ensureComplete` 沿用现有分页能力完成，不新增全量历史初始化请求。

## 对比方法

本机（macOS，Bun 1.3.14 计时；Node 20.20.2 + `--expose-gc` 测保留堆）构造合成数据：

- 3 个会话（1 主会话 + 2 子会话）
- 每个会话 240 条消息
- 每条消息 5 个 Part（1 个 HTML artifact text + 4 个带 input/metadata 的 write tool）
- 共 720 条消息、3600 个 Part
- 旧实现：旧版 `cloneRevertPart` 全量深拷贝快照 + 旧版双遍 `collectRevertEvidence`
- 新实现：引用快照 + 单遍 `collectRevertEvidence`

计时为 3 次预热后 25 次迭代平均值；堆内存为同时保留 20 份快照、强制 GC 后的 heapUsed 增量。

## 结果

| 指标 | 旧实现 | 新实现 | 变化 |
| --- | ---: | ---: | ---: |
| Bun 平均单次处理耗时 | 5.80 ms | 2.91 ms | 约 2.0x（-49.9%） |
| Node 平均单次处理耗时 | 8.33 ms | 3.59 ms | 约 2.3x（-56.9%） |
| Node 保留堆（20 份快照） | 13.34 MiB | 0.95 MiB | 约 -92.9% |

旧实现每次快照会为 3600 个 Part 生成大量克隆对象（含 tool 的 state/input/metadata 副本）；新实现不再克隆 Part，只保留 O(消息数) 的引用索引。
