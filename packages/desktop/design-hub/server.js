const express = require("express"),
  app = express(),
  { dir, load, save, create } = require("./db"),
  Zip = require("adm-zip"),
  fs = require("fs");
const sync = require("./sync");
const port = process.env.PORT || 4317;
app.use((req, res, next) => {
  const host = process.env.HUB_BUCKET ? req.headers.host : "127.0.0.1:" + port;
  if (req.headers.host !== host) return res.sendStatus(403);
  // 本机模式下页面会被嵌入桌面端主界面；允许本地网络预检请求（OPTIONS），
  // 否则 Chromium 的 Private Network Access 预检会被 403 拦截。
  if (!process.env.HUB_BUCKET && req.method === "OPTIONS") {
    const origin = req.headers.origin;
    if (origin) {
      res.set({
        "Access-Control-Allow-Origin": origin,
        "Vary": "Origin",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers":
          req.headers["access-control-request-headers"] || "Content-Type",
        "Access-Control-Allow-Private-Network": "true",
      });
    }
    return res.sendStatus(204);
  }
  if (
    req.method !== "GET" &&
    !process.env.HUB_BUCKET &&
    req.headers.origin !== "http://" + host
  )
    return res.sendStatus(403);
  res.set({
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Private-Network": "true",
    // 本机模式下页面会被嵌入桌面端主界面 iframe，不能设置 frame-ancestors 'none'；
    // 云端模式保留原有限制。
    "Content-Security-Policy": `default-src 'self';connect-src 'self' ${process.env.HUB_BUCKET ? "https://" + process.env.HUB_BUCKET + ".s3." + process.env.AWS_REGION + ".amazonaws.com" : ""};style-src 'self' 'unsafe-inline';img-src 'self' data: blob: ${process.env.HUB_BUCKET ? "https://" + process.env.HUB_BUCKET + ".s3." + process.env.AWS_REGION + ".amazonaws.com" : ""};object-src 'none'${process.env.HUB_BUCKET ? ";frame-ancestors 'none'" : ""}`,
  });
  next();
});
app.use(express.static(__dirname + "/public"), express.json({ limit: "3mb" }));
app.use(async (req, res, next) => {
  if (process.env.HUB_BUCKET) return next();
  if (
    req.method === "POST" &&
    ["/edit", "/upload", "/feedback"].includes(req.path)
  ) {
    if (sync.currentRole() === "viewer") return res.sendStatus(403);
    try {
      await sync.pullBeforeWrite();
    } catch {}
  }
  next();
});
app.get("/icons.js", (q, r) =>
  r.sendFile(__dirname + "/public/lucide.min.js"),
);
app.get("/db", (q, r) =>
  r.json({
    ...(({ items, folders, revision }) => ({ items, folders, revision }))(
      load(),
    ),
    config: process.env.HUB_BUCKET
      ? null
      : "cd '" + __dirname.replaceAll("'", "'\\''") + "' && npm run connect",
    role: process.env.HUB_BUCKET ? undefined : sync.currentRole(),
    syncEnabled: process.env.HUB_BUCKET ? undefined : sync.enabled,
  }),
);
if (!process.env.HUB_BUCKET) {
  app.get("/admin-api", (q, r) => r.json({
    localFeedback: true, feedback: load().feedback || [], items: [], folders: [],
    devices: [], invites: [], trash: [], log: []
  }));
  app.get("/feedback", (q,r)=>r.json(load().feedback || []));
  app.post("/feedback",(q,r)=>{
    const d=load();
    const feedback=q.body || {};
    const status=require("./hub-tools").feedback(d,feedback,true);
    if(status===200) {
      const action=feedback.id ? "处理反馈" : "提交反馈";
      const target=feedback.id
        ? String(feedback.status || "")
        : String(feedback.text || "").trim().slice(0, 20);
      sync.audit(d, action, target);
      save(d);
      sync.afterWrite(action, target);
    }
    r.status(status).json(status===200);
  });
  app.get("/sync", async (q, r) => {
    try {
      r.json(await sync.status());
    } catch (e) {
      r.json({ enabled: sync.enabled, role: sync.currentRole(), lastError: e.message });
    }
  });
  app.post("/sync", async (q, r) => {
    try {
      r.json(await sync.syncNow());
    } catch (e) {
      r.status(409).json({ error: e.message, ...(await sync.status()) });
    }
  });
}
app.post("/edit", (q, r) => {
  const d = load(),
    { folder, id, remove } = q.body;
  let logAction = "",
    logTarget = "";
  if (q.body.batch !== undefined) {
    const { batch, ids, revision } = q.body;
    if (
      !["move", "remove"].includes(batch) ||
      !Array.isArray(ids) ||
      !ids.length ||
      ids.some((v) => typeof v !== "string")
    )
      return r.sendStatus(400);
    const selected = new Set(ids);
    const targets = d.items.filter((x) => selected.has(x.id));
    if (
      revision !== d.revision ||
      targets.length !== ids.length ||
      selected.size !== ids.length
    )
      return r.sendStatus(409);
    if (batch === "remove") {
      d.trash.unshift(...targets);
      d.items = d.items.filter((x) => !selected.has(x.id));
    } else {
      if (folder !== "" && !d.folders.includes(folder))
        return r.sendStatus(409);
      for (const item of targets) item.folder = folder;
    }
    logAction = batch === "remove" ? "批量移入回收站" : "批量移动资源";
    logTarget =
      ids.length +
      " 项 · " +
      targets
        .map((x) => x.name)
        .slice(0, 4)
        .join("、") +
      (batch === "move" ? " → " + (folder || "未分类") : "");
  } else if (q.body.deleteFolder === true) {
    if (!require("./folders").removeFolder(d, folder, q.body.revision))
      return r.sendStatus(409);
    logAction = "删除文件夹";
    logTarget = folder;
  } else if (id) {
    const item = d.items.find((x) => x.id === id);
    if (
      !item ||
      (q.body.revision !== undefined && q.body.revision !== d.revision)
    )
      return r.sendStatus(409);
    if (q.body.metadata) {
      const {
        metadata: { name, desc, type, author },
        picture,
        revision,
      } = q.body;
      if (revision !== d.revision) return r.sendStatus(409);
      if (
        ![name, desc, author].every((v) => typeof v === "string") ||
        !name.trim() ||
        name.length > 180 ||
        author.length > 180 ||
        desc.length >= 10000 ||
        !["Page", "Demo", "Component", "Skill", "Asset"].includes(type)
      )
        return r.sendStatus(400);
      if (picture === "default" || picture === "") item.coverId = picture;
      else if (picture !== undefined) {
        if (
          typeof picture !== "string" ||
          !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(picture)
        )
          return r.sendStatus(400);
        item.coverId = require("crypto").randomUUID() + ".jpg";
        fs.mkdirSync(dir + "/covers", { recursive: true });
        fs.writeFileSync(
          dir + "/covers/" + item.coverId,
          Buffer.from(picture.split(",")[1], "base64"),
        );
      }
      Object.assign(item, { name: name.trim(), desc, type, author });
      logAction = "编辑资源";
      logTarget = item.name;
    } else if (remove) {
      logAction = "移入回收站";
      logTarget = item.name;
      d.trash.push(item);
      d.items = d.items.filter((x) => x.id !== id);
    } else if (folder === "" || d.folders.includes(folder)) {
      item.folder = folder;
      logAction = "移动资源";
      logTarget = item.name + " → " + (folder || "未分类");
    } else return r.sendStatus(409);
  } else if (q.body.revision !== undefined && q.body.revision !== d.revision)
    return r.sendStatus(409);
  else if (
    typeof folder === "string" &&
    folder.trim() &&
    !d.folders.includes(folder)
  ) {
    const parts = folder.split("/");
    if (parts.some((p) => !p.trim()) || parts.length > 8) throw Error();
    parts.forEach((_, i) => {
      const name = parts.slice(0, i + 1).join("/");
      if (!d.folders.includes(name)) d.folders.push(name);
    });
    logAction = "创建文件夹";
    logTarget = folder;
  }
  sync.audit(d, logAction, logTarget);
  save(d);
  sync.afterWrite(logAction || "更新资源库", logTarget);
  r.json(true);
});
const upload = require("multer")({
  preservePath: true,
  defParamCharset: "utf8",
  limits: { files: 100, fileSize: 52428800 },
});
app.post("/upload", upload.array("file"), (q, r) => {
  const d = load(),
    { name, type, folder, desc, author, url } = q.body,
    files = Object.create(null);
  let size = 0;
  function add(n, b) {
    if (
      !n ||
      n
        .split(/[\\/]/)
        .some((s) => !s || s.startsWith(".") || s === "node_modules") ||
      n.includes(":")
    )
      return;
    if ((size += b.length) > 52428800 || Object.keys(files).length >= 200)
      throw Error();
    files[n] = b;
  }
  for (const f of q.files) {
    if (/\.zip$/i.test(f.originalname)) {
      for (const e of new Zip(f.buffer).getEntries())
        if (!e.isDirectory) {
          if (e.header.size > 52428800 - size) throw Error();
          add(e.entryName, e.getData());
        }
    } else add(f.originalname, f.buffer);
  }
  if (url) {
    if (!/^https?:\/\//i.test(url)) throw Error();
    add("link.txt", Buffer.from(url));
  }
  if (!Object.keys(files).length || !name.trim()) throw Error();
  if (folder && !d.folders.includes(folder)) return r.sendStatus(409);
  const created = create(
    {
      name,
      type,
      folder,
      desc,
      author: author || "我",
      url,
      time: Date.now(),
    },
    files,
  );
  d.items.unshift(created);
  sync.audit(d, "上传资源", created.name);
  save(d);
  sync.afterWrite("上传资源", created.name);
  r.json(true);
});
app.get("/covers/:name", (q, r) => {
  if (
    !/^[a-f0-9-]{36}\.jpg$/.test(q.params.name) ||
    !load().items.some((x) => x.coverId === q.params.name)
  )
    return r.sendStatus(404);
  r.sendFile(dir + "/covers/" + q.params.name);
});
app.get("/file/:id/:i", (q, r) => {
  const x = load().items.find((a) => a.id === q.params.id),
    i = Number(q.params.i);
  if (!x || !x.files[i]) return r.sendStatus(404);
  const p = dir + "/" + (x.storage || x.id) + "/" + i;
  if (
    q.query.preview !== undefined &&
    /\.(png|jpe?g|webp|gif)$/i.test(x.files[i].name)
  )
    return r.type(x.files[i].name.split(".").pop()).sendFile(p);
  r.download(p, x.files[i].name.split("/").pop());
});
app.get("/zip/:id", (q, r) => {
  const x = load().items.find((a) => a.id === q.params.id);
  if (!x) return r.sendStatus(404);
  const z = new Zip();
  const read = name => fs.readFileSync(dir + "/" + (x.storage || x.id) + "/" + x.files.findIndex(f=>f.name===name));
  const fitted = q.query.original === undefined && require("./hub-tools").adaptive(x,read);
  x.files.forEach((f, i) =>
    z.addFile(
      f.name,
      fitted && f.name === "index.html" ? fitted : read(f.name),
    ),
  );
  if (q.query.original === undefined && x.type === "Page" && !z.getEntry("index.html") &&
      z.getEntry("dsl.json") && z.getEntry("previews/01-page.png")) {
    z.addFile("index.html", Buffer.from('<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}img{display:block;max-width:100%;margin:auto}</style><img src="previews/01-page.png" alt="设计画板">'));
  }
  r.attachment(x.name + ".zip").send(z.toBuffer());
});
app.use((e, q, r, n) => r.status(400).json(false));
module.exports = app;
if (require.main === module) {
  app.listen(port, "127.0.0.1", () => console.log("http://127.0.0.1:" + port));
  sync.start();
}
