const ATTACHMENT_LINE = /^@("(?:[^"\\]|\\["\\bfnrt/]|\\u[\da-fA-F]{4})*")$/

export function splitTrailingFileAttachments(prompt: string) {
  const lines = prompt.split("\n")
  const start = lines.findLastIndex((line) => !ATTACHMENT_LINE.test(line)) + 1
  return {
    text: lines.slice(0, start).join("\n").trimEnd(),
    paths: lines.slice(start).map((line) => JSON.parse(line.slice(1)) as string),
  }
}

export function formatUploadsForPrompt(files: ReadonlyArray<{ filename: string; path: string }>): string {
  if (files.length === 0) return ""
  return ["[附件]", ...files.map((file) => `- ${file.filename}: ${file.path}`)].join("\n")
}
