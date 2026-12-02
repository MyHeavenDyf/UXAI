"""阶段 8：导出 Agent 版（机械部分 + 模板渲染 + 组装）。

用法：python3 -I S/agent/s9_agent_pack.py <W> <OUT> [--dry]
  <W>    转化工作目录（data/、index.html、预览.command、转化报告.md、_trace/）
  <OUT>  交付根目录：生成 <OUT>/<dirName>/（设计系统包）和 <OUT>/<site>-预览站/（预览网站，W 去掉 _src/_agent）

读取：
  <W>/_trace/agent.json   登记信息与配置（模型写，字段见 references/Agent版.md）
  <W>/_agent/             模型补写的文件：README.md、patterns/（index.md、各骨架 README / template）、
                          components.base.css、components.extra.css（可选）、examples/（可选）
生成（脚本）：
  tokens/tokens.css、tokens/tokens.md、components/<css>、components/index.md、components/<组件>/README.md + snippets.html、
  patterns/<骨架>/template.html（agent.json 的 patternTemplates）、patterns/blocks/<区块>/（blockGroups）、
  SKILL.md、OCTO_DESIGN_SYSTEM.json、scripts/check.mjs（由 templates/ 渲染）
两种组件样式（styleMode，auto 时自动判断）：
  prefix    普通 preview.css：类名统一加前缀，「定格状态类」另外生成真实 :hover / :focus-visible / :active（GTS 路线）
  tailwind  源组件库编译好的 Tailwind：类名原样，不加前缀，片段只去掉 pv- 类和 data-pv-* 属性（能源路线）
"""
import json, re, sys, html, shutil
from pathlib import Path

W = Path(sys.argv[1]); OUT_ROOT = Path(sys.argv[2])
HERE = Path(__file__).resolve().parent
TPL = HERE / "templates"
DATA = W / "data"
AG = W / "_agent"
cfg = json.loads((W / "_trace" / "agent.json").read_text())

# ---- alpha 扩展：Pixso 设计组件关联（管理员在 Octo 设计系统页关联并发布）----
# data/pixso/mappings.json：{ "<分类>/<组件目录>": {fileKey, nodeId, componentKey?, designName, url, ...} }
# 有关联的组件，片段根元素加 data-pixso-* 属性；Agent 复制片段时原样保留，导入 Pixso 时据此替换为真实组件实例。
PIXSO_FILE = DATA / "pixso" / "mappings.json"
PIXSO = json.loads(PIXSO_FILE.read_text()) if PIXSO_FILE.exists() else {}
PIXSO_SIG = {}
PIXSO_RULE = ("**设计组件关联（必须遵守）**：`mappings.json` 里列出的组件已关联 Pixso 设计组件，它们的片段根元素带 `data-ds-component`、`data-pixso-*` 属性。"
              "页面用到这些组件时，**每一处都要从该组件 README.md / snippets.html 复制完整片段（含根元素和这些属性）**，只改文字和数量，不要自己重写外层、不要删改属性；"
              "页面骨架 template.html 里的同类组件也要换成带属性的片段。自检会检查：用了这些组件的类却没有对应属性会报错。"
              "导出到 Pixso 时，带这些属性的元素会被替换成真实的设计组件实例。")
if PIXSO:
    cfg["extraRules"] = list(cfg.get("extraRules", [])) + [PIXSO_RULE]

def pixso_attr_text(folder, mp):
    attrs = {"data-ds-component": folder, "data-pixso-file-key": mp["fileKey"], "data-pixso-node-id": mp["nodeId"],
             "data-pixso-component-key": mp.get("componentKey"), "data-pixso-name": mp.get("designName")}
    return "".join(f' {k}="{html.escape(str(v))}"' for k, v in attrs.items() if v)

from html.parser import HTMLParser
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
class _Tags(HTMLParser):
    """记录每个开始标签在源码里的位置、类名和父元素，供按识别类打关联属性。"""
    def __init__(self, src):
        super().__init__(convert_charrefs=False)
        self.lines = [0]
        for m in re.finditer("\n", src): self.lines.append(m.end())
        self.tags, self.stack = [], []
    def handle_starttag(self, tag, attrs):
        line, col = self.getpos()
        start = self.lines[line - 1] + col
        text = self.get_starttag_text() or ""
        a = dict(attrs)
        self.tags.append({"start": start, "end": start + len(text), "text": text, "cls": (a.get("class") or "").split(),
                          "ds": a.get("data-ds-component"), "parent": self.stack[-1] if self.stack else None})
        if tag not in VOID and not text.endswith("/>"): self.stack.append(len(self.tags) - 1)
    def handle_endtag(self, tag):
        if self.stack: self.stack.pop()

