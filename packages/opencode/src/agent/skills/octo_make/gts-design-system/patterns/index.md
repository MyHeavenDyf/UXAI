# GTS 页面骨架

源规范没有提供页面模板。下面的骨架由模型按《页面布局》《内容状态》和组件规范补写 *（推断）*，用于给 Agent 一个起点，设计师可以修订或替换。

| 骨架 | 适用 | 文件 |
| --- | --- | --- |
| 列表页 | 资源列表、告警列表、任务列表、日志查询：工具栏 + 表格 + 分页 | [list-page/README.md](list-page/README.md) |
| 表单页 | 新建 / 编辑配置、规则设置：分组表单 + 底部操作 | [form-page/README.md](form-page/README.md) |

详情页、仪表盘暂无骨架：用 `.gts-app` 外框 + `.gts-section` 区块组合，参考 README 的布局规则。
