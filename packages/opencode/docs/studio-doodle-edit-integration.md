# 涂鸦编辑：主体识别与交互编辑的联调说明

本文说明涂鸦编辑弹框（「矩形框选主体物」后发送）是如何调用后端和网关的，以及测试环境的验证结果和遗留事项。

验证日期：2026-12-16（交互编辑的任务类型已确认）。验证环境：测试环境（`OCTO_CHANNEL=beta`）。

## 一、结论

| 事项 | 结论 |
|---|---|
| 图层拆分（主体识别） | 测试环境全链路验证通过 |
| 请求字段的位置 | 已确认：必须放在 `args` 里（放在请求里会返回 500，且 `args` 字段不能少） |
| 图片的传法 | 已确认：不带数据地址前缀的 base64 可用 |
| 图层拆分的返回结构 | 已确认：与后端的解析一致 |
| 交互编辑的任务类型 | 已确认：网关没有专门的交互编辑任务类型，复用 Seedream 5.0 Pro 的生图任务 `txt2img_jimeng_v2`，测试环境实测可用（能产出编辑后的图片） |
| 生产环境 | 网关的生产环境还没有配置 `layer_dec_jimeng`（实测返回 422），上线前需要配置后复测 |

## 二、流程

1. **主体识别（图层拆分）**：用户在涂鸦编辑弹框里切到「矩形框选」工具时，前端请求后端的 `POST /studio/layer-decompose`。后端调用网关创建图层拆分任务，然后轮询查询接口，直到任务完成（状态 2），把底图和图层交给前端。之后用户在图上点选时，点到的主体按图层的位置框选。
2. **交互编辑**：用户点击发送时，前端发起一次图片生成（`capability: "image.generate"`，`extra.doodleEdit: true`）。因为交互编辑与普通的 Seedream 5.0 Pro 生图用的是同一个任务类型，后端根据请求里的 `extra.doodleEdit` 标记决定使用涂鸦编辑的请求体：一张图（带涂鸦标记）加提示词，提示词里用 `<bbox>` 坐标指定要编辑的主体。

## 三、发给网关的请求

两个请求的结构相同，只传一张图；图片是不带数据地址前缀的 base64。两者的尺寸与 `mode` 口径不同：

- **图层拆分（主体识别）**：`mode` 取 `1K`、`1.5K`、`2K`（对应图层拆分的分辨率档位）；`target_size` 取原图实际尺寸。
- **交互编辑（涂鸦编辑发送）**：与普通 Seedream 5.0 Pro 生图一致，`mode` 取 `input.extra.mode`，没有时回退到 Seedream 5.0 Pro 的配置 `mode: "performance"`，不再把 `1K`/`1.5K`/`2K` 填进 `mode`；输出尺寸通过像素宽高 `target_size` 传递，优先级为：自定义宽高（`extra.width`/`extra.height`）→ 分辨率档位（`extra.resolution`）与宽高比（`aspectRatio`）查交互编辑分辨率映射表得到的尺寸 → Seedream 5.0 Pro 比例预设尺寸 → 原图尺寸。

图层拆分（测试环境实测可用）：

```json
{
  "user": { "idx": "<用户标识>" },
  "task_type": "layer_dec_jimeng",
  "args": {
    "tag_name": "即梦",
    "num_image": 1,
    "target_size": { "width": 1824, "height": 2256 },
    "mode": "1K",
    "image": "<base64>",
    "prompt": ""
  }
}
```

- `target_size` 是图片的宽高，后端从 PNG、JPEG 的数据里读取；读不出来时按 1024×1024。
- `prompt` 在图层拆分时传空字符串。

交互编辑（测试环境实测可用；`tag_name` 按网关的要求固定是「即梦」，它不是模型名）：

```json
{
  "user": { "idx": "<用户标识>" },
  "task_type": "txt2img_jimeng_v2",
  "args": {
    "tag_name": "即梦",
    "num_image": 1,
    "target_size": { "width": 1824, "height": 2256 },
    "mode": "performance",
    "image": "<base64>",
    "ref_img_list": [{ "ref_type": "kontext", "image_base64": "data:image/png;base64,..." }],
    "prompt": "图1<bbox>200 200 500 500</bbox>把logo换成红色"
  }
}
```

