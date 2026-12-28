import { BoardDocument, newBoardCard, type BoardCard } from "./studio-board"

const editable = (card: BoardCard) => ({
  title: card.title,
  position: card.position,
  draft: card.draft,
  continuation: card.continuation,
  cover: card.cover,
  preview: card.preview,
})
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function boardEdit(before: BoardDocument, after: BoardDocument) {
  return {
    cards: [...new Set([...before.cards, ...after.cards].map((card) => card.id))].flatMap((id) => {
      const previous = before.cards.find((card) => card.id === id)
      const next = after.cards.find((card) => card.id === id)
      return equal(previous && editable(previous), next && editable(next))
        ? []
        : [{ id, before: previous, after: next }]
    }),
    edges: equal(before.draftEdges, after.draftEdges)
      ? undefined
      : { before: before.draftEdges, after: after.draftEdges },
    groups: equal(before.groups, after.groups) ? undefined : { before: before.groups, after: after.groups },
    cover: equal(before.canvasCover, after.canvasCover)
      ? undefined
      : { before: before.canvasCover, after: after.canvasCover },
  }
}
export type BoardEdit = ReturnType<typeof boardEdit>

export function undoBoardEdit(document: BoardDocument, edit: BoardEdit) {
  const restored = edit.cards.filter((change) => change.before && !document.cards.some((card) => card.id === change.id))
  const requests = restored.flatMap((change) => {
    if (!document.removedCardIDs.includes(change.id)) return []
    const archived = document.archivedCards.find((item) => item.card.id === change.id)
    if (!archived) throw new Error("删除记录已失效，请重新加载画布")
    return [{ cardID: change.id, token: archived.token }]
  })
  const edgeRequests = (edit.edges?.before ?? []).flatMap((edge) => {
    if (document.draftEdges.some((item) => JSON.stringify(item) === JSON.stringify(edge))) return []
    const archived = document.archivedEdges?.findLast((item) => JSON.stringify(item.edge) === JSON.stringify(edge))
    return archived ? [{ edgeID: edge.id, token: archived.token }] : []
  })
  return BoardDocument.parse({
    ...document,
    cards: document.cards
      .flatMap((card) => {
        const change = edit.cards.find((change) => change.id === card.id)
        if (!change) return [card]
        if (!change.before) return []
        const before = editable(change.before)
        const after = change.after && editable(change.after)
        const keys = Object.keys(before) as (keyof typeof before)[]
        return [
          {
            ...card,
            ...Object.fromEntries(
              keys.filter((key) => !after || !equal(before[key], after[key])).map((key) => [key, before[key]]),
            ),
          },
        ]
      })
      .concat(
        restored.map((change) => ({
          ...(document.archivedCards.find((item) => item.card.id === change.id)?.card ?? change.before!),
          ...editable(change.before!),
        })),
      ),
    draftEdges: edit.edges?.before ?? document.draftEdges,
    groups: edit.groups?.before ?? document.groups,
    canvasCover: edit.cover ? edit.cover.before : document.canvasCover,
    restoreRequests: [...document.restoreRequests, ...requests],
    ...(edgeRequests.length ? { restoreEdgeRequests: [...(document.restoreEdgeRequests ?? []), ...edgeRequests] } : {}),
  })
}

export function copyBoardCards(
  document: BoardDocument,
  ids: string[],
  point: { x: number; y: number },
  id = () => crypto.randomUUID() as string,
  groupIDs: string[] = [],
) {
  const members = new Set([...ids, ...document.groups.filter((group) => groupIDs.includes(group.id)).flatMap((group) => group.cardIDs)])
  const selected = document.cards.filter((card) => members.has(card.id))
  const groups = document.groups.filter((group) => groupIDs.includes(group.id) || (group.cardIDs.length > 0 && group.cardIDs.every((member) => members.has(member))))
  if (!selected.length && !groups.length) return { cards: [], edges: [], groups: [] }
  const left = Math.min(...selected.map((card) => card.position.x), ...groups.flatMap((group) => group.bounds ? [group.bounds.x] : group.cardIDs.length ? [] : [0]))
  const top = Math.min(...selected.map((card) => card.position.y), ...groups.flatMap((group) => group.bounds ? [group.bounds.y] : group.cardIDs.length ? [] : [0]))
  const mapped = new Map(selected.map((card) => [card.id, id()]))
  const cards = selected.map((source) => {
    const card = newBoardCard(mapped.get(source.id)!, source.kind, {
      x: source.position.x - left + point.x,
      y: source.position.y - top + point.y,
    })
    card.title = source.title
    card.uploadedImage = source.uploadedImage
    card.mediaSource = source.mediaSource
    card.initialMedia = source.initialMedia
    card.continuation = source.continuation && structuredClone(source.continuation)
    if (!card.uploadedImage && !card.mediaSource && !source.operation && !source.regeneration)
      card.draft = structuredClone(source.draft)
    if (card.draft.mentions)
      card.draft.mentions = card.draft.mentions.map((mention) => ({
        ...mention,
        sourceID: source.draft.references?.some((reference) =>
          reference.sourceID === mention.sourceID &&
          reference.generationID === mention.generationID &&
          reference.mediaID === mention.mediaID,
        )
          ? mention.sourceID
          : mapped.get(mention.sourceID) ?? mention.sourceID,
      }))
    if (card.draft.styleTemplate?.mentions)
      card.draft.styleTemplate.mentions = Object.fromEntries(
        Object.entries(card.draft.styleTemplate.mentions).map(([field, mentions]) => [field, mentions?.map((mention) => ({
          ...mention,
          sourceID: source.draft.references?.some((reference) => reference.sourceID === mention.sourceID && reference.generationID === mention.generationID && reference.mediaID === mention.mediaID)
            ? mention.sourceID : mapped.get(mention.sourceID) ?? mention.sourceID,
        }))]),
      )
    return card
  })
  return {
    cards,
    edges: document.draftEdges
      .filter(
        (edge) =>
          mapped.has(edge.sourceID) &&
          mapped.has(edge.targetID) &&
          !edge.purpose &&
          !cards.find((card) => card.id === mapped.get(edge.targetID))?.mediaSource &&
          !cards.find((card) => card.id === mapped.get(edge.targetID))?.uploadedImage,
      )
      .filter((edge, _index, edges) => {
        const preferred = edges.find((item) => item.sourceID === edge.sourceID && item.targetID === edge.targetID && item.role === "firstFrame") ??
          edges.find((item) => item.sourceID === edge.sourceID && item.targetID === edge.targetID)!
        return edge.id === preferred.id
      })
      .map((edge) => ({
        ...edge,
        id: id(),
        sourceID: mapped.get(edge.sourceID)!,
        targetID: mapped.get(edge.targetID)!,
        reference: edge.reference ? { ...edge.reference, sourceID: mapped.get(edge.sourceID)! } : undefined,
      })),
    groups: groups.map((group) => ({
      ...group,
      id: id(),
      bounds: group.bounds && { ...group.bounds, x: group.bounds.x - left + point.x, y: group.bounds.y - top + point.y },
      cardIDs: group.cardIDs.map((member) => mapped.get(member)!),
    })),
  }
}
