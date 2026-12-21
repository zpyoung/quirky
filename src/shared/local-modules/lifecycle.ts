export const LOCAL_MODULE_LIFECYCLE_EXPORT = 'localModuleLifecycle'

type ActionSet = Readonly<Record<string, (...args: never[]) => unknown>>
type Cleanup = () => void

type LifecycleExport = {
  readonly stateVersion: number
  readonly decodeState: (transfer: LocalModuleStateTransfer) => unknown
  readonly prepare: (state: unknown, own: (cleanup: Cleanup) => void) => unknown
}

type PreparedActions<Actions extends ActionSet> = {
  readonly actions: Actions
  /** A portable snapshot independent of the live revision and its resources. */
  readonly snapshot: () => unknown
}

export type LocalModuleStateTransfer = {
  readonly value: unknown
}

export type LocalModuleLifecycle<Actions extends ActionSet, State> = {
  /** A compatibility version, not a code revision. Changing it requires a host reload. */
  readonly stateVersion: number
  /** Validate (and, if needed, migrate) state without effects. Undefined means first install. */
  readonly decodeState: (transfer: LocalModuleStateTransfer | undefined) => State
  /** Stage off to the side; register synchronous cleanup as soon as a resource is acquired. */
  readonly prepare: (state: State, own: (cleanup: Cleanup) => void) => PreparedActions<Actions>
}

export type LocalModuleActionLease = {
  /** Only aborted on explicit cancellation; draining still lets requests finish. */
  readonly signal: AbortSignal
  /** Test before publishing a revision-local completion, not before settling an owned write. */
  readonly isCurrent: () => boolean
}

export type LocalModuleRetirement = {
  /** Settles after all owned calls and cleanup, with any cleanup failures. */
  readonly settled: Promise<readonly unknown[]>
  readonly cancel: () => void
}

export type LocalModulePreparedActivation = {
  readonly activate: () => LocalModuleRetirement
  readonly discard: () => readonly unknown[]
}

export type LocalModuleLifecycleRuntime = {
  /** Prepare and activate or discard within the same synchronous graph commit. */
  readonly prepare: (replacement: unknown) => LocalModulePreparedActivation
  /** Restore installed code using the current compatible state, not the startup snapshot. */
  readonly prepareInstalled: () => LocalModulePreparedActivation
  readonly dispose: (mode?: 'drain' | 'cancel') => Promise<readonly unknown[]>
}

type Revision<Actions extends ActionSet> = {
  readonly implementation: PreparedActions<Actions>
  readonly cleanups: Cleanup[]
}

type Generation<Actions extends ActionSet> = Revision<Actions> & {
  readonly controller: AbortController
  readonly lease: LocalModuleActionLease
  readonly release: () => void
  inFlight: number
  onIdle?: () => void
}

const NO_ERRORS: readonly unknown[] = []

function clean(cleanups: Cleanup[]): readonly unknown[] {
  let errors: unknown[] | undefined
  for (let cleanup = cleanups.pop(); cleanup; cleanup = cleanups.pop()) {
    try {
      cleanup()
    } catch (error) {
      errors ??= []
      errors.push(error)
    }
  }
  return errors ?? NO_ERRORS
}

function prepareRevision<Actions extends ActionSet>(
  prepare: (own: (cleanup: Cleanup) => void) => PreparedActions<Actions>
): Revision<Actions> {
  const cleanups: Cleanup[] = []
  let accepting = true
  try {
    const implementation = prepare((cleanup) => {
      if (!accepting) {
        throw new Error('Local module resources must be registered during prepare')
      }
      cleanups.push(cleanup)
    })
    return { implementation, cleanups }
  } catch (error) {
    accepting = false
    const failures = clean(cleanups)
    if (failures.length > 0) {
      throw new AggregateError([error, ...failures], 'Local module prepare and cleanup failed')
    }
    throw error
  } finally {
    accepting = false
  }
}

function isLifecycleExport(value: unknown): value is LifecycleExport {
  return (
    typeof value === 'object' &&
    value !== null &&
    'stateVersion' in value &&
    typeof value.stateVersion === 'number' &&
    'decodeState' in value &&
    typeof value.decodeState === 'function' &&
    'prepare' in value &&
    typeof value.prepare === 'function'
  )
}

function isPreparedActions<Actions extends ActionSet>(
  value: unknown,
  keys: readonly string[]
): value is PreparedActions<Actions> {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('snapshot' in value) ||
    typeof value.snapshot !== 'function' ||
    !('actions' in value)
  ) {
    return false
  }
  const actions = value.actions
  return (
    typeof actions === 'object' &&
    actions !== null &&
    keys.every(
      (key) => Object.hasOwn(actions, key) && typeof Reflect.get(actions, key) === 'function'
    )
  )
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    ((typeof value === 'object' && value !== null) || typeof value === 'function') &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

