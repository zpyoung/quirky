import { killWithDescendantSweep } from '../pty-descendant-termination'
import { excludeShellBackgroundJobs } from '../pty-shell-job-preservation'
import { terminateShutdownDescendants } from './terminal-descendant-shutdown'
import type { Session } from './session'

type TeardownOperation = {
  promise: Promise<void>
  immediate: boolean
  rootSignalled: boolean
  rootCompletion: Promise<void>
  session: Session
  descendantVerification: Promise<unknown> | null
  immediatePromise: Promise<void> | null
}

/** Owns teardown by session id until descendant capture and root signalling
 * finish, even when the root exits and its Session is reaped. */
export class TerminalSessionTeardown {
  private operations = new Map<string, TeardownOperation>()

  constructor(private sessions: ReadonlyMap<string, Session>) {}

  get(sessionId: string): Promise<void> | undefined {
    return this.operations.get(sessionId)?.promise
  }

  /** Resolves once this id's tracked teardown has released the process — a rejected teardown
   *  released it too. Callers re-read session state afterwards and decide for themselves. */
  async settle(sessionId: string): Promise<void> {
    const operation = this.operations.get(sessionId)
    if (operation) {
      await this.waitForOperation(operation)
    }
  }

  isTracked(session: Session): boolean {
    return [...this.operations.values()].some((operation) => operation.session === session)
  }

  requestImmediateAll(): Promise<void>[] {
    return [...this.operations.keys()].flatMap((sessionId) => {
      const pending = this.requestImmediate(sessionId)
      return pending ? [pending] : []
    })
  }

  private async waitForOperation(operation: TeardownOperation): Promise<void> {
    await operation.promise.catch(() => {})
    await operation.descendantVerification?.catch(() => {})
    await operation.rootCompletion.catch(() => {})
  }

  requestImmediate(sessionId: string): Promise<void> | undefined {
    const pending = this.operations.get(sessionId)
    if (pending) {
      pending.immediate = true
      if (pending.rootSignalled && pending.session.isAlive) {
        // Why: the snapshot callback may have already sent the graceful root
        // signal in this turn; an immediate join must still escalate and wait.
        pending.rootCompletion = pending.session.forceKillAndWaitForExit()
      }
    }
    if (!pending) {
      return undefined
    }
    pending.immediatePromise ??= this.settle(sessionId)
    return pending.immediatePromise
  }

  async requestImmediateAndSettleAll(): Promise<void> {
    await Promise.all(this.requestImmediateAll())
  }

  killSession(sessionId: string, session: Session, immediate: boolean): void | Promise<void> {
    // hand-typed agents carry no launch metadata, yet their detached tools outlive the shell's SIGHUP
    if (session.launchAgent || !immediate) {
      return this.killAfterDescendantSnapshot(sessionId, session, immediate)
    }
    // tracked so a create landing inside the async probe waits it out rather than being told the id is absent (#18046)
    return this.track(sessionId, session, immediate, () =>
      this.forceKillPlainShellSession(sessionId, session)
    )
  }

  /** Publishes an operation for `sessionId` and retires it once the teardown settles. */
  private track(
    sessionId: string,
    session: Session,
    immediate: boolean,
    run: (entry: TeardownOperation) => Promise<void>
  ): Promise<void> {
    const entry: TeardownOperation = {
      promise: Promise.resolve(),
      immediate,
      rootSignalled: false,
      rootCompletion: Promise.resolve(),
      session,
      descendantVerification: null,
      immediatePromise: null
    }
    const operation = run(entry)
    entry.promise = operation
    this.operations.set(sessionId, entry)
    const clearOperation = (): void => {
      if (this.operations.get(sessionId) === entry) {
        this.operations.delete(sessionId)
      }
    }
    const settleOperation = (): void => {
      void this.waitForOperation(entry).then(clearOperation, clearOperation)
    }
    void operation.then(settleOperation, settleOperation)
    return operation
  }

  /** Immediate close must reach detached tools even when startup did not identify an agent. */
  private async forceKillPlainShellSession(sessionId: string, session: Session): Promise<void> {
    session.beginTermination()
    await killWithDescendantSweep(session.pid, () => {}, {
      ownsRoot: () => this.sessions.get(sessionId) === session && session.isAlive,
      terminateDescendants: (snapshot) =>
        terminateShutdownDescendants(snapshot, session.shellIsRootChild),
      awaitEscalation: true
    })
    await session.forceKillAndWaitForExit()
  }

  private killAfterDescendantSnapshot(
    sessionId: string,
    session: Session,
    immediate: boolean
  ): void | Promise<void> {
    const pending = this.operations.get(sessionId)
    if (pending) {
      // Why: an immediate caller is a stronger teardown request and must not
      // acknowledge a still-graceful root kill while capture is pending.
      pending.immediate ||= immediate
      return pending.promise
    }

    if (!session.beginTermination()) {
      // A completed graceful sweep can leave the root alive during its grace
      // window. Immediate teardown may safely escalate once no scan is pending.
      if (immediate && session.isAlive && session.isTerminating) {
        return session.forceKillAndWaitForExit()
      }
      return
    }
    if (!immediate) {
      session.scheduleForceDisposeFallback()
    }

    return this.track(sessionId, session, immediate, (entry) => {
      const sweep = Promise.resolve(
        killWithDescendantSweep(
          session.pid,
          () => {
            // Why: natural exit reaps the PID while ps is running. Never signal that
            // stale numeric PID after the Session no longer represents a live root.
            if (!session.isAlive) {
              return
            }
            entry.rootSignalled = true
            if (entry.immediate) {
              entry.rootCompletion = session.forceKillAndWaitForExit()
            } else {
              session.signalTerminationRoot()
            }
          },
          {
            // Why: the descendant rows are only authoritative while this exact
            // Session still owns the root PID captured by ps.
            ownsRoot: () => this.sessions.get(sessionId) === session && session.isAlive,
            terminateDescendants: (snapshot) => {
              entry.descendantVerification = terminateShutdownDescendants(
                session.launchAgent || entry.immediate
                  ? snapshot
                  : excludeShellBackgroundJobs(snapshot, session.shellIsRootChild),
                session.shellIsRootChild
              )
              return entry.descendantVerification
            },
            awaitEscalation: () => entry.immediate
          }
        )
      )
      // Why: descendant capture completion only proves signals were requested;
      // destructive callers must retain the native owner until OS-confirmed exit.
      return sweep.then(() => entry.rootCompletion)
    })
  }
}