def tag_pixso(src, rules):
    """rules: [(folder, mp, sig, mode)]；mode=self 给带识别类的元素打属性，mode=parent 给识别类元素的父元素打属性。"""
    p = _Tags(src)
    try: p.feed(src); p.close()
    except Exception: return src
    hosts = {}
    for folder, mp, sig, mode in rules:
        for i, t in enumerate(p.tags):
            if sig not in t["cls"]: continue
            h = i if mode == "self" else t["parent"]
            if h is None or p.tags[h]["ds"]: continue
            hosts.setdefault(h, (folder, mp))
    for h in sorted(hosts, key=lambda k: -p.tags[k]["start"]):
        t, (folder, mp) = p.tags[h], hosts[h]
        cut = t["end"] - (2 if t["text"].endswith("/>") else 1)
        src = src[:cut] + pixso_attr_text(folder, mp) + src[cut:]
    return src

short = cfg["short"]
dir_name = cfg.get("dirName") or f"{cfg['id']}-design-system"
OUT = OUT_ROOT / dir_name
if OUT.exists():
    sys.exit(f"输出目录已存在：{OUT}（不覆盖已有产出，换一个 OUT 或先把旧的移走）")
OUT.mkdir(parents=True)
root_cls = cfg.get("rootClass") or f"{short}-root"
asset_dir = cfg.get("assetDir") or short
css_name = cfg.get("cssFile") or f"{short}.css"
short_name = cfg.get("shortName") or cfg["name"].replace("设计系统", "").strip()

pcss_raw = (DATA / "preview.css").read_text()
mode = cfg.get("styleMode", "auto")
if mode == "auto":
    mode = "tailwind" if re.search(r"tailwindcss v\d|@layer\s+utilities|\.[\w-]+\\\[", pcss_raw[:200000]) else "prefix"
PFX = cfg.get("prefix") or f"{short}-"
INF = " *（推断）*"

# ======================= tokens =======================
tok = json.loads((DATA / "token.json").read_text())
css = (DATA / "token.css").read_text()
if cfg.get("tokensKeepSourceHeader"):
    head = f"/* {cfg['name']} Token（{cfg.get('themeNote', '浅色')}）。生成页面时第一个引入本文件；颜色、尺寸、圆角、字体、阴影只用这里的变量。\n   下方原文件头保留源包说明，变量名与值逐字取自源包。 */\n"
else:
    css = re.sub(r"^/\*.*?\*/\s*", "", css, flags=re.S)
    head = f"/* {cfg['name']} Token（{cfg.get('themeNote', '浅色主题')}）。生成页面时第一个引入本文件；颜色、间距、圆角、字号、阴影只用这里的变量。 */\n"
(OUT / "tokens").mkdir()
(OUT / "tokens" / "tokens.css").write_text(head + css)
defined = set(re.findall(r"--([\w-]+)\s*:", css))
used_by = {m.group(1): m.group(2).strip() for m in re.finditer(r"--([\w-]+)\s*:[^;]*;\s*/\*\s*used by ([^*]+?)\s*\*/", css)}
text_used = {m.group(1): m.group(2).strip() for m in re.finditer(r"/\*\s*@([\w-]+)[^*]*?used by ([^·*]+?)\s*(?:·|\*/)", css)}

usage = cfg.get("tokenUsage", {})           # 模型补写的用途：{token 名: 说明}，统一标推断
usage_default = cfg.get("tokenUsageDefault", {})  # {family 或 分组 label: 兜底说明}
scene_labels = set(cfg.get("sceneGroups", []))
scene_use = {}
for fam in ("spacing", "other"):
    for g in (tok.get(fam) or {}).get("groups", []):
        if g.get("label") in scene_labels:
            for t in g["tokens"]:
                scene_use.setdefault(t.get("ref"), []).append(t["name"])

md = [f"# {short_name} Token 速查", "",
      "生成页面时用 `var(--名字)` 引用。先按「用途」找，找不到再看色板。",
      "「用途」来自源规范的说明，或源 CSS 里的「used by」消费方标注；后带 *（推断）* 的是源规范没写、由模型按名称和规范上下文补写的。", ""]
