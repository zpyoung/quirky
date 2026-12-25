import { createHash } from 'node:crypto'
import type {
  LanguageOverlay,
  LanguagePartialReason
} from '../../shared/plugins/language-navigation'
import { SOURCE_SNAPSHOT_LIMITS } from '../../shared/plugins/source-snapshots'
import { exclusionByName } from '../plugins/source-path-exclusion'
import { listWorkingSources, type ListedSource } from '../plugins/source-workspace-listing'
import {
  isScriptFile,
  type LanguageAnswer,
  type LanguageQuestion,
  type LanguageServerStart,
  type LanguageTarget,
  type LanguageWorkspace
} from './language-question'
import { forkLanguageServer, languageServerInstalled } from './language-server-fork'
import type { LanguageServersPort } from './language-lease'
import {
  LanguageServerProcess,
  type LanguageServerChannel,
  type SourceListing
} from './language-server-process'

const MAX_SERVERS = 3
const IDLE_MS = 5 * 60_000
const MAX_FAILURES = 2
const FAILURE_PAUSE_MS = 60_000
// One server covers both, since a project can mix them.
const TYPESCRIPT_LANGUAGES = new Set(['typescript', 'javascript'])
const COMPILER_INPUT = /\.(?:[cm]?[jt]sx?|json)$/i
/** What decides how everything else is read, so it stays in however many files there are. */
const PROJECT_SETTINGS = /(?:^|\/)(?:[jt]sconfig[^/]*|package)\.json$/i

type StartServer = (
  start: Pick<LanguageServerStart, 'root' | 'configuration'>
) => LanguageServerChannel | null

type SharedServer = {
  process: LanguageServerProcess | null
  holders: number
  usedAt: number
  idleTimer?: NodeJS.Timeout
  failures: number
  retryAt: number
}

type WorkspaceSources = {
  listing: SourceListing
  overlays: LanguageOverlay[]
  gaps: LanguagePartialReason[]
  /** The walk of the workspace ended before it had seen everything. */
  isWalkCut: boolean
}

const EMPTY_SERVER = { process: null, holders: 0, usedAt: 0, failures: 0, retryAt: 0 }

/**
 * The language servers of this host, one for each workspace, language and project file however many
 * consumers ask. A server starts with its first question and stops once nobody has asked for a while.
 */
export class WorkspaceLanguageServers implements LanguageServersPort {
  private readonly servers = new Map<string, SharedServer>()

  constructor(
    private readonly start: StartServer = forkLanguageServer,
    private readonly installed: () => boolean = languageServerInstalled
  ) {}

  /** Why no server here can answer about a language, or null when one can. */
  refusal(language: string): 'unsupported_language' | 'server_missing' | null {
    if (!TYPESCRIPT_LANGUAGES.has(language)) {
      return 'unsupported_language'
    }
    return this.installed() ? null : 'server_missing'
  }

  /** Holds the server for one consumer. `now` stops it at once if nobody else holds it. */
  hold(target: LanguageTarget): (now?: boolean) => void {
    const key = serverKey(target)
    const server = this.serverAt(key)
    server.holders += 1
    let held = true
    return (now = false) => {
      if (!held) {
        return
      }
      held = false
      server.holders -= 1
      if (server.holders === 0 && (now || !server.process)) {
        server.process?.stop()
        this.forget(key, server)
      }
    }
  }

  async ask(
    target: LanguageTarget,
    overlays: LanguageOverlay[],
    question: LanguageQuestion,
    signal: AbortSignal
  ): Promise<LanguageAnswer> {
    const { relativePath } = question.document
    if (!isScriptFile(relativePath)) {
      return { status: 'unavailable', reason: 'unsupported_language' }
    }
    let sources: WorkspaceSources
    try {
      sources = await readableSources(target, relativePath, overlays, signal)
      // Its lease may be gone by now, and nobody would stop a server started for it.
      signal.throwIfAborted()
    } catch {
      return signal.aborted
        ? { status: 'cancelled' }
        : { status: 'unavailable', reason: 'unreadable' }
    }
    const readable = (path: string) =>
      sources.listing.paths.includes(path) ||
      sources.overlays.some((overlay) => overlay.relativePath === path)
    if (!readable(relativePath)) {
      const isUnseen =
        sources.isWalkCut && exclusionByName(target.workspace.kind, relativePath) === null
      return {
        status: 'unavailable',
        reason: isUnseen ? 'document_beyond_limit' : 'document_unavailable'
      }
    }
    if (target.configuration !== null && !readable(target.configuration)) {
      return { status: 'unavailable', reason: 'configuration_unavailable' }
    }
    const key = serverKey(target)
    const server = this.serverAt(key)
    const running = this.running(key, server, target)
    if (typeof running === 'string') {
      return { status: 'unavailable', reason: running }
    }
    clearTimeout(server.idleTimer)
    server.usedAt = performance.now()
    const answer = await running.ask(sources.listing, sources.overlays, question, signal)
    if (answer.status === 'ok') {
      server.failures = 0
    }
    this.stopWhenIdle(server)
    return answer.status === 'ok'
      ? { ...answer, partial: [...new Set([...sources.gaps, ...answer.partial])] }
      : answer
  }

  private serverAt(key: string): SharedServer {
    const server = this.servers.get(key) ?? { ...EMPTY_SERVER }
    this.servers.set(key, server)
    return server
  }

