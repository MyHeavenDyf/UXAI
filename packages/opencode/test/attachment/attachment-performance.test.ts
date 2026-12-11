import { expect, test } from "bun:test"
import { Effect } from "effect"
import os from "node:os"
import path from "node:path"
import { readdir, stat } from "node:fs/promises"
import { createHash } from "node:crypto"
import { tmpdir } from "../fixture/fixture"
import { WithInstance } from "../../src/project/with-instance"
import { Session } from "../../src/session/session"
import { MessageID, PartID } from "../../src/session/schema"
import { Database } from "../../src/storage/db"
import { MessageTable, PartTable } from "../../src/session/session.sql"
import { MessageV2 } from "../../src/session/message-v2"
import { createAttachmentStore } from "../../src/attachment/attachment-store"

const percentile = (values: number[], fraction: number) =>
  values.toSorted((a, b) => a - b)[Math.ceil(values.length * fraction) - 1]!
const distribution = (values: number[]) => ({
  samples: values.length,
  p50_ms: percentile(values, 0.5),
  p95_ms: percentile(values, 0.95),
})

test("100MB streaming reads verify content with bounded blocks and record RSS", async () => {
  await using tmp = await tmpdir()
  const store = createAttachmentStore({ root: tmp.path })
  const asset = await store.put(Buffer.alloc(100 * 1024 * 1024, 23))
  Bun.gc(true)
  const baseline = process.memoryUsage().rss
  let peak = baseline
  const started = performance.now()
  const content = await store.openRead(asset.id)
  const verifiedAt = performance.now()
  const reader = content.stream().getReader()
  const hash = createHash("sha256")
  let length = 0
  let maxBlock = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    length += chunk.value.length
    maxBlock = Math.max(maxBlock, chunk.value.length)
    hash.update(chunk.value)
    peak = Math.max(peak, process.memoryUsage().rss)
  }
  expect(length).toBe(100 * 1024 * 1024)
  expect(hash.digest("hex")).toBe(asset.sha256)
  expect(maxBlock).toBeLessThanOrEqual(64 * 1024)
  console.log(
    "ATTACHMENT_STREAM_BENCHMARK",
    JSON.stringify({
      bytes: length,
      verification_ms: verifiedAt - started,
      full_read_ms: performance.now() - started,
      max_block_bytes: maxBlock,
      baseline_rss_bytes: baseline,
      sampled_peak_rss_bytes: peak,
      sampled_rss_growth_bytes: peak - baseline,
      max_rss_runtime_raw: process.resourceUsage().maxRSS,
      platform: process.platform,
      arch: process.arch,
      bun: Bun.version,
    }),
  )
}, 60_000)

test("100/800/3000 message pagination records repeated local read latency and response sizes", async () => {
  await using tmp = await tmpdir({ git: true })
  const report: object[] = []
  await WithInstance.provide({
    directory: tmp.path,
    fn: () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          for (const count of [100, 800, 3000]) {
            const session = yield* sessions.create({})
            const ids = Array.from({ length: count }, () => MessageID.ascending())
            Database.transaction((db) =>
              ids.forEach((id, index) => {
                db.insert(MessageTable)
                  .values({
                    id,
                    session_id: session.id,
                    time_created: index + 1,
                    time_updated: index + 1,
                    data: {
                      role: "user",
                      agent: "test",
                      time: { created: index + 1 },
                      model: { modelID: "test", providerID: "test" },
                    } as typeof MessageTable.$inferInsert.data,
                  })
                  .run()
                db.insert(PartTable)
                  .values({
                    id: PartID.ascending(),
                    message_id: id,
                    session_id: session.id,
                    time_created: index + 1,
                    time_updated: index + 1,
                    data: { type: "text", text: `message ${index}` } as typeof PartTable.$inferInsert.data,
                  })
                  .run()
              }),
            )
            const samples = Array.from({ length: 25 }, () => {
              const start = performance.now()
              const page = MessageV2.page({ sessionID: session.id, limit: 50 })
              expect(page.items).toHaveLength(50)
              return performance.now() - start
            })
            const all: string[] = []
            let before: string | undefined
            do {
              const page = MessageV2.page({ sessionID: session.id, limit: before ? 150 : 50, before })
              all.unshift(...page.items.map((item) => item.info.id))
              before = page.cursor
            } while (before)
            expect(all).toEqual(ids)
            expect(percentile(samples, 0.95)).toBeLessThan(1000)
            report.push({
              messages: count,
              first_page: distribution(samples),
              first_page_bytes: Buffer.byteLength(
                JSON.stringify(MessageV2.page({ sessionID: session.id, limit: 50 }).items),
              ),
            })
            yield* sessions.remove(session.id)
          }
        }).pipe(Effect.provide(Session.defaultLayer)),
      ),
  })
  console.log(
    "ATTACHMENT_MESSAGE_BENCHMARK",
    JSON.stringify({
      platform: process.platform,
      arch: process.arch,
      bun: Bun.version,
      cpu: os.cpus()[0]?.model,
      rss_bytes: process.memoryUsage().rss,
      report,
    }),
  )
}, 60_000)

