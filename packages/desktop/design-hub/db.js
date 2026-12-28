const fs = require("fs"),
  path = require("path");
const dir = process.env.HUB_DATA || path.join(__dirname, "data"),
  db = dir + "/db.json";
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
function save(d) {
  const lock = db + ".lock";
  fs.mkdirSync(lock);
  try {
    if (
      fs.existsSync(db) &&
      JSON.parse(fs.readFileSync(db)).revision !== d.revision
    )
      throw Error("资源库已更新，请刷新重试");
    d.revision = crypto.randomUUID();
    fs.writeFileSync(db + ".new", JSON.stringify(d));
    fs.renameSync(db + ".new", db);
  } finally {
    fs.rmdirSync(lock);
  }
}
if (!fs.existsSync(db)) {
  const folders = ["ICT通用", "CCAE", "Computing Gain"];
  const items = [
    [
      "AI 界面设计助手",
      "Skill",
      0,
      "明确任务和用户意图。输出线框、关键状态和组件清单。覆盖生成中、取消、重试和引用来源。",
      "AI UI",
    ],
    [
      "数据分析看板",
      "Pattern",
      1,
      "先展示时间范围与核心指标，再展示趋势和明细。切换筛选条件后同步刷新各图，保留当前时间范围。",
      "Dashboard",
    ],
    [
      "基础交互组件",
      "Component",
      2,
      "开关即时生效，按钮提交操作。为每个控件提供键盘焦点。",
      "Buttons",
    ],
    [
      "智能对话输入框",
      "Pattern",
      0,
      "Enter 发送，Shift + Enter 换行。输入法组词期间忽略发送。生成时展示停止按钮，失败保留草稿。",
      "Chat",
    ],
    [
      "设计变量生成器",
      "Skill",
      2,
      "提取颜色和间距，按基础值、语义、组件分层。输出 JSON，检查重复值和缺少的暗色映射。",
      "Tokens",
    ],
    ["线性图标集", "Asset", 4, "使用统一的 24px 网格和圆角端点。", "Icons"],
    [
      "语音交互反馈",
      "Pattern",
      0,
      "区分聆听、处理、回答和静音状态。音频反馈同时提供文本提示和结束入口。",
      "Voice",
    ],
    ["日期选择器", "Component", 3, "提供日期范围限制与手动输入。", "Calendar"],
    [
      "品牌字体规范",
      "Asset",
      4,
      "标题 32/40，正文 16/24，说明 14/20。中英文混排按基线对齐。",
      "Typography",
    ],
  ].map(([name, type, f, desc, tag], i) => {
    let files = { "README.md": Buffer.from("# " + name + "\n" + desc) };
    if (type === "Skill")
      files = {
        "SKILL.md": Buffer.from(
          "---\nname: " +
            (i ? "design-tokens" : "ai-interface") +
            "\ndescription: " +
            name +
            "\n---\n" +
            desc,
        ),
      };
    if (type === "Component")
      files["example.html"] = Buffer.from(
        i === 2
          ? '<label><input type="checkbox" role="switch">通知</label><button>保存</button>'
          : '<label>日期<input type="date"></label>',
      );
    if (type === "Asset")
      files["asset.svg"] = Buffer.from(
        fs.readFileSync(__dirname + "/public/" + i + ".svg"),
      );
    return create(
      {
        name,
        type,
        folder: folders[0],
        desc,
        tag,
        art: i,
        author: ["林辰", "陈一", "ICT Design", "夏禾", "周杨", "ICT Design"][
          i % 6
        ],
        time: Date.now() - (i + 1) * 3600000,
      },
      files,
    );
  });
  save({ items, folders });
}
function create(meta, files) {
  const id = crypto.randomUUID();
  fs.mkdirSync(dir + "/" + id);
  const list = Object.entries(files).map(([name, b], i) => {
    fs.writeFileSync(dir + "/" + id + "/" + i, b);
    return { name, size: b.length };
  });
  return { ...meta, id, files: list };
}
module.exports = {
  dir,
  create,
  save,
  load: () => {
    const d = JSON.parse(fs.readFileSync(db));
    d.trash ??= [];
    d.history ??= {};
    for (const x of d.items) {
      if (x.type === "Pattern" || x.type === "UI") {
        x.tag = [x.tag, x.type].join(" ");
        x.type = x.art === 1 ? "Page" : "Component";
      }
    }
    return d;
  },
};
