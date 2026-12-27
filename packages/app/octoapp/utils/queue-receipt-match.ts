import { inboxItemAttachments, inboxItemText, type RuntimeInboxMessage } from "./runtime-inbox"

export type QueueReceipt = {
  messageID: string
  messageId?: string
  text?: string
  hasAttachments?: boolean
}

const normalize = (text: string) => text.replace(/\s+/g, " ").trim()

const receiptTokens = (receipt: QueueReceipt) => {
  const tokens = new Set<string>()
  tokens.add(receipt.messageID)
  if (receipt.messageId !== undefined) tokens.add(receipt.messageId)
  return tokens
}

const hostTokens = (item: RuntimeInboxMessage) => {
  const tokens = new Set<string>()
  tokens.add(item.id)
  if (item.source?.rpcId !== undefined) tokens.add(item.source.rpcId)
  return tokens
}

const intersects = (a: Set<string>, b: Set<string>) => {
  for (const value of a) if (b.has(value)) return true
  return false
}

/**
 * M14 T5: decide which submit receipts are already represented by the host
 * inbox. Identity matching runs first and owns the result; text is a last
 * resort only for a receipt with no reconciled message id, and only when the
 * text selects exactly one unmatched host item and one unmatched receipt.
 */
export function pendingQueueReceipts(
  items: readonly RuntimeInboxMessage[],
  receipts: readonly QueueReceipt[],
): QueueReceipt[] {
  const claims = new Map<number, number[]>()
  const idMatches = receipts.map((receipt, receiptIndex) => {
    const tokens = receiptTokens(receipt)
    const matches = items.flatMap((item, hostIndex) => (intersects(tokens, hostTokens(item)) ? [hostIndex] : []))
    for (const hostIndex of matches) {
      const list = claims.get(hostIndex) ?? []
      list.push(receiptIndex)
      claims.set(hostIndex, list)
    }
    return matches
  })

  const matchedReceipts = new Set<number>()
  const matchedHosts = new Set<number>()
  const blockedReceipts = new Set<number>()
  for (const [receiptIndex, matches] of idMatches.entries()) {
    if (matches.length === 0) continue
    if (matches.length > 1) {
      blockedReceipts.add(receiptIndex)
      continue
    }
    const hostIndex = matches[0]!
    if ((claims.get(hostIndex) ?? []).length > 1) {
      blockedReceipts.add(receiptIndex)
      continue
    }
    matchedReceipts.add(receiptIndex)
    matchedHosts.add(hostIndex)
  }

  // A receipt with a reconciled DSH message id but no matching host item is an
  // explicit identity mismatch; never pair it by text. Only a receipt that has
  // not been reconciled (no messageId) can use the compatibility path.
  const textReceiptCounts = new Map<string, number>()
  const textHostCounts = new Map<string, number>()
  for (const [receiptIndex, receipt] of receipts.entries()) {
    if (matchedReceipts.has(receiptIndex)) continue
    if (receipt.hasAttachments !== false) continue
    const text = normalize(receipt.text ?? "")
    if (text.length > 0) textReceiptCounts.set(text, (textReceiptCounts.get(text) ?? 0) + 1)
  }
  for (const [hostIndex, item] of items.entries()) {
    if (matchedHosts.has(hostIndex)) continue
    if (inboxItemAttachments(item.content).length > 0) continue
    const text = normalize(inboxItemText(item.content))
    if (text.length > 0) textHostCounts.set(text, (textHostCounts.get(text) ?? 0) + 1)
  }

  for (const [receiptIndex, receipt] of receipts.entries()) {
    if (matchedReceipts.has(receiptIndex) || blockedReceipts.has(receiptIndex)) continue
    if (receipt.messageId !== undefined) continue
    if (receipt.hasAttachments !== false) continue
    const text = normalize(receipt.text ?? "")
    if (text.length === 0) continue
    if (textReceiptCounts.get(text) !== 1 || textHostCounts.get(text) !== 1) continue
    const hostIndex = items.findIndex(
      (item, index) => !matchedHosts.has(index) && normalize(inboxItemText(item.content)) === text,
    )
    if (hostIndex < 0) continue
    const item = items[hostIndex]!
    if (inboxItemAttachments(item.content).length > 0) continue
    // No comparable host identifier means the text is the only link. If the
    // host carries an RPC id, it must be this receipt's client id; otherwise
    // this is an explicit identity conflict.
    if (item.source?.rpcId !== undefined && item.source.rpcId !== receipt.messageID) continue
    matchedReceipts.add(receiptIndex)
    matchedHosts.add(hostIndex)
  }

  return receipts.filter((_, index) => !matchedReceipts.has(index))
}
