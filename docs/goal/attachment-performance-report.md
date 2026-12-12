# 附件改造性能验证（持续更新）

## 本地基准

环境：darwin/x64，Intel Core i7-10700K 3.80GHz，Bun 1.3.13。真实临时SQLite及本地文件，非生产数据库；测试期间禁用无关文件监听。结果仅代表本次机器和运行，不代表Windows/Linux或UI首屏端到端耗时。

命令（packages/opencode）：

```sh
OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER=true bunx --bun bun@1.3.13 test test/attachment/attachment-performance.test.ts test/attachment/attachment-store.test.ts
```

日志：`/private/tmp/octo-attachment-performance-optimized.log`。9测试通过，0失败。

| 历史消息数 | 首页条数 | 重复样本 | 本地读取P50 | P95 | JSON大小 |
| --- | --- | --- | --- | --- | --- |
| 100 | 50 | 25 | 0.909ms | 1.261ms | 18,302B |
| 800 | 50 | 25 | 0.627ms | 0.828ms | 18,401B |
| 3000 | 50 | 25 | 0.597ms | 0.726ms | 18,501B |

三个规模均另外执行50/150游标遍历，逐一核对全部ID和顺序，没有重复或遗漏。表中是MessageV2.page本地查询+hydrate耗时，不含HTTP/SDK/浏览器渲染；第一页冷启动及端到端仍需单独测量。

## 二进制与图片

- 100MiB文件：首写744.52ms；重复写入3个样本，P50 434.63ms、P95 472.62ms；SHA256及字节相等验证通过，活动Blob数量1。
- 真实PNG fixture 2,688,401B，100次上传，并发10：P50 96.22ms、P95 166.07ms；活动文件仅2,688,401B，额外重复Blob为0，temp目录为空。
- 原写入校验读取整份临时/目标文件，现改为流式SHA256；调用方输入仍会复制以隔离异步期间的修改，读API/模型转换仍有完整Buffer。
- 100MiB用例结束时进程RSS 947,806,208B（约904MiB）；Bun resourceUsage.maxRSS原始值947,806,208。该值包含整个测试进程和其他用例内存，不作为单次上传精确峰值。峰值采样、并发大文件及流式内容读取尚需补齐。

## 尚未通过的性能验收

新增独立下载读取基准（macOS x64、Bun1.3.13，命令在opencode包中运行）：

```sh
OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER=true bunx --bun bun@1.3.13 test test/attachment/attachment-performance.test.ts --test-name-pattern '100MB streaming'
```

100MiB资产在同一文件句柄上完成SHA256校验后分块读取，最大块65,536B；校验275.85ms，总763.41ms，输出字节数和SHA256均正确。预先写入fixture并GC后的RSS基线486,789,120B，逐块采样最大491,110,400B，增长4,321,280B；进程resourceUsage.maxRSS原始值491,151,360。日志`/private/tmp/octo-attachment-stream-performance.log`，1测试通过0失败。数值包含既有运行时内存；采样不保证捕获瞬时峰值，也未包含HTTP适配层/浏览器消费，不能与早先整套测试进程的绝对RSS直接比较。

HTTP/UI首屏P50/P95、100张不同图片、多会话共享、视频读取吞吐与Range内存、缩略图生成时间、真正的持续内存峰值、SQLite长期迁移负载及三平台相同基准未完成。当前报告不构成P7 Gate通过。

## 浏览器100MiB二进制草稿

独立无头Chrome 158.0.8127.108（本机macOS）真实IndexedDB测试，单次样本：100MiB File构造与事务提交99.6ms；页面刷新后Blob恢复、分块核对全部104,857,600字节及删除931.8ms。引用JSON42字节，内容全部正确，删除后不存在。日志`/private/tmp/octo-browser-draft-100mib.log`。同一测试保留有效PNG解码与HTTP上传组合验证，共7断言通过。

该数据不是P50/P95或进程峰值内存测量，也不包含完整UI选择、100MiB真实后端上传与模型请求；未在Windows/Linux运行，不作为全部性能Gate通过。
