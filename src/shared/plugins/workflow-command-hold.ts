/** As long as a chat release may take to load; the message then goes out as ordinary text. */
export const WORKFLOW_COMMAND_HOLD_MS = 5_000

/** Keeps back a `/` message sent before its chat knows which workflows the host offers. */
export function createWorkflowCommandHold<Args extends unknown[], Result>() {
  type Send = (...args: Args) => Result | Promise<Result>
  let send: Send | null = null
  let settle: ((open: boolean) => void) | null = null
  const opened = (): Promise<boolean> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => settle?.(true), WORKFLOW_COMMAND_HOLD_MS)
      settle = (open) => {
        clearTimeout(timer)
        settle = null
        resolve(open)
      }
    })
  return {
    /** The chat's send as it now is; null while the chat has no composer. */
    track: (next: Send | null): void => {
      send = next
    },
    /** Sends once released or after the bound. False, with nothing sent, for a chat that closed or
     *  one that already holds a message. */
    hold: async (...args: Args): Promise<Result | false> =>
      settle === null && (await opened()) && send !== null ? send(...args) : false,
    /** Lets the held message go, or with false leaves it to its draft. */
    release: (open: boolean): void => settle?.(open)
  }
}