md += cfg.get("tokenNotesTop", [])
inferred = 0
for fam in ["color", "typography", "spacing", "radius", "shadow", "other"]:
    for g in (tok.get(fam) or {}).get("groups", []):
        label = g.get("label") or g.get("id")
        toks = g.get("tokens", [])
        if g.get("kind") == "palette":
            if not any(l.startswith("## 基础色板") for l in md):
                md += ["", "## 基础色板", "", cfg.get("paletteNote", "基础色板不直接用于界面控件，界面优先用语义 Token；仅图表、分类标记、插画等没有语义 Token 时取用。" + INF), "",
                       f"| 色系 | {cfg.get('paletteHeader', '色阶')} |", "| --- | --- |"]
            md.append(f"| {label} | " + " ".join(f"`{t['name']}` {t['value']}" for t in toks) + " |")
            inferred += len(toks)
            continue
        if label in scene_labels:
            md += ["", f"### {'间距' if fam == 'spacing' and not label.startswith('间距') else ''}{label}", "", "| 场景 | 用哪个 Token |", "| --- | --- |"]
            md += [f"| {t['name']} | `{t.get('ref')}`（{t['value']}） |" for t in toks]
            continue
        composite = fam == "typography" and toks and ((toks[0].get("refs") or {}).get("fontFamily") or str(toks[0].get("token", "")).startswith("@"))
        if composite:
            md += ["", f"## 文字样式（{label}）", "",
                   "每级文字样式在 CSS 里拆成 5 个变量：`-font-family / -font-size / -font-weight / -line-height / -letter-spacing`，要一起用。",
                   "", "| 样式 | 字号 / 字重 / 行高 | 用途 |", "| --- | --- | --- |"]
        else:
            md += ["", f"## {fam} · {label}" if cfg.get("tokenHeading") == "family-label" else f"## {label}", "", "| Token | 值 | 用途 |", "| --- | --- | --- |"]
        for t in toks:
            n = t["name"]
            desc = (t.get("desc") or "").strip()
            if not desc and n in used_by: desc = "组件使用：" + used_by[n]
            if not desc and n in text_used: desc = "组件使用：" + text_used[n]
            if not desc and n in scene_use: desc = "；".join(scene_use[n]) + " *（据「" + "、".join(sorted(scene_labels)) + "」）*"
            if not desc:
                d = usage.get(n) or usage_default.get(label) or usage_default.get(fam) or "通用"
                desc = d + INF; inferred += 1
            desc = desc.replace("|", "\\|")
            if composite:
                md.append(f"| `{t.get('token', n)}` | {t.get('fontSize')} / {t.get('fontWeight')} / {t.get('lineHeight')} | {desc} |")
                continue
            if fam == "typography" and t.get("fontSize"):
                val = f"{t['fontSize']} / {t.get('lineHeight', '')}（行高 `{(t.get('refs') or {}).get('lineHeight', '')}`）"
            else:
                val = str(t.get("value"))
            val = val.replace("|", "\\|")
            flag = "" if n.lstrip("-") in defined else "（无 CSS 变量）"
            md.append(f"| `{t.get('token') or n}`{flag} | {val} | {desc} |")
fams = cfg.get("fontFamilyVars", [])
if fams:
    md += ["", "## 字体家族", "", "| Token | 值 |", "| --- | --- |"]
    for k in fams:
        m = re.search(rf"--{re.escape(k)}:\s*([^;]+);", css)
        if m: md.append(f"| `{k}` | {m.group(1).strip()} |")
md += [""] + cfg.get("tokenNotesBottom", []) if cfg.get("tokenNotesBottom") else []
(OUT / "tokens" / "tokens.md").write_text("\n".join(md) + "\n")

# ======================= 组件样式 =======================
(OUT / "components").mkdir()
base_extra = (AG / "components.base.css").read_text() if (AG / "components.base.css").exists() else ""
tail_extra = (AG / "components.extra.css").read_text() if (AG / "components.extra.css").exists() else ""
classes_out = set()
if mode == "prefix":
    pcss = re.sub(r"/\*.*?\*/", "", pcss_raw, flags=re.S)
    STATE = cfg.get("frozenStates") or {"hover": ":hover", "hov": ":hover", "focus": ":focus-visible", "active": ":active"}
    DIS = "".join(f":not(.{PFX}{c})" for c in cfg.get("disabledClasses", ["disabled", "dis"])) + ":not([disabled])"
    out_rules, live_rules = [], []
    for sel, body in re.findall(r"([^{}]+)\{([^{}]*)\}", pcss):
        sel = sel.strip()
        if not sel or "pv-" in sel or sel in ("html,body", "body"): continue
        parts = []
        for s in sel.split(","):
            s = s.strip()
            if s == "*": parts.append(f".{root_cls} *, .{root_cls}"); continue
            parts.append(re.sub(r"\.([A-Za-z][\w-]*)", lambda m: "." + PFX + m.group(1), s))
        psel = ", ".join(parts)
        classes_out.update(re.findall(rf"\.({re.escape(PFX)}[\w-]+)", psel))
        out_rules.append(f"{psel}{{{body.strip()}}}")
        live = []
        for s in parts:
            for st, pseudo in STATE.items():
                if re.search(rf"\.{re.escape(PFX)}{st}(?![\w-])", s):
                    live.append(re.sub(rf"\.{re.escape(PFX)}{st}(?![\w-])", DIS + pseudo, s))
        if live: live_rules.append(f"{', '.join(live)}{{{body.strip()}}}")
    frozen = ", ".join(f".{PFX}{s}" for s in ("hover", "focus", "active"))
    comp_css = (f"/* {short_name} 组件样式（Agent 版）。\n   来源：预览样式 preview.css，类名统一加 {PFX} 前缀；「状态类」({frozen}) 用于静态展示，\n"
                f"   另由脚本生成对应的真实交互态（:hover / :focus-visible / :active）。\n   依赖：先引入 tokens/tokens.css。页面根元素加 class=\"{root_cls}\"。 */\n"
                + base_extra + "\n/* ==== 组件（来自预览样式） ==== */\n" + "\n".join(out_rules)
                + "\n\n/* ==== 真实交互态（脚本由状态类生成） ==== */\n" + "\n".join(live_rules) + "\n" + tail_extra)
