# 附件迁移、检查与恢复操作

以下命令从 `packages/opencode` 执行。开发运行方式：`bun run --conditions=browser ./src/index.ts attachment <action>`。发布二进制采用相同的 `attachment` 子命令。

必须保持与桌面端相同的XDG环境和 `OCTO_ATTACHMENT_DIR`（如已设置），否则可能检查错误的数据库/资产根目录。`status`会显示实际路径。不要将测试环境覆盖到真实用户数据目录。

## 查看与控制

```sh
bun run --conditions=browser ./src/index.ts attachment status
bun run --conditions=browser ./src/index.ts attachment pause
bun run --conditions=browser ./src/index.ts attachment resume
bun run --conditions=browser ./src/index.ts attachment migrate --session=ses_example --batches=5
bun run --conditions=browser ./src/index.ts attachment retry
```

`status`显示持久化游标、暂停状态、已跟踪Part的分组统计及最多100条失败原因。统计单位是Part，Tool中的多个附件不单独计数，不能把它当作全库附件总数。`migrate`默认只跑1批，`--batches`范围1～1000，每批最多20个Part；任务暂停或无候选时提前结束。`retry`重置失败记录及扫描游标，但不重迁已明确回滚的数据。

## 一致备份

```sh
bun run --conditions=browser ./src/index.ts attachment pause
bun run --conditions=browser ./src/index.ts attachment backup --output=/absolute/private/backup-before-assets.db
```

备份使用SQLite `VACUUM INTO`，包括已提交WAL内容；不是复制活动数据库文件。生成后执行 `PRAGMA integrity_check`，文件权限0600，输出已存在时拒绝覆盖。备份失败时不得将不完整文件视为成功快照。

当前备份包含整个SQLite数据库，包括会话内容及保留的历史二进制正文，可能含敏感信息，应作为私有用户数据保存。它不包含独立Blob文件，完整灾备还需要一起保留资产根目录，禁止仅凭数据库快照清理附件文件。

## 单Part回滚与完整性

```sh
bun run --conditions=browser ./src/index.ts attachment rollback --part=prt_example
bun run --conditions=browser ./src/index.ts attachment integrity
```

回滚只针对保留了原始JSON的历史迁移记录；Part在迁移后被用户编辑时拒绝覆盖。原始记录保留，不要求新Blob完好。完整性检查分块读取ready资产并输出失败ID和原因。

整库降级恢复必须先完全停止使用该数据库的所有进程，再依照发布/降级方案恢复一致备份及资产目录；当前尚未交付可自动安全降级到旧客户端的完整机制。不要用文件复制覆盖正在运行的数据库。

## 可恢复回收

```sh
bun run --conditions=browser ./src/index.ts attachment gc
bun run --conditions=browser ./src/index.ts attachment gc --apply
bun run --conditions=browser ./src/index.ts attachment recover
bun run --conditions=browser ./src/index.ts attachment restore --asset=ast_SHA256
```

GC默认只预览，`--apply`才移动符合宽限期要求的managed Blob到隔离区，不永久删除字节。实际Part、引用索引及近期上传授权共同保护资产。`recover`处理GC中断的pending记录，`restore`恢复指定隔离资产。任何结果中出现失败项都必须保留数据并排查，不能宣称完整性通过。

## 当前限制

跨平台实际升级、完整灾备、自动降级防护、全库附件计数、无元数据孤儿扫描及最终发布演练仍未验收。本操作说明不代表整个改造Goal完成。
# 只读孤儿扫描

运行`opencode attachment scan`枚举managed blobs目录中没有资产元数据的文件。仅将SHA256校验通过的文件列为orphans；异常分片、链接和损坏文件列入failures。命令与上传/GC共享锁，不删除文件、不创建资产元数据，也不遍历隔离区。报告供恢复或后续受控清理使用。

