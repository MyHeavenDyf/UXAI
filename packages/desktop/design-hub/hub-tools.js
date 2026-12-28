
function adaptive(x, read) {
  const has = name => x.files.some(f => f.name === name);
  if (!has("index.html") || !has("page.css")) return;
  const html = read("index.html").toString();
  const width = html.match(/<div class="inline-block m-\[24px\]">\s*<div class="w-\[(\d+)px\]/)?.[1];
  const link = '<link rel="stylesheet" href="page.css">';
  if (!width || !html.includes(link)) return;
  const css = read("page.css").toString().replace(/<\/style/gi, "<\\/style");
  return Buffer.from(html.replace(link, () => `<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${css}
body>div:first-child{display:block!important;margin:0 auto!important;width:${width}px}
#hub-fit{position:fixed;bottom:12px;right:12px;border:1px solid #9996;border-radius:8px;background:#fff;color:#171717;padding:7px 12px;font:13px system-ui;cursor:pointer;z-index:2147483647}
@media print{#hub-fit{display:none}}
</style>`).replace("</body>", `<button id="hub-fit" type="button">原尺寸</button>
<script>
(()=>{
const page=document.body.firstElementChild, toggle=document.getElementById("hub-fit");
let fit=true;
function resize(){
page.style.zoom=fit?Math.min(1,document.documentElement.clientWidth/${width}):1;
toggle.textContent=fit?"原尺寸":"适应宽度";
}
toggle.onclick=()=>{fit=!fit;resize()};
new ResizeObserver(resize).observe(document.documentElement);
resize();
})();
</script></body>`));
}

function feedback(d, input, admin) {
  const list = d.feedback ??= [];
  if (!input || typeof input !== "object") return 400;
  if (input.id) {
    if (!admin) return 403;
    const row = list.find(x => x.id === input.id);
    if (!row) return 404;
    if (row.updated !== input.updated) return 409;
    if (!["待处理","处理中","已解决"].includes(input.status) ||
        typeof input.note !== "string" || input.note.length > 400) return 400;
    Object.assign(row,{status:input.status,note:input.note.trim(),updated:Date.now()});
  } else {
    if (typeof input.text !== "string" || !input.text.trim() || input.text.length > 600) return 400;
    if (list.length >= 300) return 429;
    list.unshift({id:require("crypto").randomUUID(),text:input.text.trim(),status:"待处理",note:"",updated:Date.now()});
  }
  return 200;
}
module.exports = {adaptive,feedback};