else:
    comp_css = (f"/* {short_name} 组件样式（Agent 版）。\n   来源：源包 Storybook 编译出的 Tailwind 样式（data/preview.css），类名不加前缀、不改写。\n"
                "   组件片段用的就是这些类名；悬停、聚焦、按下等交互态由 Tailwind 的 hover:/focus-within:/enabled: 变体自动生效。\n"
                f"   依赖：先引入 tokens/tokens.css。页面根元素加 class=\"{root_cls}\"。\n   文件末尾「Agent 版补充」一节由模型补写 *（推断）*。 */\n"
                + base_extra + pcss_raw + ("\n\n/* ==== Agent 版补充 *（推断）* ==== */\n" + tail_extra if tail_extra else ""))
(OUT / "components" / css_name).write_text(comp_css)

# ======================= 片段 =======================
def mark_src_svgs(h):
    """源组件包自带的彩色图标在 SVG 属性里写了颜色：加 data-<short>-source，自检跳过。"""
    def f(m):
        svg = m.group(0)
        if re.search(r'\s(?:fill|stroke|stop-color)="(?:#|rgb)', svg) and f"data-{short}-source" not in svg[:300]:
            svg = svg.replace("<svg", f"<svg data-{short}-source", 1)
        return svg
    return re.sub(r"<svg\b.*?</svg>", f, h, flags=re.S)

# prefix 模式：预览样式里真正有规则的类（排除只给预览画廊排版用的 pv- 规则，如 .pv-item.grow）
pv_classes = set()
if mode == "prefix":
    for sel, _ in re.findall(r"([^{}]+)\{([^{}]*)\}", re.sub(r"/\*.*?\*/", "", pcss_raw, flags=re.S)):
        if "pv-" not in sel:
            pv_classes.update(re.findall(r"\.([A-Za-z][\w-]*)", sel))
dropped = {}

def keep_cls(c):
    if c.startswith("pv-"): return False
    if c in pv_classes: return True
    dropped[c] = dropped.get(c, 0) + 1   # 预览画廊的排版类（grow、g16…），组件样式里没有，留着自检会报错
    return False

def clean(h):
    if mode == "prefix":
        h = re.sub(r'class="([^"]*)"', lambda m: 'class="' + " ".join(PFX + c for c in m.group(1).split() if keep_cls(c)) + '"', h)
        h = re.sub(r' data-pv-[\w-]+="[^"]*"', "", h)
        return h.replace(' class=""', "")
    h = re.sub(r' data-pv-[\w-]+(="[^"]*")?', "", h)
    def fix(m):
        cs = [c for c in m.group(1).split() if not c.startswith("pv-")]
        return f' class="{" ".join(cs)}"' if cs else ""
    return mark_src_svgs(re.sub(r' class="([^"]*)"', fix, h))

def combo_body_file(f):
    s = f.read_text()
    m = re.search(r'<div class="pv-gallery pv-combo">(.*)</div><script', s, re.S)
    if not m: return None
    inner = re.sub(r'^<div class="pv-host[^"]*">', "", m.group(1))
    return re.sub(r"</div>$", "", inner)

def load_combos(cdir):
    """两种预览格格式：v4 预览 html 内嵌 pv-data（combos[key] = {cls, html}）；v3 preview.json + combos/NNN.html。"""
    hfile = next((p for p in cdir.glob("*.html")), None)
    pvd, items = {}, []
    if hfile:
        m = re.search(r'<script type="application/json" id="pv-data">(.*?)</script>', hfile.read_text(), re.S)
        if m:
            pvd = json.loads(m.group(1))
            for key, c in pvd.get("combos", {}).items():
                items.append((key, c.get("html", ""), c.get("cls", "")))
    if not items and (cdir / "preview.json").exists():
        pvd = json.loads((cdir / "preview.json").read_text())
        for key, rel in pvd.get("combos", {}).items():
            b = combo_body_file(cdir / rel)
            if b is not None: items.append((key, b, ""))
    labels = {}
    for v in pvd.get("variants", []) + ([pvd["states"]] if pvd.get("states") else []):
        for o in v.get("options", []):
            labels[(v["key"], o["value"])] = o["label"]
    groups = {}
    for key, body, cls in items:
        body = clean(body).strip()
        if cls and mode == "prefix":
            cls = " ".join(PFX + x for x in cls.split() if keep_cls(x))
        if cls:
            body = f'<div class="{cls}">{body}</div>'
        kv = dict(p.split("=", 1) for p in key.split("&") if "=" in p)
        lab = " · ".join(labels.get((k, v), v) for k, v in kv.items())
        if body in groups:  # 去掉定格属性后完全相同的组合（悬停 / 按下只是定格展示）合并
            groups[body][2].append(lab)
        else:
            groups[body] = [re.sub(r"[^\w-]", "-", key.replace("&", "--").replace("=", "-")), key, [lab]]
    out = []
    for body, (sid, key, labs) in groups.items():
        lab = labs[0] if len(labs) == 1 else labs[0] + "（同：" + "、".join(l.split(" · ")[-1] for l in labs[1:]) + "，交互态由 CSS 处理）"
        out.append((sid, key, lab, body))
    return out

