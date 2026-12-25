// The language questions of one Pi chat. It shares the host's servers through leases of its own, and
// remembers what each file held before the agent's edits, which is what "new" errors are new since.

import { createHash, randomUUID } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix } from 'node:path'
import { relativePathInsideRoot } from '../../../shared/cross-platform-path'
import {
  LANGUAGE_TOOLS_LIMITS,
  type LanguageToolsAnswer,
  type LanguageToolsCheck,
  type LanguageToolsCheckRequest,
  type LanguageToolsDiagnostic,
  type LanguageToolsFile,
  type LanguageToolsQuestion,
  type LanguageToolsRefusal
} from '../../../shared/harness-bridge/language-tools-contract'
import {
  LANGUAGE_NAVIGATION_LIMITS,
  type LanguageDiagnostic,
  type LanguageOverlay
} from '../../../shared/plugins/language-navigation'
import { SOURCE_SNAPSHOT_LIMITS } from '../../../shared/plugins/source-snapshots'
import { withoutByteOrderMark } from '../../language-navigation/contained-workspace-files'
import {
  LanguageLease,
  standingLanguageWorkspace,
  type LanguageHost
} from '../../language-navigation/language-lease'
import {
  isScriptFile,
  type LanguageAnswer,
  type LanguageQuestion,
  type LanguageWorkspace
} from '../../language-navigation/language-question'
import { readableCode } from '../../language-navigation/workspace-language-servers'
import { realLocation } from '../../native-chat/turn-review/unsaved-text/workspace-real-paths'
import { readContainedSource, sourceDirectoryCheck } from '../../plugins/contained-source-file'
import { workingSourceExclusion } from '../../plugins/source-workspace-listing'
import { sourceLines, splitByBaseline } from './introduced-diagnostics'
import { EditedFileReads } from './edited-file-read'
import { fittedFiles, fittedLocations } from './language-answer-budget'

const ATTEMPTS = 3
const CONFIGURATIONS_HELD = 3
/** Under the deadline of the request that asks, so slow files are named instead of the answer lost. */
const CHECK_MS = 22_000
const EDITED_FILES_KNOWN = 64
const CONFIGURATIONS = ['tsconfig.json', 'jsconfig.json']

type Document = { relativePath: string; digest: string; text: string }
type Answered = Extract<LanguageAnswer, { status: 'ok' }>
type Refused = { status: 'unavailable'; reason: LanguageToolsRefusal }
type Held = { now: LanguageLease; before: LanguageLease; beforeRevision: number }
type Asked = Pick<LanguageQuestion, 'kind' | 'position' | 'limit'>

const refused = (reason: LanguageToolsRefusal): Refused => ({ status: 'unavailable', reason })
const digestOf = (content: string | Buffer) => createHash('sha256').update(content).digest('hex')

/** Where a file named by the agent really is in the workspace, whether or not it exists yet. */
export async function pathInWorkspace(root: string, given: string): Promise<string | null> {
  const path = given.startsWith('~/') ? join(homedir(), given.slice(2)) : given
  const real = await realLocation(path)
  return real === null ? null : relativePathInsideRoot(root, real) || null
}

/** The project file nearest to a document. The workspace's own is null, as for everyone who names
 *  none, so they all share its server. */
async function nearestConfiguration(root: string, relativePath: string): Promise<string | null> {
  for (let folder = posix.dirname(relativePath); folder !== '.'; folder = posix.dirname(folder)) {
    for (const name of CONFIGURATIONS) {
      const candidate = posix.join(folder, name)
      const isThere = await lstat(join(root, candidate)).then(
        (stats) => stats.isFile(),
        () => false
      )
      if (isThere) {
        return candidate
      }
    }
  }
  return null
}

/** The column where a name stands on a line, never inside a longer name. */
export function columnOf(text: string, line: number, symbol: string): number | null {
  const content = sourceLines(text)[line - 1] ?? ''
  for (let at = content.indexOf(symbol); at !== -1; at = content.indexOf(symbol, at + 1)) {
    const isWhole =
      !/[\p{ID_Continue}$]$/u.test(content.slice(0, at)) &&
      !/^[\p{ID_Continue}$]/u.test(content.slice(at + symbol.length))
    if (isWhole) {
      return at + 1
    }
  }
  return null
}

const shown = ({
  severity,
  code,
  message,
  range
}: LanguageDiagnostic): LanguageToolsDiagnostic => ({
  severity,
  code,
  message:
    message.length > LANGUAGE_TOOLS_LIMITS.messageCharacters
      ? `${message.slice(0, LANGUAGE_TOOLS_LIMITS.messageCharacters)}…`
      : message,
  range
})

/** The files the agent edited, newest first, and what each held before; null where nobody knows. */
export type AgentEdits = { path: string; before: LanguageOverlay | null }[]

