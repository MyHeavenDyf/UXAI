let boardWriteDepth = 0

/**
 * Allow the board adapter to update the product overlay. Direct product writes
 * to a board-backed plan are rejected so the DSH task board stays the single
 * writer for step status.
 */
export function withBoardWrite<T>(run: () => T): T {
  boardWriteDepth += 1
  try {
    return run()
  } finally {
    boardWriteDepth -= 1
  }
}

export function isBoardWriteActive() {
  return boardWriteDepth > 0
}