def write_snippets(od, title, name, secs, depth):
    up = "../" * depth
    (od / "snippets.html").write_text(
        f'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title} {name} 片段</title>\n'
        f'<link rel="stylesheet" href="{up}tokens/tokens.css"><link rel="stylesheet" href="{up}components/{css_name}">\n'
        f'<style>{cfg.get("snippetPageCss", "body{margin:0;padding:24px}section{margin:0 0 24px}h3{margin:0 0 8px;font-weight:normal}")}</style>\n'
        f'</head><body class="{root_cls}">\n<h1{(" style=" + chr(34) + cfg["snippetH1Style"] + chr(34)) if cfg.get("snippetH1Style") else ""}>{title} {name}</h1>\n'
        + "\n".join(f'<section id="{sid}" data-combo="{html.escape(key)}">\n<h3>{html.escape(lab)}</h3>\n<!-- 片段开始 -->\n{body}\n<!-- 片段结束 -->\n</section>' for sid, key, lab, body in secs)
        + "\n</body></html>\n")

def tx(x):
    return (x.get("text") or x.get("t") or "") if isinstance(x, dict) else str(x)

def readme(d, secs):
    name, title, group = d["name"], d["title"], d["group"]
    summ = d.get("summary")
    summ = tx(summ) if isinstance(summ, dict) else (summ or "")
    rules = d.get("rules") or {}
    r = [f"# {title} {name}", "", summ, "", f"分组：{group}。源规范：`{d.get('source', '')}`。", ""]
    use = rules.get("use") or d.get("use")
    if use: r += ["## 怎么用", ""] + [f"- {tx(x)}" for x in use] + [""]
    if rules.get("dont"): r += ["## 不要", ""] + [f"- {tx(x)}" for x in rules["dont"]] + [""]
    if d.get("parts"): r += ["## 组成", ""] + [f"- {p['part']}：{tx(p)}" if isinstance(p, dict) and p.get("part") else f"- {tx(p)}" for p in d["parts"]] + [""]
    if d.get("variants"): r += ["## 类型", ""] + [f"- {tx(x)}" for x in d["variants"]] + [""]
    if d.get("props"):
        r += ["## 属性", "", "| 属性 | 取值 | 说明 |", "| --- | --- | --- |"]
        r += [f"| `{p['name']}` | {p.get('values', '')} | {tx(p)} |".replace("\n", " ") for p in d["props"]] + [""]
    if d.get("states"): r += ["## 状态", ""] + [f"- `{s['name']}`：{tx(s)}" if isinstance(s, dict) and s.get("name") else f"- {tx(s)}" for s in d["states"]] + [""]
    if d.get("visual"): r += ["## 视觉参数", ""] + [f"- {tx(x)}" for x in d["visual"]] + [""]
    if d.get("bindings"):
        r += ["## Token 绑定", "", "| 部位 | Token |", "| --- | --- |"]
        r += [f"| {b['part']} | {' '.join('`' + t + '`' for t in b['tokens'])} |" for b in d["bindings"]] + [""]
    elif (d.get("tokens") or {}).get("used"):
        r += ["## 用到的 Token", "", " ".join(f"`{u}`" for u in d["tokens"]["used"]), ""]
    if d.get("gaps"): r += ["## 设计缺口（源规范没定义，不要自行补）", ""] + [f"- {tx(x)}" for x in d["gaps"]] + [""]
    if d.get("notInSource"): r += [f"源规范未说明：{'、'.join(d['notInSource'])}。", ""]
    if mode == "prefix":
        hint = (f"复制下面的 HTML 使用（需已引入 tokens.css 和 {css_name}）。真实页面里交互态由 CSS 自动处理，"
                f"不要手写 `{PFX}hover`、`{PFX}focus`、`{PFX}active` 这些「定格展示」类；`{PFX}disabled`/`{PFX}dis`、`{PFX}sel`、`{PFX}on` 这类表示真实状态的类按需保留。")
    else:
        hint = (f"复制下面的 HTML 使用（需已引入 tokens.css 和 {css_name}）。类名是源组件库的 Tailwind 类，原样保留，不要改写、拆分或拼接；"
                "悬停、聚焦、按下由 CSS 自动处理。片段里的 `style=\"…\"` 尺寸来自源组件的几何定义，一并保留。")
    r += ["## 代码片段", "", hint, ""]
    if secs:
        sid, key, lab, body = secs[0]
        if len(body) > 6000:
            r += [f"默认（{lab}）：片段较长（约 {len(body) // 1000} KB），不在这里展开，见 [snippets.html](snippets.html#{sid})。", ""]
        else:
            r += [f"默认（{lab}）：", "", "```html", body, "```", ""]
        if len(secs) > 1:
            r += ["其他类型与状态见 `snippets.html`：", ""] + [f"- [{lab}](snippets.html#{sid})" for sid, key, lab, _ in secs[1:]] + [""]
    else:
        r += ["（没有该项的预览片段，按上面的规则用组件样式里已有的类拼装。）", ""]
    return "\n".join(r)

