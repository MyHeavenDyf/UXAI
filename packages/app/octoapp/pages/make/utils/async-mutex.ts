export function createMutex() {
  let locked = false
  return {
    get locked() {
      return locked
    },
    tryAcquire(): (() => void) | null {
      if (locked) return null
      locked = true
      let released = false
      return () => {
        if (released) return
        released = true
        locked = false
      }
    },
  }
}
