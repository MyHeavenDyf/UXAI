#!/usr/bin/env node
// __NAME__ 原型自检：node scripts/check.mjs <页面.html> [更多页面…]
// 由 octo-ds-kit __KIT__ 构建生成，内置本版本的类名清单、Token 清单和 Pixso 关联清单。
// 错误（必须修）：写死颜色、引用不存在的 Token、不存在的 __PREFIX__ 类名、没有引入 tokens.css / __CSS__、
//                 改动或丢失 Pixso 关联属性、用了已改名的旧 Token / 旧类名、用了已停用的组件
// 提醒（建议修）：定格展示类、页面私有类没用 page- 前缀、写死字体、写死字号、根元素没有 __ROOT__
import { readFileSync } from "node:fs";

const DATA = __DATA__;
const PFX = DATA.prefix, ROOT = DATA.rootClass, CSS = DATA.cssFile;
const RENAMED = DATA.renamed ?? { tokens: {}, classes: {} }, DEPRECATED = DATA.deprecated ?? {};
const tokens = new Set([...DATA.tokens, ...DATA.localVars]), classes = new Set(DATA.classes), FROZEN = new Set(DATA.frozen);
const unescapeHtml = (s) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const classesOf = (css) => {
  const out = new Set();
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{/g)) {
    if (/^\s*@/.test(m[1])) continue;
    for (const c of m[1].matchAll(/\.([A-Za-z_][\w-]*)/g)) out.add(c[1]);
  }
  return out;
};
const COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch)\s*\(/g;
const NAMED = /(?:^|[\s:;,(])(red|blue|green|black|white|gray|grey|orange|yellow|purple|pink)(?=[\s;,)!]|$)/gi;

const dropFallbacks = (text, known) => {
  let out = "", i = 0;
  for (const m of text.matchAll(/var\(\s*--([\w-]+)\s*,/g)) {
    if (m.index < i || !known(m[1])) continue;
    let depth = 1, j = m.index + m[0].length;
    for (; j < text.length && depth > 0; j++) depth += text[j] === "(" ? 1 : text[j] === ")" ? -1 : 0;
    out += text.slice(i, m.index) + `var(--${m[1]})`;
    i = j;
  }
  return out + text.slice(i);
};

let failed = 0;
for (const file of process.argv.slice(2)) {
  const src = readFileSync(file, "utf8");
  const errors = [], warns = [];
  const lineOf = (i) => src.slice(0, i).split("\n").length;
  const chunks = [], blocks = [];
  for (const m of src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) { chunks.push({ text: m[1], at: m.index }); blocks.push(m[1]); }
  for (const m of src.matchAll(/\sstyle="([^"]*)"/g)) chunks.push({ text: unescapeHtml(m[1]), at: m.index });
  const local = classesOf(blocks.join("\n"));
  const localVars = new Set();
  for (const c of chunks) for (const m of c.text.matchAll(/--([\w-]+)\s*:/g)) localVars.add(m[1]);
  for (const c of chunks) {
    const t = c.text.replace(/\/\*[\s\S]*?\*\//g, "");
    // var(--已有 Token, 兜底值)：兜底值用不到，不算写死（不存在的 Token 下面另报）
    const noVars = dropFallbacks(t.replace(/--[\w-]+\s*:[^;]*;?/g, ""), (n) => tokens.has(n) || localVars.has(n));
    for (const m of noVars.matchAll(COLOR)) errors.push(`第 ${lineOf(c.at)} 行 写死颜色 ${m[0]}…，改用颜色 Token`);
    for (const m of noVars.matchAll(NAMED)) errors.push(`第 ${lineOf(c.at)} 行 写死颜色 ${m[1]}，改用颜色 Token`);
    for (const m of t.matchAll(/var\(--([\w-]+)/g))
      if (RENAMED.tokens[m[1]]) errors.push(`第 ${lineOf(c.at)} 行 Token --${m[1]} 已改名为 --${RENAMED.tokens[m[1]]}，请用新名`);
      else if (!tokens.has(m[1]) && !localVars.has(m[1])) errors.push(`第 ${lineOf(c.at)} 行 不存在的 Token --${m[1]}`);
    if (/font-family\s*:(?![^;]*var\()/.test(t)) warns.push(`第 ${lineOf(c.at)} 行 写死字体，改用字体 Token`);
    for (const m of t.matchAll(/font-size\s*:\s*(\d+)px/g)) warns.push(`第 ${lineOf(c.at)} 行 写死字号 ${m[1]}px，改用字号 Token`);
  }
  // 源组件库自带的彩色图形（data-ds-source 标记的 <svg>）原样保留，不查颜色
  const art = src.replace(/<svg\b[^>]*\sdata-ds-source[\s\S]*?<\/svg>/g, (m) => m.replace(/[^\n]/g, " "));
  for (const m of art.matchAll(/\s(?:fill|stroke|color|bgcolor|stop-color)="(#[0-9a-fA-F]{3,8}|rgba?\([^"]*\))"/g))
    errors.push(`第 ${lineOf(m.index)} 行 属性里写死颜色 ${m[1]}`);
  const bodyAt = Math.max(0, src.search(/<body/));
  const body = src.slice(bodyAt);
  for (const m of body.matchAll(/\sclass="([^"]*)"/g)) {
    const at = lineOf(bodyAt + m.index);
    for (const c of m[1].split(/\s+/).filter(Boolean).map(unescapeHtml)) {
      if (!c.startsWith(PFX)) {
        if (local.has(c)) { if (!c.startsWith("page-")) warns.push(`第 ${at} 行 页面私有类 ${c} 建议加 page- 前缀`); }
        // 源组件库编译好的样式（如 Tailwind）：页面没有 Tailwind 编译，只有已编译的类会生效
        else if (DATA.vendored && !classes.has(c)) errors.push(`第 ${at} 行 类名 ${c} 不在 ${CSS} 里（页面没有 Tailwind 编译，不要新写工具类；需要新样式写 page- 私有类）`);
        continue;
      }
      if (RENAMED.classes[c]) errors.push(`第 ${at} 行 类名 ${c} 已改名为 ${RENAMED.classes[c]}，请用新名（从组件 README 重新复制片段）`);
      else if (DEPRECATED[c]) errors.push(`第 ${at} 行 组件 ${DEPRECATED[c]}（${c}）已停用，请换成组件目录里的其他组件`);
      else if (!classes.has(c)) errors.push(`第 ${at} 行 不存在的类名 ${c}（页面私有类请换前缀，如 page-）`);
      else if (FROZEN.has(c)) warns.push(`第 ${at} 行 ${c} 是预览定格类，真实页面交互态由 CSS 处理`);
    }
  }
  if (!/tokens\.css/.test(src)) errors.push("没有引入 tokens/tokens.css");
  if (!src.includes(CSS)) errors.push(`没有引入 components/${CSS}`);
  if (!new RegExp(`class="[^"]*(?<![\\w-])${ROOT}(?![\\w-])`).test(src)) warns.push(`根元素没有 ${ROOT} 类`);
  // Pixso 关联：组件根元素（带组件归属类）必须原样保留 data-ds-component 和 data-pixso-*
  for (const [id, mp] of Object.entries(DATA.mappings)) {
    const tags = [...body.matchAll(/<[a-zA-Z][^>]*>/g)].map((m) => m[0]);
    const has = (t, c) => { const m = /\sclass="([^"]*)"/.exec(t); return !!c && !!m && m[1].split(/\s+/).includes(c); };
    const roots = tags.filter((t) => has(t, mp.rootClass));
    // identity class: every element carrying it is this component (unless it is another component's root)
    const idLost = tags.filter((t) => has(t, mp.identityClass) && !/\sdata-ds-component="/.test(t)).length;
    if (idLost) errors.push(`页面有 ${idLost} 处带 ${mp.identityClass} 的元素（即 ${mp.name}）没有 Pixso 关联属性：从 components/${mp.folder}/README.md 复制根元素属性（data-ds-component 和 data-pixso-*）加上`);
    for (const t of tags.filter((t) => t.includes(`data-ds-component="${id}"`)))
      if (!t.includes(`data-pixso-node-id="${mp.nodeId}"`) || !t.includes(`data-pixso-file-key="${mp.fileKey}"`))
        errors.push(`${mp.name} 的 Pixso 关联属性被改动了：从 components/${mp.folder}/README.md 重新复制片段根元素的属性`);
    const lost = roots.filter((t) => !t.includes(`data-ds-component="${id}"`)).length;
    if (lost) errors.push(`页面有 ${lost} 处 ${mp.name}（根类 ${mp.rootClass}）丢了 Pixso 关联：从 components/${mp.folder}/README.md 或 snippets.html 复制完整片段，不要自己重写外层`);
  }
  const uniq = (a) => [...new Set(a)];
  console.log(`\n${file}\n  错误 ${uniq(errors).length} 个，提醒 ${uniq(warns).length} 个`);
  for (const e of uniq(errors).slice(0, 40)) console.log("  ✗ " + e);
  for (const w of uniq(warns).slice(0, 20)) console.log("  ! " + w);
  if (errors.length) failed++;
}
process.exit(failed ? 1 : 0);