idx = json.loads((DATA / "components" / "index.json").read_text())
rows, n_snip = {}, 0
for item in idx["items"]:
    sp = DATA / "components" / item
    d = json.loads(sp.read_text())
    secs = load_combos(sp.parent)
    # 文件夹名取 data/ 里的目录名：源规范有英文名重复时（如 GTS 两个 Dropdown），目录名已带区分后缀，不会互相覆盖
    folder = sp.parent.name
    mp = PIXSO.get(str(sp.parent.relative_to(DATA / "components")))
    if mp and secs:
        # 识别类：片段里第一个组件类（如按钮 gts-btn、页签 gts-tb）。在片段根元素上 → 给带该类的元素打属性；
        # 在子元素上（页签的每个 tab）→ 给它的父元素打属性。导出完成后按这个规则给整个包的 html 统一打属性。
        snip_root = re.match(r'\s*<[a-zA-Z][\w-]*([^>]*)>', secs[0][3])
        snip_root_cls = (re.search(r'class="([^"]*)"', snip_root.group(1)).group(1).split() if snip_root and 'class="' in snip_root.group(1) else [])
        snip_first = re.search(r'class="([^"]*)"', secs[0][3])
        sig = next((c for c in snip_root_cls if c.startswith(PFX)), None) or next((c for c in (snip_first.group(1).split() if snip_first else []) if c.startswith(PFX)), None)
        if sig: PIXSO_SIG[folder] = (sig, "self" if sig in snip_root_cls else "parent", mp)
    od = OUT / "components" / folder; od.mkdir(parents=True)
    write_snippets(od, d["title"], d["name"], secs, 2)
    (od / "README.md").write_text(readme(d, secs))
    s = d.get("summary"); s = tx(s) if isinstance(s, dict) else (s or "")
    rows.setdefault(d["group"], []).append((folder, d["title"], s, len(secs)))
    n_snip += len(secs)
ci = [f"# {short_name} 组件目录", "", "先在这里挑组件，再只打开要用的组件文件夹（`<英文名>/README.md`）。" + ("页面级骨架和区块在 `../patterns/index.md`。" if (AG / "patterns").exists() else ""), ""]
for g in idx["groups"]:
    ci += [f"## {g}", "", "| 组件 | 中文 | 是什么 / 什么时候用 | 片段数 |", "| --- | --- | --- | --- |"]
    ci += [f"| [{n}]({n}/README.md) | {t} | {s.replace('|', '/')} | {k} |" for n, t, s, k in rows.get(g, [])] + [""]
(OUT / "components" / "index.md").write_text("\n".join(ci))

# ======================= patterns =======================
def match_close(h, start, tag):
    """从 start（某个 <tag 的位置）找到配对的 </tag> 结束位置。"""
    depth = 0
    for m in re.finditer(rf"<(/?){tag}\b[^>]*?(/?)>", h[start:]):
        if m.group(2): continue
        depth += -1 if m.group(1) else 1
        if depth == 0: return start + m.end()
    return len(h)

def story_roots(s):
    out = []
    for m in re.finditer(r'<div class="pv-item"><span class="cap">([^<]*)</span><div class="pv-story"[^>]*>', s):
        end = match_close(s, m.start() + len('<div class="pv-item"><span class="cap">') + len(m.group(1)) + len("</span>"), "div")
        inner_start = m.end()
        inner_end = s.rfind("</div>", inner_start, end)
        out.append((m.group(1), s[inner_start:inner_end]))
    return out

pidx_path = DATA / "patterns" / "index.json"
pidx = json.loads(pidx_path.read_text()) if pidx_path.exists() else {"items": []}
n_blocks = 0
for item in pidx["items"]:
    if item.split("/")[0] not in cfg.get("blockGroups", []): continue
    sp = DATA / "patterns" / item
    d = json.loads(sp.read_text())
    s = next(sp.parent.glob("*.html")).read_text()
    secs = [(re.sub(r"[^\w-]", "-", cap.lower()), cap, cap, clean(b).strip()) for cap, b in story_roots(s)]
    od = OUT / "patterns" / "blocks" / d["name"]; od.mkdir(parents=True)
    write_snippets(od, d["title"], d["name"], secs, 3)
    (od / "README.md").write_text(readme(d, secs[:1] + [(a, b, c, "") for a, b, c, _ in secs[1:]]))
    n_blocks += 1

