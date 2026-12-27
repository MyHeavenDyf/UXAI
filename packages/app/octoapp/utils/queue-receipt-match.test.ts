import { describe, expect, test } from "bun:test"
import { pendingQueueReceipts } from "./queue-receipt-match"
import type { RuntimeInboxMessage } from "./runtime-inbox"

const host = (id: string, text: string, rpcId?: string): RuntimeInboxMessage => ({
  id,
  ...(rpcId === undefined ? {} : { source: { kind: "user", rpcId } }),
  content: [{ type: "text", text }],
})

const hostWithAttachment = (id: string, text: string): RuntimeInboxMessage => ({
  id,
  content: [
    { type: "text", text },
    { type: "file", attachment: { name: "notes.pdf" } },
  ],
})

const receipt = (messageID: string, text: string, messageId?: string, hasAttachments = false) => ({
  messageID,
  text,
  hasAttachments,
  ...(messageId === undefined ? {} : { messageId }),
})

describe("M14 queue receipt matching", () => {
  test("an exact id wins over an earlier host row with the same text", () => {
    const items = [host("host-1", "same text", "rpc-1"), host("host-2", "same text", "rpc-2")]
    expect(pendingQueueReceipts(items, [receipt("rpc-2", "same text", "host-2")])).toEqual([])
  })

  test("two same-text messages with ids match by id", () => {
    const items = [host("host-1", "same text", "rpc-1"), host("host-2", "same text", "rpc-2")]
    const pending = pendingQueueReceipts(items, [
      receipt("rpc-1", "same text", "host-1"),
      receipt("rpc-2", "same text", "host-2"),
    ])
    expect(pending).toEqual([])
  })

  test("a receipt without a reconciled id uses text only when it is unambiguous", () => {
    const items = [host("host-1", "only match")]
    expect(pendingQueueReceipts(items, [receipt("rpc-1", "only match")])).toEqual([])
    expect(
      pendingQueueReceipts(items, [receipt("rpc-1", "only match"), receipt("rpc-2", "only match")]),
    ).toHaveLength(2)
  })

  test("a conflicting id blocks text pairing", () => {
    const items = [host("host-1", "same text", "rpc-1")]
    const pending = pendingQueueReceipts(items, [receipt("rpc-other", "same text", "host-unknown")])
    expect(pending).toHaveLength(1)
  })

  test("both claimants of the same host stay pending", () => {
    const items = [host("host-1", "same text", "rpc-1")]
    const pending = pendingQueueReceipts(items, [
      receipt("rpc-1", "same text", "host-1"),
      receipt("rpc-1", "same text", "host-1"),
    ])
    expect(pending).toHaveLength(2)
  })

  test("out-of-order receipts still match by identity", () => {
    const items = [host("host-1", "same text", "rpc-1"), host("host-2", "same text", "rpc-2")]
    const pending = pendingQueueReceipts(items, [
      receipt("rpc-2", "same text", "host-2"),
      receipt("rpc-1", "same text", "host-1"),
    ])
    expect(pending).toEqual([])
  })

  test("same text with an attachment is never paired by text", () => {
    const items = [hostWithAttachment("host-1", "same text")]
    expect(pendingQueueReceipts(items, [receipt("rpc-1", "same text")])).toHaveLength(1)
  })

  test("an attached receipt is not paired with a text-only host row", () => {
    const items = [host("host-1", "same text")]
    expect(pendingQueueReceipts(items, [receipt("rpc-1", "same text", undefined, true)])).toHaveLength(1)
  })
})
