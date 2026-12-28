import { boardCardSize } from "./studio-board-state"

export function boardResultsLayout(
  media: { generationID: string; width?: number; height?: number }[],
  available?: number,
  gap = 8,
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
  const rows: { start: number; sizes: { width: number; height: number }[] }[] = []
  function row(start: number, end: number, target: number, fill: boolean) {
    const ratios = sizes.slice(start, end).map((item) => item.width / item.height)
    const height = Math.max(
      1,
      Math.min(
        fill ? 240 : target,
        (width - gap * (ratios.length - 1)) / ratios.reduce((sum, ratio) => sum + ratio, 0),
      ),
    )
    rows.push({ start, sizes: ratios.map((ratio) => ({ width: ratio * height, height })) })
  }
  for (let start = 0; start < count; start += 2) {
    row(
      start,
      Math.min(start + 2, count),
      Math.min(...sizes.slice(start, Math.min(start + 2, count)).map((item) => item.height)),
      false,
    )
  }
  if (single) row(count, media.length, sizes[count].height, false)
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
      row(start, Math.min(start + columns, media.length), rows[0].sizes[0].height, false)
    }
  }
  if (!single && !uniform) {
    let start = count
    let ratios = 0
    for (let index = count; index < sizes.length; index++) {
      ratios += sizes[index].width / sizes[index].height
      if (ratios * 200 + gap * (index - start) < width && index < sizes.length - 1) continue
      row(start, index + 1, 200, index < sizes.length - 1 || ratios * 200 + gap * (index - start) >= width)
      start = index + 1
      ratios = 0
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
  return { count, width: desired + 32, rows, previewHeight }
}
