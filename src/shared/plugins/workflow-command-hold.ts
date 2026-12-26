/** As long as a chat release may take to load; the message then goes out as ordinary text. */
export const WORKFLOW_COMMAND_HOLD_MS = 5_000

/** Keeps back a `/` message sent before its chat can tell whether it starts a workflow. `onHeld`
 *  gets the message kept back, then null once it is let go. */
export function createWorkflowCommandHold<Args extends unknown[], Result>(
  onHeld?: (args: Args | null) => void
) {
  type Send = (...args: Args) => Result | Promise<Result>
  let sends: { known: Send; late: Send } | null = null
  let settle: ((end: 'known' | 'late' | 'dropped') => void) | null = null
  const ended = (args: Args): Promise<'known' | 'late' | 'dropped'> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => settle?.('late'), WORKFLOW_COMMAND_HOLD_MS)
      settle = (end) => {
        clearTimeout(timer)
        settle = null
        onHeld?.(null)
        resolve(end)
      }
      onHeld?.(args)
    })
  return {
    /** The chat's send as it now is, and the one a message takes after the bound; null while the
     *  chat has no composer. */
    track: (known: Send | null, late: Send | null = known): void => {
      sends = known && late && { known, late }
    },
    /** Sends once released or after the bound. False, with nothing sent, for a message dropped back
     *  to its draft or a chat that already holds one. */
    hold: async (...args: Args): Promise<Result | false> => {
      const end = settle === null ? await ended(args) : 'dropped'
      return end === 'dropped' || sends === null ? false : sends[end](...args)
    },
    /** Lets the held message go, or with false leaves it to its draft. */
    release: (open: boolean): void => settle?.(open ? 'known' : 'dropped')
  }
}
