"""阶段7：生成动态设计系统预览网站（Demo「设计系统」模块的独立版，8 个栏目）
页面结构和样式取自 Demo（base.css / ds.css / display.css / icons.js），渲染逻辑在 scripts/site/site.js；样式、图标、脚本都写进 index.html，不另建 assets 文件夹。
网站不内嵌数据：打开时从 data/ 实时读取 token.json、design.md、components/ 与 patterns/ 下的 spec.json，
组件预览里的 Token 变量也按 token.json 实时覆盖。改 data/ 后刷新即可看到变化。
产出：index.html、预览.command、data/<components|patterns>/index.json
用法：python3 -I s7_site.py <工作目录> [Demo目录]
Demo 样式默认用本 skill 自带的 scripts/site/demo/（取自 01_demo/design-system-demo/assets）；Demo 更新后可传入 Demo 目录。"""
import sys, json, re, pathlib, subprocess, shutil, stat
work = pathlib.Path(sys.argv[1])
HERE = pathlib.Path(__file__).resolve().parent / "site"
DATA = work / "data"
plan = json.load(open(work / "_trace/plan.json"))

# 预览页上报高度（预览页主动告知父页面，便于 iframe 自适应）
POST = """<script>(function(){function h(){var g=document.querySelector('.pv-gallery,.pv-pattern')||document.body;try{parent.postMessage({pvHeight:Math.ceil(g.getBoundingClientRect().height)},'*')}catch(e){}}addEventListener('load',function(){h();setTimeout(h,400);setTimeout(h,1200);if(window.ResizeObserver)new ResizeObserver(h).observe(document.body)})})();</script>"""
for p in list(DATA.glob("components/**/*.html")) + list(DATA.glob("patterns/**/*.html")):
    s = p.read_text()
    if "pvHeight" not in s: p.write_text(s.replace("</body>", POST + "</body>"))

# 组件 / Pattern 索引：浏览器不能列目录，网站按索引顺序逐个读取 spec.json
order = {g: i for i, g in enumerate(plan["componentGroups"])}
def index(sub):
    specs = [(p, json.load(open(p))) for p in sorted((DATA / sub).rglob("spec.json"))]
    porder = {g: i for i, g in enumerate(plan.get("patternGroups", []))}   # 源规范给了 Pattern 分类时按它排
    specs.sort(key=(lambda x: (order.get(x[1]["group"], 99), x[1]["name"])) if sub == "components" else (lambda x: (porder.get(x[1]["group"], 99), x[1]["name"])))
    ix = {"groups": plan["componentGroups"] if sub == "components" else (plan.get("patternGroups") or sorted({s["group"] for _, s in specs if s.get("group")})),
          "items": [str(p.relative_to(DATA / sub)) for p, _ in specs]}
    if sub == "patterns" and plan.get("patternShortNames"): ix["shortNames"] = plan["patternShortNames"]
    (DATA / sub).mkdir(exist_ok=True)
    json.dump(ix, open(DATA / sub / "index.json", "w"), ensure_ascii=False, indent=1)
    return len(specs)
nc, npat = index("components"), index("patterns")

# 网站自身的配置（名称、源规范、logo 颜色、字体示例文字）
CFG = {"name": plan["name"], "source": json.load(open(work / "_trace/inventory.json"))["source"],
       "logo": plan.get("logoColor", "#0A59F7"), "sample": plan.get("typeSample", "鸿蒙设计 HarmonyOS Aa 123")}

# Demo 样式与图标
if len(sys.argv) > 2: A = pathlib.Path(sys.argv[2]) / "assets"; CSSDIR, ICONJS = A / "css", A / "js/icons.js"
else: CSSDIR, ICONJS = HERE / "demo", HERE / "demo/icons.js"
css = "\n".join((CSSDIR / f).read_text() for f in ("base.css", "ds.css", "display.css"))
css = re.sub(r"@font-face\s*\{[^}]*\}", "", css).replace("url(../img/sidebar-bg.png)", "none")
need = ["sec-overview", "sec-color", "sec-type", "sec-spacing", "sec-radius", "sec-shadow", "sec-component", "grid", "chev-down", "chevron-left", "ds-logo", "copy", "info", "search", "edit", "check", "close", "usage", "history", "spark", "sync", "chevron-right", "eye"]
icons = json.loads(subprocess.run(["node", "-e", f'global.window={{}};require({json.dumps(str(ICONJS))});const I=window.ICONS;console.log(JSON.stringify(Object.fromEntries({json.dumps(need)}.map(k=>[k,I[k]||""]))))'], capture_output=True, text=True, check=True).stdout)
CSS = css + "\n" + (HERE / "extra.css").read_text() + "\n" + (HERE / "manage.css").read_text()  # alpha 扩展：嵌入 Octo 时的管理模式样式
JS = (HERE / "site.js").read_text().replace("</", "<\\/")
INIT = ("window.ICONS=" + json.dumps(icons, ensure_ascii=False) + ";window.SITE=" + json.dumps(CFG, ensure_ascii=False) + ";").replace("</", "<\\/")

(work / "index.html").write_text(f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{CFG["name"]} · 设计系统</title>
<style>{CSS}</style></head>
<body><div class="dsd" id="app"></div>
<script>{INIT}</script>
<script>
{JS}</script>
</body></html>
""")
cmd = work / "预览.command"
shutil.copy(HERE / "预览.command", cmd); cmd.chmod(0o755)
print("site:", work / "index.html", nc, "components", npat, "patterns")
