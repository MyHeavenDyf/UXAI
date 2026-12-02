#!/usr/bin/env node
// __NAME__ 原型自检：node scripts/check.mjs <页面.html> [更多页面…]
// 由规范转化 Skill v5「导出 Agent 版」生成；样式来源模式：__MODE__
//   prefix   组件类统一带前缀 __PREFIX__：页面里出现 __PREFIX__ 开头但组件样式里没有的类 → 错误
//   tailwind 组件类是源组件库编译好的 Tailwind：类名既不在组件样式里、也不在页面 <style> 里定义 → 错误
//            （页面没有 Tailwind 编译，新写的工具类不会生效）
// 错误（必须修）：写死颜色、引用不存在的 Token、不存在的类名、没有引入 tokens.css / __CSS__
// 提醒（建议修）：定格展示类、页面私有类没用 page- 前缀、写死字体、写死字号、根元素没有 __ROOT__
// 源组件包自带的彩色图标标了 data-__SHORT__-source，不算写死颜色；页面自己不要加这个属性
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MODE = "__MODE__", PFX = "__PREFIX__", ROOT = "__ROOT__", CSS = "__CSS__", SHORT = "__SHORT__";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tokensCss = readFileSync(join(root, "tokens/tokens.css"), "utf8");
const compCss = readFileSync(join(root, "components", CSS), "utf8");
const PIXSO = (() => {
  try {
    return JSON.parse(readFileSync(join(root, "mappings.json"), "utf8"));
  } catch {
    return {};
  }
})();

const unescapeCss = (s) =>
  s.replace(/\\([0-9a-fA-F]{1,6}) ?/g, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\(.)/g, "$1");
