import { boardCardSize } from "./studio-board-state"

export function boardResultsLayout(
  media: { generationID: string; width?: number; height?: number }[],
  available?: number,
  gap = 8,
  video = false,
) {
  const latestCount = media.findIndex((item) => item.generationID !== media[0]?.generationID)
  const count = latestCount < 0 ? media.length : latestCount
  const sizes = media.map((item) => boardCardSize(item.width, item.height))
  const single = count === 1 && media.length === 2
  const height = Math.min(...sizes.slice(0, Math.min(count, 2)).map((item) => item.height))
  const desired = media.length
    ? Math.max(
        single || media.length === 1 ? 300 : 608,
        sizes.slice(0, Math.min(count, 2)).reduce((sum, item) => sum + (item.width / item.height) * height, 0) +
          (count > 1 ? 8 : 0),
      )
    : 608
  const width = Math.max(1, available ?? desired + (count > 1 ? gap - 8 : 0))
  const recentWidth = gap === 8 ? Math.min(width, desired) : width
  const ratios = sizes.map((size) => size.width / size.height)
  const rows: { start: number; sizes: { width: number; height: number }[] }[] = []
  function row(start: number, end: number, target: number) {
    const items = ratios.slice(start, end)
    const height = Math.max(
      1,
      Math.min(target, ((start < count ? recentWidth : width) - gap * (items.length - 1)) / items.reduce((sum, ratio) => sum + ratio, 0)),
    )
    rows.push({ start, sizes: items.map((ratio) => ({ width: ratio * height, height })) })
  }
  for (let start = 0; start < count; start += 2) {
    row(
      start,
      Math.min(start + 2, count),
      Math.min(...sizes.slice(start, Math.min(start + 2, count)).map((item) => item.height)),
    )
  }
  if (single) row(count, media.length, sizes[count].height)
  const uniform =
    media.length > count &&
    media.every(
      (item, index) =>
        Number.isFinite(item.width) &&
        Number.isFinite(item.height) &&
        item.width! > 0 &&
        item.height! > 0 &&
        Math.abs(sizes[index].width / sizes[index].height / (sizes[0].width / sizes[0].height) - 1) < 0.001,
    )
  if (!single && uniform) {
    const columns = Math.max(1, Math.floor((width + gap) / (rows[0].sizes[0].width + gap) + 0.000001))
    for (let start = count; start < media.length; start += columns) {
      row(start, Math.min(start + columns, media.length), rows[0].sizes[0].height)
    }
  }
  let panelWidth = desired + 32
  if (!single && !uniform && count < media.length) {
    // Choose the panel width independently of ResizeObserver measurements.
    const limit = desired + Math.min(180, panelWidth / 4)
    const initial = packHistory(ratios, count, desired, 8, video)
    // Keep an already compact panel (roughly 5% RMS height variation).
    let best = initial.score - 0.05 ** 2 * initial.rows.length
    for (let candidate = Math.ceil(desired + 8); best > 0 && candidate <= limit; candidate += 8) {
      const plan = packHistory(ratios, count, candidate, 8, video)
      const score = plan.score + 0.1 * ((candidate - desired) / desired) ** 2 * initial.rows.length
      if (score >= best) continue
      best = score
      panelWidth = candidate + 32
    }
    const content = available === undefined ? panelWidth - 32 : width
    const plan = packHistory(ratios, count, content, gap, video)
    for (const line of plan.rows) {
      rows.push({
        start: line.start,
        sizes: ratios.slice(line.start, line.end).map((ratio) => ({
          width: Math.min(content, ratio * line.height),
          height: line.height,
        })),
      })
    }
  }
  const visible = rows.slice(0, 3)
  const previewHeight = visible.length
    ? visible.reduce(
        (sum, row, index) => sum + (index < 2 ? row.sizes[0].height : Math.min(64, row.sizes[0].height * 0.2)),
        0,
      ) +
      gap * (visible.length - 1) +
      (visible.some((row) => row.start === count) ? 28 + gap : 0)
    : undefined
  return { count, width: panelWidth, rows, previewHeight }
}

// Work backwards so each break accounts for the space left on subsequent lines.
function packHistory(ratios: number[], first: number, width: number, gap: number, video: boolean) {
  const lines: { start: number; end: number; height: number; score: number }[] = []
  for (let start = ratios.length - 1; start >= first; start--) {
    let sum = 0
    let minimum = 0
    for (let end = start + 1; end <= ratios.length; end++) {
      const ratio = ratios[end - 1]
      sum += ratio
      if (video) minimum = Math.max(minimum, 92 / ratio)
      const space = width - gap * (end - start - 1)
      const fit = space / sum
      if (end > start + 1 && fit < Math.max(120, minimum)) break
      const last = end === ratios.length
      const height = Math.min(fit, Math.max(minimum, last ? 200 : 240))
      const blank = last ? 0 : (space - height * sum) / width
      const deviation = last && height >= 180 && height <= 200 ? 0 : (height - 180) / 180
      const score = 4 * blank ** 2 + deviation ** 2 + (lines[end]?.score ?? 0)
      if (!lines[start] || score < lines[start].score) lines[start] = { start, end, height, score }
    }
  }
  const rows = []
  for (let index = first; index < ratios.length; index = lines[index].end) rows.push(lines[index])
  return { rows, score: lines[first].score }
}