- `mode` 与普通 Seedream 5.0 Pro 生图同口径（默认 `performance`）。前端的涂鸦编辑弹框提供 `1K` / `1.5K` / `2K` 三个分辨率档位，选中的档位会按当前宽高比同步为交互编辑分辨率映射表里的像素宽高（例如 `1K` + `3:4` 为 `864×1152`，`2K` + `1:1` 为 `2048×2048`），并在图片设置里反向联动。发送时只有自定义尺寸通过 `extra.width`/`extra.height` 传递像素宽高（与普通 Seedream 生图的 `target_size` 路径相同）；预设比例下前端只传分辨率档位与宽高比，后端按映射表补全 `target_size`。
- `ref_img_list`（参考图列表）与会话区的 Seedream 生图请求格式相同：每一项的 `ref_type` 是 `kontext`，`image_base64` 是带 `data:image/...;base64,` 前缀的图片数据地址。这里放的是涂鸦编辑之后的原图，与 `image` 字段是同一张图；`image` 字段里是不带前缀的 base64。
- 涂鸦编辑导出这张参考图时，会把框选的主体物用蓝色框线画在图上（只画框线，不画序号标签、角点和删除图标）；主体物的缩略图仍从没有框线的画布上截取。发给网关的 `image` 和 `ref_img_list` 都是带框线的同一张图。
提示词里的坐标是相对整张图片的归一化坐标（0~999，左上角 0 0、右下角 999 999），由弹框里框选的位置换算而来。

## 四、接口地址

| 环境 | 图层拆分：创建任务 | 图层拆分：查询任务 |
|---|---|---|
| 测试 | `https://octoai-api-test.ucd.huawei.com/nexo-api-test/pixso/aiImageGeneration/create_task` | `https://octoai-api-test.ucd.huawei.com/nexo-api-test/pixso/aiImageGeneration/query_task?task_id=<任务号>` |
| 生产 | `https://octoai-api.ucd.huawei.com/nexo-api/pixso/aiImageGeneration/create_task` | `https://octoai-api.ucd.huawei.com/nexo-api/pixso/aiImageGeneration/query_task?task_id=<任务号>` |

交互编辑使用现有的图片生成接口，与其它生成任务相同（测试：`octoai-web-api/test/aiImageGeneration/create_task`，生产：`octoai-web-api/prod/aiImageGeneration/create_task`）。

## 五、图层拆分的任务与返回

创建任务是异步的：接口立即返回任务号（`result.task_id`），后端用任务号轮询查询接口，直到 `result.status` 为 2（1 表示处理中，`result.progress` 是进度百分比），最长等待 3 分钟。

查询接口的返回里，图层结果在 `result.results_v2[].output`（后端也会在返回数据、`result`、`data` 的 `output` 字段或对象本身里查找）：

- `output.image`：底图的地址。
- `output.layers`：`z_index` 为 0 的是底图，大于 0 的是各个图层，后端按 `z_index` 从小到大排列。
- 每个图层有 `image`、`clean_bg`、`size`、`output_format`、`bounding_box`（`absolute` 和 `normalized`）、`name`、`description`。

前端只用 `bounding_box.normalized`（0~1000 的 `[左, 上, 右, 下]`）确定主体的位置；没有图片或坐标不完整的图层会被忽略。这组坐标是相对图片本身的：弹框里的参考图保持宽高比缩放后居中显示，前端按图片的实际显示范围把主体位置换算到画布上（横图、竖图、正方形图片各自对应不同的显示范围）。

## 六、环境变量