for pt in cfg.get("patternTemplates", []):
    sp = DATA / "patterns" / pt["from"]
    s = next(sp.glob("*.html")).read_text()
    roots = story_roots(s)
    body = roots[0][1] if roots else re.search(r"<body[^>]*>(.*)</body>", s, re.S).group(1)
    body = re.sub(r' data-pv-[\w-]+(="[^"]*")?', "", body)
    keep = pt.get("keepRows", 3)
    def trim_tbody(m):
        rows_ = re.findall(r"<tr\b.*?</tr>", m.group(2), re.S)
        return m.group(1) + "".join(rows_[:keep]) + "</tbody>"
    body = re.sub(r"(<tbody[^>]*>)(.*?)</tbody>", trim_tbody, body, flags=re.S)
    def big_img(m):
        tag = m.group(0)
        src = re.search(r'src="([^"]*)"', tag).group(1)
        if len(src) <= 5000: return tag
        attrs = {k: v for k, v in re.findall(r'([\w-]+)="([^"]*)"', tag) if k not in ("src", "alt", "aria-hidden")}
        alt = re.search(r'alt="([^"]*)"', tag)
        a = " ".join(f'{k}="{v}"' for k, v in attrs.items())
        return (f"<!-- 源样例此处是一张内嵌图片（约 {len(src) // 1000} KB），已换成同尺寸占位块；需要真实图片时换回 <img> -->"
                f'<span role="img" aria-label="{(alt.group(1) if alt and alt.group(1) else "图片")}" {a} style="display:block;background:var({pt.get("placeholderBg", "--" + short + "-placeholder")})"></span>')
    body = re.sub(r"<img\b[^>]*>", big_img, body)
    for old, new, why in pt.get("replace", []):
        body = body.replace(old, new)
    body = mark_src_svgs(body) if mode == "tailwind" else body
    slot = pt.get("contentSlot")
    if slot:
        m = re.search(rf'<(\w+)\b[^>]*data-slot="{re.escape(slot)}"[^>]*>', body)
        if m:
            end = match_close(body, m.start(), m.group(1))
            close_at = body.rfind("</", m.end(), end)
            body = (body[:m.end()] + "<!-- ===== 内容区开始：生成页面时只改这里。外壳和导航保留，只改文字和选中项 ===== -->"
                    + body[m.end():close_at] + "<!-- ===== 内容区结束 ===== -->" + body[close_at:])
    for tag, note in pt.get("notes", {}).items():
        i = body.find(f"<{tag}")
        if i >= 0: body = body[:i] + f"<!-- {note} -->" + body[i:]
    doc = ("<!doctype html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n"
           f"<title>{pt['title']} · {short_name}</title>\n"
           f"<!-- 生成页面时把这两行改成 {asset_dir}/tokens.css 和 {asset_dir}/{css_name}（见 SKILL.md 生成步骤） -->\n"
           f"<link rel=\"stylesheet\" href=\"../../tokens/tokens.css\">\n<link rel=\"stylesheet\" href=\"../../components/{css_name}\">\n"
           f"</head>\n<body class=\"{root_cls}\">\n<!-- 来源：源样例「{pt['from']}」的渲染 DOM，表格只保留 {keep} 行。类名原样，不要改写。 -->\n"
           + body + "\n</body>\n</html>\n")
    od = OUT / "patterns" / pt["slug"]; od.mkdir(parents=True, exist_ok=True)
    (od / "template.html").write_text(doc)

# 模型补写的文件：README.md、patterns/、examples/
for f in ("README.md",):
    shutil.copy(AG / f, OUT / f)
for sub in ("patterns", "examples"):
    if (AG / sub).exists():
        shutil.copytree(AG / sub, OUT / sub, dirs_exist_ok=True)

# ======================= 模板：SKILL.md、登记文件、check.mjs =======================
def render(t, ctx):
    t = re.sub(r"\{\{#(\w+)\}\}(.*?)\{\{/\1\}\}", lambda m: m.group(2) if ctx.get(m.group(1)) else "", t, flags=re.S)
    return re.sub(r"\{\{(\w+)\}\}", lambda m: str(ctx.get(m.group(1), m.group(0))), t)

