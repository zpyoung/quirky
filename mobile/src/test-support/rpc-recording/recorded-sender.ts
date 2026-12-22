import type { MountedOperation } from './recording-scenario'

type Send = (args: Record<string, unknown>, name: string) => Promise<unknown>

function senderMount(
  send: (args: Record<string, unknown>, name: string) => unknown,
  state: () => unknown
): MountedOperation {
  return { action: (name, args) => send(args, name), state, dispose: () => {} }
}

/** A sender that needs no React host: state is what its last call resolved to, under `key`. */
export function recordedOutcome(key: string, initial: string, send: Send): MountedOperation {
  let outcome: unknown = initial
  return senderMount(
    (args, name) =>
      send(args, name).then((value) => {
        outcome = value
        return value
      }),
    () => ({ [key]: outcome })
  )
}

/** As `recordedOutcome`, also recording a rejection's message as `failure`. */
export function recordedOutcomeOrFailure(key: string, initial: string, send: Send) {
  let outcome: unknown = initial
  let failure: unknown = null
  return senderMount(
    (args, name) =>
      send(args, name).then(
        (value) => {
          outcome = value
          return value
        },
        (error: unknown) => {
          failure = error instanceof Error ? error.message : String(error)
          throw error
        }
      ),
    () => ({ [key]: outcome, failure })
  )
}

/** Several senders behind one mount: state is each action's last resolved value. */
export function recordedResults(send: Send): MountedOperation {
  const results: Record<string, unknown> = {}
  return senderMount(
    (args, name) =>
      send(args, name).then((value) => {
        results[name] = value
        return value
      }),
    () => ({ ...results })
  )
}

/** Senders whose replies land in separate named state cells; `keep` files one under its key. */
export function recordedCells<Key extends string>(
  initial: Readonly<Record<Key, string>>,
  act: (keep: (key: Key, request: Promise<unknown>) => Promise<unknown>, name: string) => unknown
): MountedOperation {
  const cells: Record<string, unknown> = { ...initial }
  const keep = (key: Key, request: Promise<unknown>) =>
    request.then((value) => {
      cells[key] = value
      return value
    })
  return senderMount(
    (_args, name) => act(keep, name),
    () => ({ ...cells })
  )
}