| 变量 | 说明 |
|---|---|
| `OCTO_CHANNEL` | 环境通道：`beta` 测试，`prod` 生产。在模块加载时读取，必须在进程启动前设置 |
| `IMAGE_USER_IDX` | 网关的用户标识（`user.idx`），必填，缺失时网关返回 5007 |
| `IMAGE_API_TOKEN` 或 `IMAGE_API_COOKIE`，或 `IMAGE_API_CLIENT_ID` 与 `IMAGE_API_CLIENT_SECRET` | 网关凭证（测试网关目前不校验） |
| `IMAGE_INTERACTIVE_EDIT_TASK_TYPE` | 交互编辑的任务类型，默认是 `txt2img_jimeng_v2`（与 Seedream 5.0 Pro 生图相同）。网关以后提供专门的交互编辑任务类型时，在这里配置 |
| `IMAGE_LAYER_DECOMPOSE_CREATE_TASK_URL`、`IMAGE_LAYER_DECOMPOSE_QUERY_TASK_BASE_URL` | 覆盖图层拆分的接口地址 |
| `IMAGE_DOODLE_REQUEST_FIELDS` | 备用：把请求参数放到请求里（`top`，仍带一个空的 `args`）或两处都放（`both`）。不设置时放在 `args` 里 |

## 七、测试步骤

1. 配置环境变量后启动后端，再启动前端。
2. 对一张生成图打开「涂鸦编辑」，切到「矩形框选」工具。
   - 输入框上方先出现「主体识别中…」，随后消失。
   - 在图上点一个物体，框选范围应当贴合整个物体；鼠标悬浮在输入框的标记上能看到主体的名称。
   - 没有识别到主体时会有提示，识别失败时不提示；两种情况下都仍可以手动框选。
3. 输入要修改的内容，点击发送。
   - 会话里显示的是用户输入的内容（主体物显示为标记），发给模型的是带坐标的提示词。
   - 主体物的缩略图在发送前存成文件，生成记录里只有文件路径（请求的 `extra.mentionImages`），不包含图片数据；会话里的标记按文件路径显示缩略图。
   - 生成结果是一张编辑后的图片。

## 八、排查

后端日志里搜索 `[studio.internel] request`，可以看到发给网关的请求内容（图片内容已省略）；网关返回的错误会紧随其后。

| 现象 | 常见原因 |
|---|---|
| 创建任务返回 422 | 任务类型网关不认识（例如生产环境还没有配置 `layer_dec_jimeng`），或者 `IMAGE_INTERACTIVE_EDIT_TASK_TYPE` 配置的名称不正确 |
| 创建任务返回 5007 | 没有配置 `IMAGE_USER_IDX` |
| 创建任务返回 500 | 请求参数没有放在 `args` 里 |
| 主体识别超时 | 网关处理时间超过 3 分钟，或任务一直没有完成 |
| 发送后提示模型不可用 | 请求对应的模型不在可用范围内（涂鸦编辑固定使用 Seedream 5.0 Pro，按它判断，与会话输入区当前选择的模型无关） |

## 九、遗留事项

1. 生产环境：网关的生产环境还没有配置 `layer_dec_jimeng`，配置完成后用相同的结构复测。
2. 建议在真实的使用场景里做一次完整的人工验收：在弹框里涂鸦、框选主体后发送，确认编辑效果符合预期，会话里主体物的标记显示正常。

## 十、代码位置

| 内容 | 位置 |
|---|---|
| 请求的构造、图层结果的解析、主体识别的调用、图片尺寸的读取 | `src/tool/internel_image_generate.ts`（`buildLayerDecompositionRequestBody`、`buildInteractiveEditRequestBody`、`extractImageLayers`、`decomposeImageLayers`、`imageSizeFromBytes`） |
| 主体识别的路由 | `src/server/routes/instance/studio.ts`（Hono）、`httpapi/groups/studio.ts` 和 `httpapi/handlers/studio.ts`（Effect HttpApi） |
| 前端：主体识别的请求与发送 | `packages/app/octoapp/pages/studio-page.tsx` |
| 前端：弹框里的识别流程、点选、提示词里的坐标 | `packages/app/octoapp/pages/studio/studio-doodle-edit-dialog.tsx` 和 `studio-doodle-edit-model.ts` |
