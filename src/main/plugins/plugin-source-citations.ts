import {
  sourceCiteParams,
  sourceCiteResult,
  sourceOpenCitedParams,
  sourceOpenCitedResult,
  type CheckedCitation,
  type CitedLines,
  type SourceCiteResult,
  type SourceOpenCitedResult
} from '../../shared/plugins/source-citations'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { FileReferencesPort } from './plugin-file-references'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'
import { ProjectSourceAccess } from './plugin-project-source-access'
import type { ResolvedSnapshotWorkspace } from './plugin-source-snapshots'
import { checkCitation, type CitedPlace } from './source-citation-check'

const CHECK_DEADLINE_MS = 10_000
const CITATIONS_AT_ONCE = 4

export type SourceCitationMethod = 'fileReferences.cite' | 'fileReferences.openCited'

type Deps = { fileReferences?: FileReferencesPort; projectGrants?: ProjectGrantsSource }
type Found = {
  result: CheckedCitation
  at?: CitedPlace & { workspace: NonNullable<ResolvedSnapshotWorkspace> }
}

type AnswerBy = { signal: AbortSignal; deadline: number }
const answerBy = (milliseconds: number): AnswerBy => ({
  signal: AbortSignal.timeout(milliseconds),
  deadline: Date.now() + milliseconds
})

const worktreeIdOf = (workspaceId: string) => workspaceId.replace(/^worktree:/, '')

/** Turns cited lines into sealed references, and opens those lines later or says what became of them. */
export class PluginSourceCitations {
  private readonly access: ProjectSourceAccess

  constructor(
    catalog: (() => Promise<ProjectIdentities>) | undefined,
    private readonly deps: Deps = {}
  ) {
    this.access = new ProjectSourceAccess('fileReferences', catalog, deps.projectGrants)
  }

  async dispatch(
    plugin: ValidDiscoveredPlugin,
    method: SourceCitationMethod,
    input: unknown,
    check: () => void
  ) {
    const { fileReferences: port } = this.deps
    if (!port || plugin.manifest.requires?.['fileReferences.source'] !== 1) {
      throw new Error('unsupported_contract')
    }
    return method === 'fileReferences.cite'
      ? sourceCiteResult.parse(await this.cite(plugin, input, port, check))
      : sourceOpenCitedResult.parse(await this.open(plugin, input, port, check))
  }

  private async cite(
    plugin: ValidDiscoveredPlugin,
    input: unknown,
    port: FileReferencesPort,
    check: () => void
  ): Promise<SourceCiteResult> {
    const { projectKey, citations } = sourceCiteParams.parse(input)
    const owner = { pluginKey: plugin.pluginKey, projectKey }
    const granted = await this.access.workspaceIds(plugin, projectKey, check)
    const by = answerBy(CHECK_DEADLINE_MS)
    const results: SourceCiteResult['results'] = []
    for (let from = 0; from < citations.length; from += CITATIONS_AT_ONCE) {
      const batch = citations.slice(from, from + CITATIONS_AT_ONCE)
      const found = await Promise.all(
        batch.map(async (citation) => {
          const { result, at } = await this.find(citation, granted, port, by)
          const sealed =
            at && (await port.citations.issue(owner, { citation, linesDigest: at.linesDigest }))
          return { ...result, ...(sealed ? { reference: sealed } : {}) }
        })
      )
      results.push(...found)
    }
    await this.access.workspaceIds(plugin, projectKey, check)
    return { results }
  }

  private async open(
    plugin: ValidDiscoveredPlugin,
    input: unknown,
    port: FileReferencesPort,
    check: () => void
  ): Promise<SourceOpenCitedResult> {
    const { projectKey, reference } = sourceOpenCitedParams.parse(input)
    const granted = await this.access.workspaceIds(plugin, projectKey, check)
    const { desktop } = port
    if (!desktop) {
      return { opened: false, result: { state: 'unsupported' } }
    }
    const sealed = await port.citations.resolve(
      { pluginKey: plugin.pluginKey, projectKey },
      reference
    )
    if (!sealed) {
      return { opened: false, result: { state: 'missing' } }
    }
    const { citation, linesDigest } = sealed
    const by = answerBy(CHECK_DEADLINE_MS)
    const { result, at } = await this.find(citation, granted, port, by, linesDigest)
    if (
      !(await this.access.workspaceIds(plugin, projectKey, check)).includes(citation.workspaceId)
    ) {
      return { opened: false, result: { state: 'missing', reason: 'workspace' } }
    }
    if (!at) {
      return { opened: false, result }
    }
    const { workspaceId, path, lines, diff } = citation
    try {
      if (at.diff) {
        desktop.openDiff({
          worktreeId: worktreeIdOf(workspaceId),
          worktreePath: at.workspace.path,
          path,
          diff: at.diff,
          side: diff?.side ?? 'modified',
          line: lines.start
        })
      } else {
        await desktop.openFile(workspaceId, path, lines.start)
      }
    } catch {
      // The error names the file's absolute path, so none of it goes back.
      return { opened: false, result }
    }
    return { opened: true, result }
  }

  /** A disk, repository or host of a workspace that doesn't answer in time counts as offline. */
  private async find(
    citation: CitedLines,
    granted: readonly string[],
    port: FileReferencesPort,
    { signal, deadline }: AnswerBy,
    linesDigest?: string
  ): Promise<Found> {
    if (!granted.includes(citation.workspaceId)) {
      return { result: { state: 'missing', reason: 'workspace' } }
    }
    const search = async (): Promise<{
      workspace: NonNullable<ResolvedSnapshotWorkspace>
      place: Awaited<ReturnType<typeof checkCitation>>
    } | null> => {
      const workspace = await port.resolveWorkspace(citation.workspaceId)
      return workspace
        ? { workspace, place: await checkCitation(citation, workspace, signal, linesDigest) }
        : null
    }
    const found = await withTimeout(search(), deadline - Date.now(), null)
    if (found === null) {
      return { result: { state: 'offline' } }
    }
    const { workspace, place } = found
    return 'refusal' in place
      ? { result: place.refusal }
      : { result: { state: 'available' }, at: { ...place, workspace } }
  }
}
