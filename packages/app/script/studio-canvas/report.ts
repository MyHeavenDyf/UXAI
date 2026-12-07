export function readJUnit(xml: string) {
  const decode = (value: string) => value.replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  return [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map((match) => ({
    name: decode(match[1].match(/\bname="([^"]*)"/)?.[1] ?? ""),
    status: /<(failure|error)\b/.test(match[2] ?? "") ? "fail" : /<skipped\b/.test(match[2] ?? "") ? "skip" : "pass",
  }))
}
