import { realpath } from 'node:fs/promises'
import {
  LANGUAGE_NAVIGATION_LIMITS,
  type LanguageOverlay
} from '../../shared/plugins/language-navigation'
import { sourceRootIdentity } from '../plugins/plugin-source-capture'
import type { SourceSnapshotsPort } from '../plugins/plugin-source-snapshots'
import type {
  LanguageAnswer,
  LanguageQuestion,
  LanguageTarget,
  LanguageWorkspace
} from './language-question'

// Under the 30 seconds a plugin command gets, so the caller hears why instead of being cut off.
const QUERY_DEADLINE_MS = 25_000

// Declared here, not beside the servers, so the CLI typecheck graph never reaches the store.
export type LanguageServersPort = {
  refusal: (language: string) => 'unsupported_language' | 'server_missing' | null
  hold: (target: LanguageTarget) => (now?: boolean) => void
  ask: (
    target: LanguageTarget,
    overlays: LanguageOverlay[],
    question: LanguageQuestion,
    signal: AbortSignal
  ) => Promise<LanguageAnswer>
}

/** What a host lends its consumers: where workspaces are, and the servers they all share. */
export type LanguageHost = { workspaces: SourceSnapshotsPort; servers: LanguageServersPort }

type LeaseAnswer =
  | (Extract<LanguageAnswer, { status: 'ok' }> & { revision: number })
  | { status: 'stale' | 'cancelled' }
  | {
      status: 'unavailable'
      reason:
        | Extract<LanguageAnswer, { status: 'unavailable' }>['reason']
        | 'lease_unavailable'
        | 'operation_in_use'
        | 'timed_out'
    }

/** The workspace as it stands on this host's disk, or why it can't be served here. */
export async function standingLanguageWorkspace(
  workspaces: SourceSnapshotsPort,
  workspaceId: string
): Promise<LanguageWorkspace | 'not_found' | 'peer_unsupported'> {
  try {
    const workspace = await workspaces.resolveWorkspace(workspaceId)
    if (!workspace) {
      return 'not_found'
    }
    if (workspace.remote) {
      return 'peer_unsupported'
    }
    const root = await realpath(workspace.path)
    const rootIdentity = await sourceRootIdentity(root)
    return { workspaceId, kind: workspace.kind, root, rootIdentity }
  } catch {
    // Filesystem errors quote absolute paths, so none of their text goes back.
    return 'not_found'
  }
}

/** One consumer's hold on a shared server, with buffers of its own. An answer from before its
 *  buffers changed, its workspace moved or it was released never gets out. */
export class LanguageLease {
  readonly usage = { answers: 0, staleAnswers: 0, cancelledQueries: 0 }
  private revision = 1
  private readonly released = new AbortController()
  private readonly queries = new Map<string, AbortController>()
  private readonly letGo: (now?: boolean) => void

  constructor(
    private readonly host: LanguageHost,
    private readonly target: LanguageTarget,
    private overlays: LanguageOverlay[]
  ) {
    this.letGo = host.servers.hold(target)
  }

  /** `now` stops the server at once if nobody else holds it. */
  release(now = false): void {
    this.released.abort()
    this.letGo(now)
  }

  /** Replaces every buffer and returns the new revision. Queries still running answer `stale`. */
  update(overlays: LanguageOverlay[]): number {
    this.overlays = overlays
    this.revision += 1
    for (const query of this.queries.values()) {
      query.abort('stale')
    }
    return this.revision
  }

  cancel(operationId: string): boolean {
    const running = this.queries.get(operationId)
    running?.abort('cancelled')
    return !!running
  }

  /** `stillAllowed` is asked once the server answered, since access can go while it thinks. */
  async ask(
    operationId: string,
    { overlayVersion, ...question }: LanguageQuestion & { overlayVersion: string | undefined },
    { stillAllowed, signal }: { stillAllowed?: () => Promise<boolean>; signal?: AbortSignal } = {}
  ): Promise<LeaseAnswer> {
    const { host, overlays, queries, released, revision, target, usage } = this
    if (queries.has(operationId)) {
      return { status: 'unavailable', reason: 'operation_in_use' }
    }
    if (queries.size >= LANGUAGE_NAVIGATION_LIMITS.queriesPerLease) {
      return { status: 'unavailable', reason: 'busy' }
    }
    const { relativePath } = question.document
    const buffer = overlays.find((overlay) => overlay.relativePath === relativePath)
    if (buffer?.version !== overlayVersion) {
      usage.staleAnswers += 1
      return { status: 'stale' }
    }
    const cancel = new AbortController()
    const stop = AbortSignal.any([
      released.signal,
      cancel.signal,
      AbortSignal.timeout(QUERY_DEADLINE_MS),
      ...(signal ? [signal] : [])
    ])
    queries.set(operationId, cancel)
    let answer: LanguageAnswer
    let stands: boolean
    try {
      const askable = await this.stillStands()
      answer = askable
        ? await host.servers.ask(target, overlays, question, stop)
        : { status: 'stale' }
      stands = askable && (await this.stillStands())
    } finally {
      queries.delete(operationId)
    }
    if ((stillAllowed && !(await stillAllowed())) || released.signal.aborted) {
      return { status: 'unavailable', reason: 'lease_unavailable' }
    }
    if (cancel.signal.reason === 'cancelled' || signal?.aborted) {
      usage.cancelledQueries += 1
      return { status: 'cancelled' }
    }
    if (!stands || this.revision !== revision || answer.status === 'stale') {
      usage.staleAnswers += 1
      return { status: 'stale' }
    }
    if (answer.status === 'cancelled') {
      return { status: 'unavailable', reason: 'timed_out' }
    }
    if (answer.status !== 'ok') {
      return answer
    }
    usage.answers += 1
    return { ...answer, revision }
  }

  /** Whether the workspace still lives in the folder the lease was opened on. */
  private async stillStands(): Promise<boolean> {
    const { workspace } = this.target
    const standing = await standingLanguageWorkspace(this.host.workspaces, workspace.workspaceId)
    return (
      typeof standing !== 'string' &&
      standing.kind === workspace.kind &&
      standing.root === workspace.root &&
      standing.rootIdentity === workspace.rootIdentity
    )
  }
}
