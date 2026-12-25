import type { Invocation } from '@quirky/plugin-sdk'

const keyOf = ({ kind, subject, projectKeys }: Invocation, requestId: string) =>
  JSON.stringify([kind, subject, projectKeys, requestId])

/** Questions that are being answered, so that whoever asked one can stop it. */
class RunningRequests {
  private readonly running = new Map<string, AbortController>()

  begin(caller: Invocation, requestId: string | undefined) {
    const controller = new AbortController()
    const key = requestId === undefined ? null : keyOf(caller, requestId)
    if (key !== null) {
      this.running.set(key, controller)
    }
    return {
      signal: controller.signal,
      end: () => {
        if (key !== null && this.running.get(key) === controller) {
          this.running.delete(key)
        }
      }
    }
  }

  cancel(caller: Invocation, requestId: string): boolean {
    const controller = this.running.get(keyOf(caller, requestId))
    controller?.abort()
    return controller !== undefined
  }
}

export const runningRequests = new RunningRequests()
