const $ = (s) => document.querySelector(s),
  m = $("dialog"),
  esc = (s) =>
    String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll('"', "&quot;");
const tabs = [
    "全部资源",
    "邀请链接",
    "成员与设备",
    "操作记录",
    "回收站",
    "文件夹",
    "问题反馈",
  ],
  roles = { trial: "体验成员", editor: "可编辑", viewer: "只读", admin: "管理员" };
const date = (t) =>
  t >= Date.UTC(9999, 0, 1)
    ? "长期有效"
    : new Date(t).toLocaleString("zh-CN", { hour12: false });
let d,
  i = 0,
  rows = [];
async function api(body) {
  const r = await fetch(
    body?.action === "feedback" ? "/feedback" : body?.deleteFolder ? "/edit" : "/admin-api",
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  if (!r.ok)
    throw Error(
      [401, 403].includes(r.status)
        ? "请使用管理员专属入口打开此页面。"
        : r.status === 409
          ? "资源库刚刚发生变化，请刷新后重试。"
          : "操作未完成，请检查输入或稍后重试。",
    );
  return r.json();
}
async function refresh() {
  try {
    d = await api();
    if (d.localFeedback) i = 6;
    d.hiddenFolders = new Set(d.items.filter((x) => x.type === "Demo").map((x) => x.folder));
    d.items = d.items.filter((x) => x.type !== "Demo");
    d.trash = d.trash.filter((x) => x.type !== "Demo");
    $("section").hidden = false;
    draw();
  } catch (e) {
    $("section").hidden = true;
    $("#status").textContent = e.message;
  }
}
const button = (act, label) =>
  '<button data-action="' + act + '">' + label + "</button>";
function draw() {
  $("#status").textContent =
    d.items.length +
    " 项资源 · " +
    d.devices.filter((x) => !x.disabled && x.expires > Date.now()).length +
    " 台已授权设备 · " +
    d.log.length +
    " 条记录";
  const feedback = d.feedback || [];
  if (d.localFeedback) $("#status").textContent = "本机工作区";
  $("#new").hidden = i === 6;
  $("input").placeholder = i === 6 ? "搜索问题、状态或处理说明" : "搜索名称、成员或记录";
  $("table").classList.toggle("issues", i === 6);
  $("nav").innerHTML = tabs
    .map(
      (v, j) =>
        '<button class="' + (i === j ? "active" : "") + '">' + v + "</button>",
    )
    .filter((_, j) => !d.localFeedback || j === 6)
    .join("");
  $("#filter").hidden = i !== 3;
  const heads = [
    "资源名称 类型 文件夹 署名 操作",
    "邀请对象 权限 已用/上限 有效期 操作",
    "名称 类型 权限 有效期 操作",
    "时间 操作者 操作 资源或对象 大小",
    "资源名称 类型 文件夹 署名 操作",
    "路径 直属资源 直属子目录 操作",
    "问题描述 状态 处理说明 最近更新 操作",
  ][i].split(" ");
  const messages = [
    "归档的资源可以从回收站恢复。",
    "停止邀请后，已加入的设备仍可访问。建议每人分配一条单次邀请。",
    "设备名称来自邀请对象，未经实名验证。停用浏览器会同时停用关联的 Codex。",
    "历史资源只有自填署名。新上传记录按设备追踪。",
    "原目录已删除时，资源将恢复到未分类。",
    "只能删除空文件夹，删除后无法恢复。",
    `共 ${feedback.length} 条反馈，${feedback.filter(x => x.status !== "已解决").length} 条未解决。`,
  ];
  $("#note").textContent = messages[i];
  rows = [
    d.items,
    d.invites,
    d.devices,
    d.log,
    d.trash,
    d.folders.map((name) => ({ name })),
    feedback,
  ][i].filter(
    (x) =>
      (i !== 3 ||
        !$("#filter").selectedIndex ||
        ["上传资源", "create_resource", "历史资源"].includes(x.action)) &&
      [
        x.name,
        x.author,
        x.folder,
        x.type,
        x.who,
        x.action,
        x.target,
        x.device,
        x.text, x.status, x.note,
        x.id,
      ]
        .join(" ")
        .toLowerCase()
        .includes($("input").value.toLowerCase()),
  );
  $("table").innerHTML =
    "<thead><tr>" +
    heads.map((h) => "<th>" + h + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map((x, j) => {
        let cells,
          actions = "";
        if (i === 0 || i === 4) {
          cells = [x.name, x.type, x.folder || "未分类", x.author];
          actions =
            i === 4
              ? button("restore", "恢复")
              : '<a href="/zip/' +
                encodeURIComponent(x.id) +
                '">下载</a>' +
                button("edit", "编辑") +
                button("remove", "移除");
        }
        if (i === 6) {
          cells = [x.text, x.status, x.note || "—", date(x.updated)];
          actions = button("feedback", "更新进展");
        }
        if (i === 5) {
          const count = d.items.filter((v) => v.folder === x.name).length;
          const children = d.folders.filter(
            (f) => f.split("/").slice(0, -1).join("/") === x.name,
          ).length;
          cells = [x.name, count, children];
          actions = count || children || d.hiddenFolders.has(x.name) ? "非空" : button("deleteFolder", "删除");
        }
        if (i === 1) {
          cells = [
            x.name,
            roles[x.role],
            x.used + " / " + x.limit,
            date(x.expires),
          ];
          actions = x.disabled
            ? "已停用"
            : x.expires <= Date.now()
              ? "已过期"
              : x.used >= x.limit
                ? "已用完"
                : (x.secret ? button("copy", "复制链接") : "") +
                  button("stop", "停用");
        }
        if (i === 2) {
          cells = [
            x.name + " · " + x.id.slice(0, 8),
            x.parent
              ? "Codex · " + x.parent.slice(0, 8)
              : x.source === "legacy"
                ? "历史凭证"
                : "浏览器",
            x.disabled ? "已停用" : roles[x.role],
            date(x.expires),
          ];
          actions = x.role === "admin" ? "本人" : button("device", "管理");
        }
        if (i === 3) {
          cells = [
            date(x.time),
            x.who + (x.device ? " · " + x.device.slice(0, 8) : ""),
            {
              create_resource: "上传资源 · Codex",
              update_resource: "更新资源 · Codex",
              delete_resource: "删除资源 · Codex",
              restore_resource: "恢复资源 · Codex",
              undo_update: "撤销编辑 · Codex",
              create_folder: "新建文件夹 · Codex",
            }[x.action] || x.action,
            x.target,
          ];
          actions = x.bytes ? Math.ceil(x.bytes / 1024) + " KB" : "—";
        }
        return (
          '<tr data-index="' +
          j +
          '">' +
          cells.map((c) => "<td>" + esc(c) + "</td>").join("") +
          "<td>" +
          actions +
          "</td></tr>"
        );
      })
      .join("") +
    "</tbody>";
  if (!rows.length) $("#note").textContent = "暂无匹配记录";
}
$("nav").onclick = (e) => {
  if (e.target.tagName === "BUTTON") {
    i = tabs.indexOf(e.target.textContent);
    $("input").value = "";
    draw();
  }
};
$("input").oninput = draw;
$("#filter").onchange = draw;
$("#refresh").onclick = refresh;
const select = (key, label, values, v) =>
  "<label>" +
  label +
  '<select name="' +
  key +
  '">' +
  values
    .map(
      (k) =>
        '<option value="' +
        esc(k) +
        '" ' +
        (k === v ? "selected" : "") +
        ">" +
        esc(key === "role" ? roles[k] : k || "未分类") +
        "</option>",
    )
    .join("") +
  "</select></label>";
function openForm(action, x = {}) {
  const title = {
    feedback: "更新进展",
    edit: "编辑资源",
    device: "管理设备",
    invite: "创建邀请",
    remove: "移入回收站",
    deleteFolder: "删除空文件夹（无法恢复）",
    restore: "恢复资源",
    stop: "停用邀请",
  }[action];
  let fields =
    "<label>" +
    (action === "invite" ? "邀请对象" : "名称") +
    '<input required maxlength="180" name="name" value="' +
    esc(x.name) +
    '"></label>';
  if (action === "feedback")
    fields = '<div class="issueText">' + esc(x.text) + '</div>' +
      select("status", "处理状态", ["待处理", "处理中", "已解决"], x.status) +
      '<label>处理说明<textarea name="note" rows="4" maxlength="400">' + esc(x.note) + '</textarea></label>';
  else if (action === "edit")
    fields +=
      select(
        "type",
        "类型",
        ["Skill", "Page", "Component", "Asset"],
        x.type,
      ) +
      select("folder", "文件夹", ["", ...d.folders], x.folder) +
      '<label>署名<input name="author" value="' +
      esc(x.author) +
      '"></label><label>简介<textarea name="desc">' +
      esc(x.desc) +
      "</textarea></label>";
  else if (["invite", "device"].includes(action)) {
    fields += select("role", "权限", action === "invite" ? ["viewer","editor","trial"] : x.role === "trial" ? ["trial"] : ["viewer","editor"], x.role);
    if (action === "invite")
      fields +=
        "<small>体验成员从创建邀请起有效 7 天，其他邀请长期有效。</small>" +
        '<label>可使用次数<input name="limit" type="number" min="1" max="100" value="1" required></label>';
    else
      fields +=
        '<label><span><input type="checkbox" name="disabled" ' +
        (x.disabled ? "checked" : "") +
        "> 停用此设备</span></label>";
  } else fields = "<p>确认对「" + esc(x.name) + "」执行此操作？</p>";
  m.innerHTML =
    "<form><h2>" +
    title +
    "</h2>" +
    fields +
    '<p></p><footer><button type="button">取消</button><button type="submit">确认</button></footer></form>';
  if (["remove", "deleteFolder"].includes(action)) {
    const submit = m.querySelector("[type=submit]");
    submit.className = "danger";
    submit.textContent = action === "remove" ? "确认移除" : "确认删除";
  }
  m.querySelector("button").onclick = () => m.close();
  m.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    const payload = Object.fromEntries(new FormData(e.target));
    const btn = e.submitter;
    btn.disabled = true;
    try {
      await api({
        ...payload,
        ...(action === "feedback" ? {updated:x.updated} : {}),
        ...(action === "deleteFolder"
          ? { deleteFolder: true, folder: x.name, revision: d.revision }
          : {}),
        action,
        id: x.id,
        limit: Number(payload.limit),
      });
      m.close();
      if (action === "invite") {
        i = 1;
        $("input").value = "";
      }
      await refresh();
    } catch (err) {
      m.querySelector("p").textContent = err.message;
      btn.disabled = false;
    }
  };
  m.showModal();
}
$("#new").onclick = () => openForm("invite");
$("table").onclick = async (e) => {
  const a = e.target.dataset.action;
  if (!a) return;
  const x = rows[e.target.closest("tr").dataset.index];
  if (a === "copy") {
    await navigator.clipboard.writeText(location.origin + "/#join=" + x.secret);
    e.target.textContent = "已复制";
  } else openForm(a, x);
};
async function start() {
  if (location.hash.startsWith("#owner=")) {
    const body = location.hash.slice(7);
    history.replaceState(null, "", "/admin.html");
    await fetch("/join", { method: "POST", body });
  }
  await refresh();
}
start();
