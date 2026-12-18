/**
 * Windowing for the plan card's step list (M10-D-9).
 *
 * The card keeps every step in one bounded scroll area, so a plan with a few
 * hundred steps used to mount a few hundred rows — each with its own status
 * chip, error line and, for the gated ones, a whole disposition form — just to
 * show the first dozen. Only the rows inside the viewport (plus an overscan)
 * are rendered; the rest is replaced by two spacers of the same total height.
 */

/** Estimated height of one step row, used until the row has been measured. */
export const STEP_ROW_ESTIMATE = 44

/** Rows kept above and below the viewport so scrolling never shows a gap. */
export const STEP_OVERSCAN = 6

/** Below this many steps every row is rendered: windowing only pays off above it. */
export const VIRTUAL_STEP_THRESHOLD = 60

export type StepRange = { start: number; end: number; padTop: number; padBottom: number }

/**
 * The rows to render for a scroll position. `heights` are the row heights in
 * plan order (measured, or the estimate for a row that was never on screen).
 * `end` is exclusive; the spacers carry the height of everything outside.
 */
export function virtualStepRange(input: {
  heights: readonly number[]
  scrollTop: number
  viewport: number
  overscan?: number
}): StepRange {
  const { heights, scrollTop, viewport } = input
  const overscan = input.overscan ?? STEP_OVERSCAN
  const total = heights.length

  let offset = 0
  let first = 0
  while (first < total && offset + heights[first]! <= scrollTop) {
    offset += heights[first]!
    first++
  }
  let last = first
  let bottom = offset
  while (last < total && bottom < scrollTop + viewport) {
    bottom += heights[last]!
    last++
  }

  const start = Math.max(0, first - overscan)
  const end = Math.min(total, last + overscan)
  let padTop = 0
  for (let index = 0; index < start; index++) padTop += heights[index]!
  let padBottom = 0
  for (let index = end; index < total; index++) padBottom += heights[index]!
  return { start, end, padTop, padBottom }
}