/**
 * The installed owner survives code replacement. Keep write queues and revision counters there
 * so old and new implementations cannot race or replay requests.
 */
export function createLocalModuleLifecycle<Owner, Actions extends ActionSet, State>(
  owner: Owner,
  installed: LocalModuleLifecycle<Actions, State>
) {
  let current: Generation<Actions> | undefined
  let pending: LocalModulePreparedActivation | undefined
  let disposal: Promise<readonly unknown[]> | undefined
  const draining = new Map<Generation<Actions>, LocalModuleRetirement>()

  function createGeneration(revision: Revision<Actions>): Generation<Actions> {
    const controller = new AbortController()
    const generation: Generation<Actions> = {
      ...revision,
      controller,
      lease: { signal: controller.signal, isCurrent: () => current === generation },
      inFlight: 0,
      release: () => {
        generation.inFlight -= 1
        if (generation.inFlight === 0) {
          generation.onIdle?.()
        }
      }
    }
    return generation
  }

  const baseline = prepareRevision((own) =>
    installed.prepare(installed.decodeState(undefined), own)
  )
  current = createGeneration(baseline)
  const actionKeys = Object.keys(baseline.implementation.actions)
  const stateVersion = installed.stateVersion

  function retire(generation: Generation<Actions>): LocalModuleRetirement {
    const { promise: settled, resolve } = Promise.withResolvers<readonly unknown[]>()
    const retirement = {
      settled,
      cancel: () => {
        if (draining.has(generation)) {
          generation.controller.abort()
        }
      }
    }
    draining.set(generation, retirement)
    // Do not run user cleanup between pointer swaps in a graph commit.
    queueMicrotask(() => {
      generation.onIdle = () => {
        generation.onIdle = undefined
        const failures = clean(generation.cleanups)
        draining.delete(generation)
        resolve(failures)
      }
      if (generation.inFlight === 0) {
        generation.onIdle()
      }
    })
    return retirement
  }

  function prepare(replacement: unknown): LocalModulePreparedActivation {
    const previous = current
    if (!previous || pending) {
      throw new Error('Local module lifecycle is disposed or already has a prepared activation')
    }
    if (!isLifecycleExport(replacement)) {
      throw new Error(`Invalid ${LOCAL_MODULE_LIFECYCLE_EXPORT} export`)
    }
    if (replacement.stateVersion !== stateVersion) {
      throw new Error(`Incompatible local module state schema; expected version ${stateVersion}`)
    }
    const state = replacement.decodeState({ value: previous.implementation.snapshot() })
    let revision: Revision<Actions> | undefined = prepareRevision<Actions>((own) => {
      const implementation = replacement.prepare(state, own)
      if (!isPreparedActions<Actions>(implementation, actionKeys)) {
        throw new Error('Local module prepare must preserve the installed action functions')
      }
      return implementation
    })
    const staged: LocalModulePreparedActivation = {
      activate: () => {
        const active = current
        if (pending !== staged || !active || !revision) {
          throw new Error('Local module activation is no longer pending')
        }
        current = createGeneration(revision)
        pending = undefined
        revision = undefined
        return retire(active)
      },
      discard: () => {
        if (!revision) {
          return NO_ERRORS
        }
        const { cleanups } = revision
        revision = undefined
        pending = undefined
        return clean(cleanups)
      }
    }
    pending = staged
    return staged
  }

  const runtime: LocalModuleLifecycleRuntime = {
    prepare,
    prepareInstalled: () => prepare(installed),
    dispose: (mode = 'cancel') => {
      if (!disposal) {
        const active = current
        current = undefined
        if (active) {
          retire(active)
        }
        const staged = pending
        const discarded = Promise.resolve().then(() => staged?.discard() ?? NO_ERRORS)
        disposal = Promise.all([
          discarded,
          ...Array.from(draining.values(), ({ settled }) => settled)
        ]).then((errors) => errors.flat())
      }
      if (mode === 'cancel') {
        for (const retirement of draining.values()) {
          retirement.cancel()
        }
      }
      return disposal
    }
  }

  return {
    runtime,
    /** Register once. Return the whole operation's promise so its generation remains leased. */
    bind<Args extends unknown[], Result>(
      select: (
        actions: Actions
      ) => (owner: Owner, lease: LocalModuleActionLease, ...args: Args) => Result
    ): (...args: Args) => Result {
      return (...args) => {
        const generation = current
        if (!generation) {
          throw new Error('Local module lifecycle is disposed')
        }
        generation.inFlight += 1
        try {
          const result = select(generation.implementation.actions)(owner, generation.lease, ...args)
          if (isPromiseLike(result)) {
            void Promise.resolve(result).then(generation.release, generation.release)
          } else {
            generation.release()
          }
          return result
        } catch (error) {
          generation.release()
          throw error
        }
      }
    }
  }
}