  private forget(key: string, server: SharedServer): void {
    clearTimeout(server.idleTimer)
    if (this.servers.get(key) === server) {
      this.servers.delete(key)
    }
  }

  private running(
    key: string,
    server: SharedServer,
    { workspace, configuration }: LanguageTarget
  ): LanguageServerProcess | 'busy' | 'server_failed' | 'server_missing' {
    if (server.process) {
      return server.process
    }
    if (performance.now() < server.retryAt) {
      return 'server_failed'
    }
    const live = [...this.servers.values()].filter((other) => other.process)
    if (live.length >= MAX_SERVERS) {
      const [oldest] = live
        .filter((other) => other.process?.idle)
        .toSorted((left, right) => left.usedAt - right.usedAt)
      if (!oldest) {
        return 'busy'
      }
      oldest.process?.stop()
    }
    let channel: LanguageServerChannel | null = null
    try {
      channel = this.start({ root: workspace.root, configuration })
      if (!channel) {
        return 'server_missing'
      }
      server.process = new LanguageServerProcess(channel, (failed) =>
        this.stopped(key, server, failed)
      )
    } catch {
      channel?.kill()
      return 'server_failed'
    }
    return server.process
  }

  private stopped(key: string, server: SharedServer, failed: boolean): void {
    server.process = null
    clearTimeout(server.idleTimer)
    if (failed) {
      server.failures += 1
      if (server.failures >= MAX_FAILURES) {
        server.failures = 0
        server.retryAt = performance.now() + FAILURE_PAUSE_MS
      }
    }
    if (server.holders === 0) {
      this.forget(key, server)
    }
  }

  private stopWhenIdle(server: SharedServer): void {
    clearTimeout(server.idleTimer)
    if (!server.process) {
      return
    }
    server.idleTimer = setTimeout(() => {
      // It can still be finishing a question everyone gave up on.
      if (server.process?.idle) {
        server.process.stop()
      } else {
        this.stopWhenIdle(server)
      }
    }, IDLE_MS)
    server.idleTimer.unref()
  }
}

function serverKey({ workspace, configuration }: LanguageTarget): string {
  return JSON.stringify([
    'typescript',
    workspace.workspaceId,
    workspace.root,
    workspace.rootIdentity,
    configuration
  ])
}

const isCompilerInput = ({ relativePath, omitted }: ListedSource): boolean =>
  !omitted && COMPILER_INPUT.test(relativePath)

/** How much of its code a server would read: a workspace past the limits is never read whole. */
export async function readableCode(
  { kind, root }: LanguageWorkspace,
  signal: AbortSignal
): Promise<'none' | 'part' | 'all'> {
  const listed = await listWorkingSources(kind, root, signal)
  const isCut =
    listed.some(({ omitted }) => omitted === 'limit') ||
    listed.filter(isCompilerInput).length > SOURCE_SNAPSHOT_LIMITS.files
  if (isCut) {
    return 'part'
  }
  return listed.some((source) => isCompilerInput(source) && isScriptFile(source.relativePath))
    ? 'all'
    : 'none'
}

/** What the server may read right now, decided here so the server never judges its own access. */
async function readableSources(
  { workspace: { kind, root }, configuration }: LanguageTarget,
  document: string,
  overlays: LanguageOverlay[],
  signal: AbortSignal
): Promise<WorkspaceSources> {
  const listed = await listWorkingSources(kind, root, signal)
  const gaps = new Set<LanguagePartialReason>()
  const isWalkCut = listed.some(({ omitted }) => omitted === 'limit')
  if (listed.some(({ omitted }) => omitted === 'unreadable')) {
    gaps.add('unreadable_source')
  }
  let paths = listed.filter(isCompilerInput).map(({ relativePath }) => relativePath)
  if (isWalkCut || paths.length > SOURCE_SNAPSHOT_LIMITS.files) {
    gaps.add('file_limit')
  }
  if (paths.length > SOURCE_SNAPSHOT_LIMITS.files) {
    const isNeeded = (path: string) =>
      path === document || path === configuration || PROJECT_SETTINGS.test(path)
    const { needed = [], others = [] } = Object.groupBy(paths, (path) =>
      isNeeded(path) ? 'needed' : 'others'
    )
    paths = [...needed, ...others].slice(0, SOURCE_SNAPSHOT_LIMITS.files).toSorted()
  }
  const admitted = admittedOverlays(kind, listed, overlays)
  if (admitted.length < overlays.length) {
    gaps.add('overlay_omitted')
  }
  const digest = createHash('sha256').update(paths.join('\0')).digest('hex')
  return { listing: { paths, digest }, overlays: admitted, gaps: [...gaps], isWalkCut }
}

/** A buffer over a file that is left out stays out too, or it would show that the file exists. */
function admittedOverlays(
  kind: 'git' | 'folder',
  listed: readonly ListedSource[],
  overlays: LanguageOverlay[]
): LanguageOverlay[] {
  const wanted = new Set(overlays.map((overlay) => overlay.relativePath))
  const known = new Map(
    listed
      .filter(({ relativePath }) => wanted.has(relativePath))
      .map((source) => [source.relativePath, source.omitted ?? null])
  )
  return overlays.filter(({ relativePath }) => {
    const omitted = known.get(relativePath)
    return (omitted === undefined ? exclusionByName(kind, relativePath) : omitted) === null
  })
}