/** One module's part in the chat's servers. Stopping it ends no other module's questions. */
export type LanguageToolsShare = {
  /** The signal to ask with, taken before anything else is awaited. */
  until: (signal: AbortSignal) => AbortSignal
  /** Ends this module's questions with `reason`. The next one starts anew. */
  stop: (reason: Error) => void
}

export class ChatLanguageTools {
  private readonly held = new Map<string, Held>()
  /** What each file held before this chat first edited it; empty for one that didn't exist. */
  private readonly before = new Map<string, LanguageOverlay>()
  private beforeRevision = 0
  /** Some original is unknown, so an older problem can look new. */
  private isBaselinePartial = false
  /** The files the agent edited, by their path in the workspace, latest last. */
  private readonly edited = new Map<string, string>()
  /** The shares that asked since they were last stopped. */
  private readonly using = new Set<LanguageToolsShare>()
  /** Whether the workspace is more than a server can take, going by its size and the last answer.
   *  Then only the agent asks, and nothing is checked by itself. Null until known. */
  private isTooMuch: boolean | null = null

  constructor(
    private readonly host: LanguageHost,
    private readonly workspaceId: string,
    private readonly reads = new EditedFileReads()
  ) {}

  /** The servers go back once every share that used them is stopped. */
  share(): LanguageToolsShare {
    let running = new AbortController()
    const share: LanguageToolsShare = {
      until: (signal) => {
        this.using.add(share)
        return AbortSignal.any([signal, running.signal])
      },
      stop: (reason) => {
        running.abort(reason)
        running = new AbortController()
        this.using.delete(share)
        if (this.using.size === 0) {
          for (const configuration of this.held.keys()) {
            this.release(configuration)
          }
        }
      }
    }
    return share
  }

  /** Whether the chat has code to ask about. Anything short of a clear no counts, so that a tool
   *  can say what is wrong. */
  async useful(signal: AbortSignal): Promise<boolean> {
    const workspace = await this.workspace()
    try {
      return typeof workspace === 'string' || (await this.codeIn(workspace, signal)) !== 'none'
    } catch {
      signal.throwIfAborted()
      return true
    }
  }

  private async codeIn(workspace: LanguageWorkspace, signal: AbortSignal) {
    const code = await readableCode(workspace, signal)
    this.isTooMuch ||= code === 'part'
    return code
  }

  async beforeEdit(given: string, signal: AbortSignal): Promise<boolean> {
    const workspace = await this.workspace()
    if (typeof workspace === 'string') {
      return false
    }
    const { root, kind } = workspace
    const relativePath = await pathInWorkspace(root, given)
    if (
      relativePath === null ||
      (await workingSourceExclusion(kind, root, relativePath)) !== null
    ) {
      return false
    }
    const known = this.before.has(relativePath)
    const read = known ? null : await this.reads.read(root, relativePath, signal)
    // A read that ends after the edit went ahead could be of the edited file.
    signal.throwIfAborted()
    this.noteEdited(relativePath, given)
    if (!read) {
      return true
    }
    if (
      (read.kind !== 'file' && read.kind !== 'absent') ||
      (read.kind === 'file' && read.bytes.length > SOURCE_SNAPSHOT_LIMITS.fileBytes) ||
      this.before.size >= LANGUAGE_NAVIGATION_LIMITS.overlays
    ) {
      this.isBaselinePartial = true
      return false
    }
    const content = read.kind === 'file' ? read.bytes.toString('utf8') : ''
    const version = `before-${digestOf(content).slice(0, 16)}`
    this.before.set(relativePath, { relativePath, version, content })
    this.beforeRevision += 1
    return true
  }

  async edits(signal: AbortSignal): Promise<AgentEdits> {
    const edited = await this.standingEdits(signal)
    return edited.map(([path]) => ({ path, before: this.before.get(path) ?? null }))
  }

  /** The edited files, newest first, with the name the agent gave each. A file it created that is
   *  gone again, as after an Undo, leaves nothing to compare. */
  private async standingEdits(signal: AbortSignal): Promise<[path: string, given: string][]> {
    const edited = [...this.edited].toReversed()
    const workspace = await this.workspace()
    if (typeof workspace === 'string') {
      return edited
    }
    const { root } = workspace
    const isGone = await Promise.all(
      edited.map(
        async ([path]) =>
          this.before.get(path)?.content === '' &&
          (await readContainedSource(root, path, sourceDirectoryCheck(root), signal)).kind ===
            'absent'
      )
    )
    return edited.filter((_edit, at) => !isGone[at])
  }

  /** Where the chat's files are, or why this host can't read them. */
  async root(): Promise<string | { refused: 'not_found' | 'peer_unsupported' }> {
    const workspace = await this.workspace()
    return typeof workspace === 'string' ? { refused: workspace } : workspace.root
  }

