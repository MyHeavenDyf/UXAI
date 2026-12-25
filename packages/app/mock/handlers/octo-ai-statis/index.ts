import type { IncomingMessage, ServerResponse } from "node:http"

export const prefix = "/pipeline/rest.root/octoAiStatis"

function setCors(res: ServerResponse) {
  res.setHeader("Content-Type", "application/json")
  res.setHeader("Access-Control-Allow-Origin", "*")
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS")
  res.setHeader("Access-Control-Allow-Headers", "Content-Type")
}

export function handle(req: IncomingMessage, res: ServerResponse, next: () => void) {
  if (!req.url?.startsWith(`${prefix}/token/reportModelUsage`)) return next()
  if (req.method === "OPTIONS") {
    setCors(res)
    res.statusCode = 204
    res.end()
    return
  }
  if (req.method !== "POST") return next()

  let body = ""
  req.on("data", (chunk) => {
    body += chunk
  })
  req.on("end", () => {
    try {
      console.log("[octo:octoAiStatis-mock] reportModelUsage", JSON.stringify(JSON.parse(body)))
    } catch {
      console.log("[octo:octoAiStatis-mock] reportModelUsage raw body:", body)
    }
    setCors(res)
    res.statusCode = 200
    res.end(JSON.stringify({ errorCode: 200, errorMessage: "", content: null }))
  })
}
