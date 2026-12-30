import { expect, test } from "bun:test"
import { mkdir, readdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { deliverRuntimeInsightCards } from "@/schedule/insight-delivery"
import { tmpdir } from "../fixture/fixture"

test("projects a DSH write card into the session's outputs delivery copy", async () => {
  await using tmp = await tmpdir()
  const source = path.join(tmp.path, "report.md")
  await writeFile(source, "# report\n")
  const messages = [
    {
      info: { id: "msg_assistant", role: "assistant" },
      parts: [
        {
          id: "prt_tool",
          type: "tool",
          tool: "write",
          state: {
            status: "completed",
            input: { filePath: source, content: "# report\n" },
            metadata: { path: source },
          },
        },
      ],
    },
  ]
  const session = { id: "ses_runtime_delivery", directory: tmp.path }
  await Effect.runPromise(
    deliverRuntimeInsightCards(session as never, messages as never, new Map<string, string>()),
  )

  const outputs = path.join(tmp.path, ".octo", session.id, "outputs")
  expect(await readdir(outputs)).toContain("report.md")
})

test("copies the report bundle when the DSH card points at another directory", async () => {
  await using tmp = await tmpdir()
  const sourceDir = path.join(tmp.path, "elsewhere")
  await mkdir(sourceDir)
  const source = path.join(sourceDir, "report.html")
  await writeFile(source, "<html><body>report</body></html>")
  const session = { id: "ses_runtime_bundle", directory: tmp.path }
  await Effect.runPromise(
    deliverRuntimeInsightCards(
      session as never,
      [
        {
          info: { id: "msg_assistant", role: "assistant" },
          parts: [
            {
              id: "prt_tool",
              type: "tool",
              tool: "write",
              state: {
                status: "completed",
                input: { filePath: source, content: "<html></html>" },
                metadata: { filepath: source },
              },
            },
          ],
        },
      ] as never,
      new Map<string, string>(),
    ),
  )

  const outputs = path.join(tmp.path, ".octo", session.id, "outputs")
  expect((await readdir(outputs)).length).toBeGreaterThan(0)
})