  async ask(question: LanguageToolsQuestion, signal: AbortSignal): Promise<LanguageToolsAnswer> {
    const { kind, line, symbol, version } = question
    const answer = await this.onCurrent(question.path, signal, async (held, document, stop) => {
      if (version && !document.digest.startsWith(version)) {
        return refused('version_unavailable')
      }
      const column = question.column ?? (symbol ? columnOf(document.text, line, symbol) : null)
      if (column === null) {
        return refused('position_unavailable')
      }
      const position = { line, column }
      const { locations: limit } = LANGUAGE_TOOLS_LIMITS
      const answer = await this.query(held.now, document, { kind, position, limit }, stop)
      if (answer.status !== 'ok') {
        return answer
      }
      const locations = answer.locations.map((found) => {
        if (found.origin !== 'source') {
          return found
        }
        const { origin, relativePath, contentDigest, range, name, definition } = found
        return { origin, path: relativePath, version: contentDigest, range, name, definition }
      })
      return fittedLocations({
        ...this.answered(answer, document),
        position,
        symbol: answer.symbol ?? null,
        locations
      })
    })
    this.noteStrain(answer)
    return answer
  }

  async check(
    { paths, missedEdits, automatic }: LanguageToolsCheckRequest,
    signal: AbortSignal
  ): Promise<LanguageToolsCheck> {
    const edited = (await this.standingEdits(signal))
      .filter(([relativePath]) => isScriptFile(relativePath))
      .map(([, given]) => given)
    const wanted = paths.length > 0 ? paths : edited.slice(0, LANGUAGE_TOOLS_LIMITS.files)
    if (automatic && (await this.isTooMuchToCheck(signal))) {
      return { files: [], unchecked: edited.length }
    }
    const budget = AbortSignal.timeout(CHECK_MS)
    const files: LanguageToolsFile[] = []
    for (const given of wanted) {
      try {
        files.push(await this.checkFile(given, missedEdits, AbortSignal.any([signal, budget])))
      } catch (error) {
        if (signal.aborted || !budget.aborted) {
          throw error
        }
        files.push({ ...refused('timed_out'), path: given })
      }
    }
    for (const file of files) {
      this.noteStrain(file)
    }
    return {
      files: fittedFiles(files),
      unchecked: paths.length > 0 ? 0 : edited.length - wanted.length
    }
  }

  private async isTooMuchToCheck(signal: AbortSignal): Promise<boolean> {
    if (this.isTooMuch === null) {
      const workspace = await this.workspace()
      if (typeof workspace !== 'string') {
        await this.codeIn(workspace, signal)
      }
    }
    return this.isTooMuch === true
  }

  private noteStrain(answer: LanguageToolsAnswer | LanguageToolsFile): void {
    if (answer.status === 'ok') {
      this.isTooMuch = answer.partial.includes('file_limit')
    } else if (answer.reason === 'server_failed' || answer.reason === 'timed_out') {
      this.isTooMuch = true
    }
  }

  private async checkFile(
    given: string,
    missedEdits: boolean,
    signal: AbortSignal
  ): Promise<LanguageToolsFile> {
    const file = await this.onCurrent(given, signal, async (held, document, stop) => {
      const asked: Asked = {
        kind: 'diagnostics',
        position: null,
        limit: LANGUAGE_NAVIGATION_LIMITS.maxItems
      }
      const now = await this.query(held.now, document, asked, stop)
      if (now.status !== 'ok') {
        return now
      }
      const baseline = this.before.get(document.relativePath)
      const old = baseline
        ? { ...document, digest: digestOf(baseline.content), text: baseline.content }
        : document
      // Outside every project file the settings are guesses, and what they report can't be blamed on
      // an edit.
      const isComparable = this.before.size > 0 && !now.partial.includes('outside_configuration')
      const before =
        isComparable && now.diagnostics.length > 0
          ? await this.query(held.before, old, asked, stop, baseline?.version)
          : { ...now, omitted: 0, partial: [] }
      if (before.status === 'again') {
        return before
      }
      const isCompared = isComparable && before.status === 'ok'
      const split = isCompared
        ? splitByBaseline({ ...now, text: document.text }, { ...before, text: old.text })
        : { introduced: [], existing: now.diagnostics }
      const isPartly =
        missedEdits ||
        this.isBaselinePartial ||
        now.partial.includes('file_limit') ||
        (before.status === 'ok' &&
          (before.omitted > 0 || before.partial.includes('overlay_omitted')))
      return {
        ...this.answered(now, document),
        introduced: split.introduced.map(shown),
        existing: split.existing.map(shown),
        compared: isCompared
          ? isPartly
            ? ('partly' as const)
            : ('fully' as const)
          : ('none' as const)
      }
    })
    return file.status === 'ok' ? file : { ...file, path: given }
  }