has_patterns = (OUT / "patterns" / "index.md").exists()
has_templates = bool(cfg.get("patternTemplates"))
flows = [w for w in cfg.get("workflows", []) if w.get("by") == "source-skill"]
ctx = dict(cfg)
ctx.update({
    "dirName": dir_name, "rootClass": root_cls, "assetDir": asset_dir, "cssFile": css_name, "prefix": PFX, "shortName": short_name,
    "prefixMode": mode == "prefix", "tailwindMode": mode == "tailwind", "hasPatterns": has_patterns, "hasTemplates": has_templates, "noTemplates": not has_templates,
    "sourceSkills": "\n".join(f"  - {w['when']}：用 skill 工具加载 `{w['skill']}`，按它的流程做。" for w in flows if not w["skill"].startswith("<"))
                     or "  - 本设计系统没有登记源 Skill。",
    "extraRules": "\n".join(f"- {x}" for x in cfg.get("extraRules", [])),
    "dataRules": "\n".join(f"   - {x}" for x in cfg.get("dataRules", [])),
})
skill = render((TPL / "SKILL.md.tpl").read_text(), ctx)
skill = re.sub(r"\n{3,}", "\n\n", skill)
(OUT / "SKILL.md").write_text(skill)

reg = json.loads(render((TPL / "OCTO_DESIGN_SYSTEM.template.json").read_text(), {k: (json.dumps(v, ensure_ascii=False)[1:-1] if isinstance(v, str) else v) for k, v in ctx.items()}))
reg["knowledge"] = {"entry": "SKILL.md", "guide": "README.md", "tokensCss": "tokens/tokens.css", "tokensRef": "tokens/tokens.md",
                    "componentsCss": f"components/{css_name}", "components": "components/index.md",
                    **({"patterns": "patterns/index.md"} if has_patterns else {}), "check": "scripts/check.mjs"}
if not has_patterns:
    reg["loading"]["L2"]["load"] = [x for x in reg["loading"]["L2"]["load"] if not x.startswith("patterns/")]
    reg["loading"]["L2"]["onDemand"] = [x for x in reg["loading"]["L2"]["onDemand"] if not x.startswith("patterns/")]
if n_blocks:
    reg["loading"]["L2"]["onDemand"].insert(2, "patterns/blocks/*/README.md")
if not has_templates:
    reg["loading"]["L2"]["onDemand"] = [x.replace("（cp 复制，不通读）", "") for x in reg["loading"]["L2"]["onDemand"]]
reg["workflows"] = [{"id": "generate-prototype", "by": "platform", "level": "L2", "when": "生成或修改页面、组件的 HTML 原型"},
                    {"id": "spec-qa", "by": "platform", "level": "L1", "when": f"询问{short_name}的颜色、字号、间距、组件用法"}] + cfg.get("workflows", [])
reg["source"] = cfg.get("source", {})
reg["octo"] = {"skillName": dir_name, "installTo": f"~/.config/octo/skill/{dir_name}/",
               "skillConfig": f"启动时 registerDesignSystems() 自动登记：skill 里写 {dir_name}（type=octo_make, import=true），designSystemSkills.skillList 加 {{label:'{dir_name}'}}",
               **({"note": cfg["octoNote"]} if cfg.get("octoNote") else {})}
(OUT / "OCTO_DESIGN_SYSTEM.json").write_text(json.dumps(reg, ensure_ascii=False, indent=2) + "\n")
if PIXSO:
    rules = [(folder, mp, sig, mode) for folder, (sig, mode, mp) in PIXSO_SIG.items()]
    tagged = 0
    for f in [*OUT.rglob("*.html"), *OUT.glob("components/*/README.md"), *OUT.glob("patterns/**/README.md")]:
        s = f.read_text()
        n = tag_pixso(s, rules)
        if n != s: f.write_text(n); tagged += 1
    print(f"Pixso 关联：{len(rules)} 个组件，打属性的文件 {tagged} 个")
    (OUT / "mappings.json").write_text(json.dumps({k.split("/")[-1]: {**v, **({"signature": PIXSO_SIG[k.split("/")[-1]][0]} if k.split("/")[-1] in PIXSO_SIG else {})} for k, v in PIXSO.items()}, ensure_ascii=False, indent=2) + "\n")

(OUT / "scripts").mkdir()
chk = (TPL / "check.mjs").read_text()
chk = chk.replace("__MODE__", mode).replace("__PREFIX__", PFX).replace("__ROOT__", root_cls).replace("__CSS__", css_name)
chk = chk.replace("__SHORT__", short).replace("__NAME__", short_name)
(OUT / "scripts" / "check.mjs").write_text(chk)

# ======================= 预览站（包外） =======================
site = OUT_ROOT / f"{cfg.get('siteName', short_name)}-预览站"
if not site.exists():
    shutil.copytree(W, site, ignore=shutil.ignore_patterns("_src", "_agent", ".DS_Store"))

stat = {"mode": mode, "package": str(OUT), "site": str(site), "tokensDefined": len(defined), "tokenUsageInferred": inferred,
        "components": sum(len(v) for v in rows.values()), "snippets": n_snip, "blocks": n_blocks,
        "templates": len(cfg.get("patternTemplates", [])), "prefixedClasses": len(classes_out), "droppedPreviewClasses": dropped}
(W / "_trace" / "agent-pack.json").write_text(json.dumps(stat, ensure_ascii=False, indent=2))
print(json.dumps(stat, ensure_ascii=False, indent=2))