const unescapeHtml = (s) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
function classesOf(css) {
  const out = new Set();
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of noComments.matchAll(/([^{}]+)\{/g)) {
    const sel = m[1];
    if (/^\s*@/.test(sel)) continue;
    for (const c of sel.matchAll(/\.((?:\\[0-9a-fA-F]{1,6} ?|\\.|[\w-])+)/g)) {
      if (c.index > 0 && /\d/.test(sel[c.index - 1])) continue; // 小数，如 .5em
      out.add(unescapeCss(c[1]));
    }
  }
  return out;
}
const tokens = new Set([...tokensCss.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
const compVars = new Set([...compCss.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
const classes = classesOf(compCss);
const FROZEN = new Set(["hover", "hov", "focus", "active"].map((s) => PFX + s));
const COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch)\s*\(/g;
const NAMED = /(?:^|[\s:;,(])(red|blue|green|black|white|gray|grey|orange|yellow|purple|pink)(?=[\s;,)!]|$)/gi;
const INLINED = new RegExp(`data-${SHORT}-(tokens|components)`);

let failed = 0;
for (const file of process.argv.slice(2)) {
  const src = readFileSync(file, "utf8");
  const errors = [], warns = [];
  const lineOf = (i) => src.slice(0, i).split("\n").length;
  const cssChunks = [], styleBlocks = [];
  for (const m of src.matchAll(/<style([^>]*)>([\s\S]*?)<\/style>/g)) {
    if (INLINED.test(m[1])) continue;
    cssChunks.push({ text: m[2], at: m.index });
    styleBlocks.push(m[2]);
  }
  for (const m of src.matchAll(/\sstyle="([^"]*)"/g)) cssChunks.push({ text: unescapeHtml(m[1]), at: m.index });
  const localClasses = classesOf(styleBlocks.join("\n"));
  const localVars = new Set();
  for (const c of cssChunks) for (const m of c.text.matchAll(/--([\w-]+)\s*:/g)) localVars.add(m[1]);
  for (const c of cssChunks) {
    const noComments = c.text.replace(/\/\*[\s\S]*?\*\//g, "");
    const noVars = noComments.replace(/--[\w-]+\s*:[^;]*;?/g, "");
    for (const m of noVars.matchAll(COLOR)) errors.push(`第 ${lineOf(c.at)} 行 写死颜色 ${m[0]}…，改用颜色 Token`);
    for (const m of noVars.matchAll(NAMED)) errors.push(`第 ${lineOf(c.at)} 行 写死颜色 ${m[1]}，改用颜色 Token`);
    for (const m of noComments.matchAll(/var\(--([\w-]+)/g))
      if (!tokens.has(m[1]) && !compVars.has(m[1]) && !localVars.has(m[1])) errors.push(`第 ${lineOf(c.at)} 行 不存在的 Token --${m[1]}`);
    if (/font-family\s*:(?![^;]*var\()/.test(noComments)) warns.push(`第 ${lineOf(c.at)} 行 写死字体，改用字体 Token`);
    for (const m of noComments.matchAll(/font-size\s*:\s*(\d+)px/g)) warns.push(`第 ${lineOf(c.at)} 行 写死字号 ${m[1]}px，改用字号 Token`);
  }
  const noSrcSvg = src.replace(new RegExp(`<svg\\b[^>]*data-${SHORT}-source[\\s\\S]*?<\\/svg>`, "g"), (s) => s.replace(/[^\n]/g, " "));
  for (const m of noSrcSvg.matchAll(/\s(?:fill|stroke|color|bgcolor|stop-color)="(#[0-9a-fA-F]{3,8}|rgba?\([^"]*\))"/g))
    errors.push(`第 ${lineOf(m.index)} 行 属性里写死颜色 ${m[1]}`);
  const bodyAt = Math.max(0, src.search(/<body/));
  for (const m of src.slice(bodyAt).matchAll(/\sclass="([^"]*)"/g)) {
    const at = lineOf(bodyAt + m.index);
    for (const raw of m[1].split(/\s+/)) {
      if (!raw) continue;
      const c = unescapeHtml(raw);
      if (MODE === "prefix") {
        if (!c.startsWith(PFX)) continue;
        if (!classes.has(c)) errors.push(`第 ${at} 行 不存在的类名 ${c}（页面私有类请换前缀）`);
        else if (FROZEN.has(c)) warns.push(`第 ${at} 行 ${c} 是预览定格类，真实页面交互态由 CSS 处理`);
        continue;
      }
      if (classes.has(c)) continue;
      if (localClasses.has(c)) {
        if (!c.startsWith("page-")) warns.push(`第 ${at} 行 页面私有类 ${c} 建议加 page- 前缀，避免和组件类混淆`);
        continue;
      }
      if (/[:\[\]]/.test(c) || /^-?[a-z]+(-[\w.]+)+$/.test(c))
        errors.push(`第 ${at} 行 类名 ${c} 不在 ${CSS} 里（页面没有 Tailwind 编译，新写的工具类不生效）；用片段里已有的类，或在 <style> 里写 page- 私有类`);
      else errors.push(`第 ${at} 行 未定义的类名 ${c}（在 <style> 里定义，或改用 ${CSS} 已有的类）`);
    }
  }
  const esc = CSS.replace(/\./g, "\\.");
  const hasTokens = new RegExp(`tokens\\.css|data-${SHORT}-tokens`).test(src), hasComp = new RegExp(`${esc}|data-${SHORT}-components`).test(src);
  if (!hasTokens) errors.push("没有引入 tokens/tokens.css");
  if (!hasComp) errors.push(`没有引入 components/${CSS}`);
  if (!new RegExp(`class="[^"]*\\b${ROOT}\\b`).test(src)) warns.push(`根元素没有 ${ROOT} 类`);
  // alpha 扩展：已关联 Pixso 设计组件的组件，页面用到时必须保留片段根元素上的关联属性
  for (const [comp, mp] of Object.entries(PIXSO)) {
    const tagged = [...src.matchAll(new RegExp(`<[a-zA-Z][^>]*\\sdata-ds-component="${comp}"[^>]*>`, "g"))].map((m) => m[0]);
    for (const tag of tagged)
      if (!tag.includes(`data-pixso-node-id="${mp.nodeId}"`) || !tag.includes(`data-pixso-file-key="${mp.fileKey}"`))
        errors.push(`${comp} 的 Pixso 关联属性被改动了：从 components/${comp}/README.md 重新复制片段根元素的属性`);
    if (!mp.signature) continue;
    const uses = [...src.slice(bodyAt).matchAll(/\sclass="([^"]*)"/g)].filter((m) => m[1].split(/\s+/).includes(mp.signature)).length;
    if (uses && !tagged.length)
      errors.push(`页面用了 ${comp}（类 ${mp.signature}）但没有保留 Pixso 设计组件关联：从 components/${comp}/README.md 或 snippets.html 复制完整片段（根元素带 data-ds-component="${comp}" 和 data-pixso-*），不要自己重写外层`);
  }
  const uniq = (a) => [...new Set(a)];
  console.log(`\n${file}\n  错误 ${uniq(errors).length} 个，提醒 ${uniq(warns).length} 个`);
  for (const e of uniq(errors).slice(0, 40)) console.log("  ✗ " + e);
  for (const w of uniq(warns).slice(0, 20)) console.log("  ! " + w);
  if (errors.length) failed++;
}
process.exit(failed ? 1 : 0);