  private answered(
    { configuration, omitted, partial }: Answered,
    { relativePath: path, digest: version }: Document
  ) {
    return { status: 'ok' as const, path, version, configuration, omitted, partial }
  }

  /** Works on the file as it is now, again if anything changed meanwhile. */
  private async onCurrent<Result extends { status: 'ok' }>(
    given: string,
    stop: AbortSignal,
    work: (
      held: Held,
      document: Document,
      stop: AbortSignal
    ) => Promise<Result | Refused | { status: 'again' | 'no_configuration' }>
  ): Promise<Result | Refused> {
    let mayUseNearest = true
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const workspace = await this.workspace()
      if (typeof workspace === 'string') {
        return refused(
          workspace === 'peer_unsupported' ? 'peer_unsupported' : 'workspace_unavailable'
        )
      }
      const { root, kind } = workspace
      const relativePath = await pathInWorkspace(root, given)
      if (relativePath === null) {
        return refused('outside_workspace')
      }
      if (!isScriptFile(relativePath)) {
        return refused('unsupported_language')
      }
      const missing = this.host.servers.refusal('typescript')
      if (missing) {
        return refused(missing)
      }
      if ((await workingSourceExclusion(kind, root, relativePath)) !== null) {
        return refused('file_unavailable')
      }
      const read = await readContainedSource(root, relativePath, sourceDirectoryCheck(root), stop)
      if (read.kind === 'changed') {
        continue
      }
      if (read.kind !== 'file') {
        return refused('file_unavailable')
      }
      const text = withoutByteOrderMark(read.bytes.toString('utf8'))
      const document = { relativePath, digest: digestOf(read.bytes), text }
      const configuration = mayUseNearest ? await nearestConfiguration(root, relativePath) : null
      stop.throwIfAborted()
      const result = await work(this.leases(workspace, configuration), document, stop)
      if (result.status === 'unavailable') {
        return result
      }
      if (result.status === 'ok') {
        // The server vouches for the text only up to when it answered, and a check asks it twice.
        const after = await readContainedSource(
          root,
          relativePath,
          sourceDirectoryCheck(root),
          stop
        )
        if (after.kind === 'file' && digestOf(after.bytes) === document.digest) {
          return result
        }
        continue
      }
      mayUseNearest = mayUseNearest && result.status !== 'no_configuration'
    }
    return refused('keeps_changing')
  }

  private async query(
    lease: LanguageLease,
    { relativePath, digest }: Document,
    asked: Asked,
    signal: AbortSignal,
    overlayVersion?: string
  ): Promise<Answered | Refused | { status: 'again' | 'no_configuration' }> {
    const document = { relativePath, contentDigest: digest }
    const answer = await lease.ask(randomUUID(), { ...asked, document, overlayVersion }, { signal })
    signal.throwIfAborted()
    if (answer.status !== 'unavailable') {
      return answer.status === 'ok' ? answer : { status: 'again' }
    }
    switch (answer.reason) {
      case 'lease_unavailable':
      case 'operation_in_use':
        return { status: 'again' }
      case 'configuration_unavailable':
        return { status: 'no_configuration' }
      case 'document_unavailable':
        return refused('file_unavailable')
      case 'document_beyond_limit':
        return refused('workspace_too_large')
      case 'unreadable':
        return refused('workspace_unavailable')
      default:
        return refused(answer.reason)
    }
  }

  private leases(workspace: LanguageWorkspace, configuration: string | null): Held {
    const key = JSON.stringify([workspace, configuration])
    const target = { workspace, configuration }
    const held = this.held.get(key) ?? {
      now: new LanguageLease(this.host, target, []),
      before: new LanguageLease(this.host, target, [...this.before.values()]),
      beforeRevision: this.beforeRevision
    }
    if (held.beforeRevision !== this.beforeRevision) {
      held.before.update([...this.before.values()])
      held.beforeRevision = this.beforeRevision
    }
    // Reinserted, so the first key is always the one unused for longest.
    this.held.delete(key)
    this.held.set(key, held)
    for (const oldest of this.held.keys()) {
      if (this.held.size <= CONFIGURATIONS_HELD) {
        break
      }
      this.release(oldest)
    }
    return held
  }

  private release(key: string): void {
    const held = this.held.get(key)
    this.held.delete(key)
    held?.now.release()
    held?.before.release()
  }

  private noteEdited(relativePath: string, given: string): void {
    this.edited.delete(relativePath)
    this.edited.set(relativePath, given)
    for (const oldest of this.edited.keys()) {
      if (this.edited.size <= EDITED_FILES_KNOWN) {
        break
      }
      this.edited.delete(oldest)
    }
  }

  private workspace() {
    return standingLanguageWorkspace(this.host.workspaces, this.workspaceId)
  }
}
