#!/usr/bin/env node
// GTS 原型自检：node scripts/check.mjs <页面.html> [更多页面…]
// 错误（必须修）：写死颜色、引用不存在的 Token、使用不存在的 gts- 类名、没有引入 tokens.css / gts.css
// 提醒（建议修）：页面里出现定格展示类、写死字体、写死字号
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tokensCss = readFileSync(join(root, "tokens/tokens.css"), "utf8");
const gtsCss = readFileSync(join(root, "components/gts.css"), "utf8");
const tokens = new Set([...tokensCss.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]));
const classes = new Set([...gtsCss.matchAll(/\.(gts-[\w-]+)/g)].map((m) => m[1]));
const FROZEN = new Set(["gts-hover", "gts-hov", "gts-focus", "gts-active"]);
const COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch)\s*\(/g;
const NAMED = /(?:^|[\s:;,(])(red|blue|green|black|white|gray|grey|orange|yellow|purple|pink)(?=[\s;,)!]|$)/gi;

let failed = 0;
for (const file of process.argv.slice(2)) {
  const src = readFileSync(file, "utf8");
  const errors = [], warns = [];
  const lineOf = (i) => src.slice(0, i).split("\n").length;
  // 页面自己的 CSS：<style> 内容（排除内联进来的 tokens/gts 样式）与 style="" 属性
  const cssChunks = [];
  for (const m of src.matchAll(/<style([^>]*)>([\s\S]*?)<\/style>/g)) {
    if (/data-gts-(tokens|components)/.test(m[1])) continue;
    cssChunks.push({ text: m[2], at: m.index });
  }
  for (const m of src.matchAll(/\sstyle="([^"]*)"/g)) cssChunks.push({ text: m[1], at: m.index });
  const localVars = new Set();
  for (const c of cssChunks) for (const m of c.text.matchAll(/--([\w-]+)\s*:/g)) localVars.add(m[1]);
  for (const c of cssChunks) {
    const noComments = c.text.replace(/\/\*[\s\S]*?\*\//g, "");
    const noVars = noComments.replace(/--[\w-]+\s*:[^;]*;?/g, "");
    for (const m of noVars.matchAll(COLOR)) errors.push(`第 ${lineOf(c.at)} 行 写死颜色 ${m[0]}…，改用颜色 Token`);
    for (const m of noVars.matchAll(NAMED)) errors.push(`第 ${lineOf(c.at)} 行 写死颜色 ${m[1]}，改用颜色 Token`);
    for (const m of noComments.matchAll(/var\(--([\w-]+)/g))
      if (!tokens.has(m[1]) && !localVars.has(m[1])) errors.push(`第 ${lineOf(c.at)} 行 不存在的 Token --${m[1]}`);
    if (/font-family\s*:(?![^;]*var\()/.test(noComments)) warns.push(`第 ${lineOf(c.at)} 行 写死字体，改用 font-family Token`);
    for (const m of noComments.matchAll(/font-size\s*:\s*(\d+)px/g)) warns.push(`第 ${lineOf(c.at)} 行 写死字号 ${m[1]}px，改用 font-size Token`);
  }
  // SVG 的 fill/stroke 属性也算颜色
  for (const m of src.matchAll(/\s(?:fill|stroke|color|bgcolor)="(#[0-9a-fA-F]{3,8}|rgba?\([^"]*\))"/g))
    errors.push(`第 ${lineOf(m.index)} 行 属性里写死颜色 ${m[1]}`);
  for (const m of src.matchAll(/class="([^"]*)"/g)) {
    for (const c of m[1].split(/\s+/)) {
      if (!c.startsWith("gts-")) continue;
      if (!classes.has(c)) errors.push(`第 ${lineOf(m.index)} 行 不存在的类名 ${c}（页面私有类请换前缀）`);
      else if (FROZEN.has(c)) warns.push(`第 ${lineOf(m.index)} 行 ${c} 是预览定格类，真实页面交互态由 CSS 处理`);
    }
  }
  const hasTokens = /tokens\.css|data-gts-tokens/.test(src), hasComp = /gts\.css|data-gts-components/.test(src);
  if (!hasTokens) errors.push("没有引入 tokens/tokens.css");
  if (!hasComp) errors.push("没有引入 components/gts.css");
  if (!/class="[^"]*gts-root/.test(src)) warns.push("根元素没有 gts-root 类");
  const uniq = (a) => [...new Set(a)];
  console.log(`\n${file}\n  错误 ${uniq(errors).length} 个，提醒 ${uniq(warns).length} 个`);
  for (const e of uniq(errors)) console.log("  ✗ " + e);
  for (const w of uniq(warns)) console.log("  ! " + w);
  if (errors.length) failed++;
}
process.exit(failed ? 1 : 0);
