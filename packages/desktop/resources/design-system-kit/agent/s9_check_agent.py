"""阶段 8 校验：Agent 版设计系统包。
用法：python3 -I S/agent/s9_check_agent.py <包目录> [<W>]
检查（全部必须通过）：
  1. check.mjs 跑通：components/*/snippets.html、patterns/**/template.html、patterns/blocks/*/snippets.html、examples/*.html 全部 0 错误
  2. 登记文件：id / name / summary / knowledge 必填；knowledge 里的路径都存在；workflows 每条有 id、by（platform | source-skill）、level、when，
     source-skill 有 skill（以 < 开头的示意条目只提醒）
  3. 包内没有 system-prompt.md（意图规则统一在 Octo 插件里）
  4. SKILL.md frontmatter 的 name = 包目录名，正文含「先判断用户这句话要做什么」；README.md 存在
结果写到 <W>/_trace/agent-check.json（给了 W 时），并打印。
"""
import json, re, sys, subprocess
from pathlib import Path

P = Path(sys.argv[1]).resolve()
W = Path(sys.argv[2]) if len(sys.argv) > 2 else None
res = {"package": str(P), "pageCheck": {}, "registration": [], "forbidden": [], "skill": [], "warnings": []}

pages = sorted(list(P.glob("components/*/snippets.html")) + list(P.glob("patterns/**/template.html"))
               + list(P.glob("patterns/blocks/*/snippets.html")) + list(P.glob("examples/*.html")))
fails = []
for i in range(0, len(pages), 40):
    chunk = pages[i:i + 40]
    out = subprocess.run(["node", str(P / "scripts/check.mjs"), *map(str, chunk)], capture_output=True, text=True).stdout
    for m in re.finditer(r"^(\S.*\.html)\n  错误 (\d+) 个，提醒 (\d+) 个", out, re.M):
        if m.group(2) != "0":
            fails.append({"file": str(Path(m.group(1)).relative_to(P)), "errors": int(m.group(2))})
    res["pageCheck"].setdefault("output", []).append(out[-4000:] if fails else "")
res["pageCheck"] = {"pages": len(pages), "failed": fails,
                    "byKind": {k: len([p for p in pages if k in str(p.relative_to(P))]) for k in ("components/", "patterns/blocks/", "template.html", "examples/")}}

reg_path = P / "OCTO_DESIGN_SYSTEM.json"
if not reg_path.exists():
    res["registration"].append("缺少 OCTO_DESIGN_SYSTEM.json")
else:
    reg = json.loads(reg_path.read_text())
    for k in ("id", "name", "summary", "knowledge"):
        if not reg.get(k): res["registration"].append(f"缺少字段 {k}")
    for k, v in (reg.get("knowledge") or {}).items():
        if not (P / v).exists(): res["registration"].append(f"knowledge.{k} 指向的 {v} 不存在")
    for i, w in enumerate(reg.get("workflows") or []):
        for f in ("id", "by", "level", "when"):
            if not w.get(f): res["registration"].append(f"workflows[{i}] 缺少 {f}")
        if w.get("by") not in ("platform", "source-skill"): res["registration"].append(f"workflows[{i}].by 只能是 platform / source-skill")
        if w.get("by") == "source-skill":
            if not w.get("skill"): res["registration"].append(f"workflows[{i}] 是 source-skill 但没有 skill")
            elif w["skill"].startswith("<"): res["warnings"].append(f"workflows[{i}] 是示意条目（skill={w['skill']}），插件会跳过")
            elif w["skill"] == P.name: res["registration"].append(f"workflows[{i}].skill 和包目录同名")

for f in P.rglob("system-prompt.md"):
    res["forbidden"].append(str(f.relative_to(P)))

sk = P / "SKILL.md"
if not sk.exists():
    res["skill"].append("缺少 SKILL.md")
else:
    s = sk.read_text()
    m = re.search(r"^---\n.*?^name:\s*(\S+)", s, re.S | re.M)
    if not m or m.group(1) != P.name: res["skill"].append(f"SKILL.md 的 name（{m.group(1) if m else '无'}）应等于包目录名 {P.name}")
    if "先判断用户这句话要做什么" not in s: res["skill"].append("SKILL.md 缺少「先判断用户这句话要做什么」")
    if "{{" in s: res["skill"].append("SKILL.md 里还有没渲染的模板占位 {{…}}")
if not (P / "README.md").exists(): res["skill"].append("缺少 README.md（设计手册）")

ok = not (fails or res["registration"] or res["forbidden"] or res["skill"])
res["ok"] = ok
if W: (W / "_trace" / "agent-check.json").write_text(json.dumps(res, ensure_ascii=False, indent=2))
print(json.dumps(res, ensure_ascii=False, indent=2))
sys.exit(0 if ok else 1)
