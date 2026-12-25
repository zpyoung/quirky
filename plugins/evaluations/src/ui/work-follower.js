const LOOK_AGAIN_MS = 2000

/**
 * The worker also goes on by itself. This only makes it start now, and shows how far it is. `look()`
 * returns what the page would show, `isWorking(data)` whether that can still change by itself, and
 * `seen(data)` the part whose change is worth redrawing the page.
 */
export function workFollower({ call, complain }) {
  /** @type {string | null} */
  let following = null
  return async (id, { command, input, look, isCurrent, isWorking, seen, redraw }) => {
    if (following === id) {
      return
    }
    following = id
    try {
      let before = ''
      while (isCurrent()) {
        const result = await call(command, input)
        if (!isCurrent()) {
          return
        }
        if (result.problem) {
          complain(result)
          return
        }
        const data = await look()
        if (!isCurrent()) {
          return
        }
        const now = JSON.stringify([data.problem, seen(data)])
        if (now !== before) {
          await redraw()
        }
        if (data.problem || !isWorking(data)) {
          return
        }
        before = now
        await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS))
      }
    } finally {
      if (following === id) {
        following = null
      }
    }
  }
}