test("100MB content is verified, deduplicated and measured without extra active blobs", async () => {
  await using tmp = await tmpdir()
  const store = createAttachmentStore({ root: tmp.path })
  const bytes = Buffer.alloc(100 * 1024 * 1024, 17)
  const start = performance.now()
  const asset = await store.put(bytes)
  const initial = performance.now() - start
  const samples: number[] = []
  for (let attempt = 0; attempt < 3; attempt++) {
    const start = performance.now()
    expect((await store.put(bytes)).id).toBe(asset.id)
    samples.push(performance.now() - start)
  }
  expect((await store.read(asset.id)).equals(bytes)).toBe(true)
  const filename = await store.locate(asset.storage_key)
  expect(await readdir(path.dirname(filename))).toHaveLength(1)
  expect((await stat(filename)).size).toBe(bytes.length)
  console.log(
    "ATTACHMENT_BLOB_BENCHMARK",
    JSON.stringify({
      bytes: bytes.length,
      initial_write_ms: initial,
      duplicate: distribution(samples),
      active_blob_count: 1,
      rss_bytes: process.memoryUsage().rss,
      max_rss_runtime_raw: process.resourceUsage().maxRSS,
    }),
  )
}, 60_000)

test("100 large PNG uploads in concurrent batches retain a single verified blob", async () => {
  await using tmp = await tmpdir()
  const image = new Uint8Array(
    await Bun.file(path.resolve(import.meta.dirname, "../tool/fixtures/large-image.png")).arrayBuffer(),
  )
  const samples: number[] = []
  const ids = new Set<string>()
  const store = createAttachmentStore({ root: tmp.path })
  for (let batch = 0; batch < 10; batch++) {
    await Promise.all(
      Array.from({ length: 10 }, async () => {
        const start = performance.now()
        ids.add((await createAttachmentStore({ root: tmp.path }).put(image)).id)
        samples.push(performance.now() - start)
      }),
    )
  }
  expect(ids.size).toBe(1)
  const id = [...ids][0]!
  expect((await store.read(id)).equals(Buffer.from(image))).toBe(true)
  const filename = await store.locate(`blobs/${id.slice(4, 6)}/${id.slice(4)}`)
  expect(await readdir(path.dirname(filename))).toHaveLength(1)
  expect(await readdir(path.join(tmp.path, "temp"))).toHaveLength(0)
  console.log(
    "ATTACHMENT_IMAGE_BENCHMARK",
    JSON.stringify({
      uploads: 100,
      concurrency: 10,
      image_bytes: image.length,
      duplicate_extra_blobs: 0,
      latency: distribution(samples),
      active_disk_bytes: (await stat(filename)).size,
    }),
  )
}, 60_000)
