import {
  WORK_EVIDENCE_LIMITS,
  workEvidenceListParams,
  workEvidenceListResult,
  workEvidenceReadParams,
  workEvidenceReadResult
} from '../../shared/plugins/work-evidence'
import type { WorkEvidenceHead, WorkEvidenceRecord } from '../../packages/plugin-sdk/work-evidence'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { ProjectSourceAccess, type ProjectWorkspaces } from './plugin-project-source-access'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'

export type WorkEvidenceMethod = 'workEvidence.list' | 'workEvidence.read'

export type WorkEvidenceQuery = {
  pluginKey: string
  projectKey: string
  places: ProjectWorkspaces
}

/** Both answer null while this host can't say, as before its chats are loaded. */
export type WorkEvidencePort = {
  /** Every chat of the project in the order of their IDs. */
  list: (query: WorkEvidenceQuery & { holding: readonly string[] }) => Promise<{
    heads: WorkEvidenceHead[]
    withheld: number
    drop: string[]
  } | null>
  /** Null for a chat that isn't the project's, or not any more. */
  read: (
    query: WorkEvidenceQuery & { id: string }
  ) => Promise<{ revision: string; record: WorkEvidenceRecord } | 'gone' | null>
  /** The plugin was turned off, so it can no longer say what it holds. */
  release: (pluginKey: string) => void
}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

/** Lets a plugin read what the host recorded of the work in a project's chats. */
export class PluginWorkEvidence {
  private readonly access: ProjectSourceAccess

  constructor(
    catalog: (() => Promise<ProjectIdentities>) | undefined,
    private readonly deps: {
      workEvidence?: WorkEvidencePort
      projectGrants?: ProjectGrantsSource
    } = {}
  ) {
    this.access = new ProjectSourceAccess('workEvidence', catalog, deps.projectGrants)
  }

  dispatch(
    plugin: ValidDiscoveredPlugin,
    method: WorkEvidenceMethod,
    input: unknown,
    check: () => void
  ) {
    return method === 'workEvidence.list'
      ? this.list(plugin, input, check)
      : this.read(plugin, input, check)
  }

  revokePlugin(pluginKey: string): void {
    this.deps.workEvidence?.release(pluginKey)
  }

  private async list(plugin: ValidDiscoveredPlugin, input: unknown, check: () => void) {
    const { projectKey, holding, cursor } = workEvidenceListParams.parse(input)
    const listed = await this.deps.workEvidence?.list({
      ...(await this.query(plugin, projectKey, check)),
      holding
    })
    await this.query(plugin, projectKey, check)
    if (!listed) {
      return workEvidenceListResult.parse({ state: 'unavailable' })
    }
    const rest = listed.heads.filter(({ id }) => cursor === undefined || id > cursor)
    const page = rest.slice(0, WORK_EVIDENCE_LIMITS.page)
    return workEvidenceListResult.parse({
      state: 'ok',
      records: page,
      withheld: listed.withheld,
      drop: listed.drop,
      cursor: page.length < rest.length ? (page.at(-1)?.id ?? null) : null
    })
  }

  private async read(plugin: ValidDiscoveredPlugin, input: unknown, check: () => void) {
    const { projectKey, ids } = workEvidenceReadParams.parse(input)
    const records: { revision: string; record: WorkEvidenceRecord }[] = []
    const gone: string[] = []
    const rest: string[] = []
    let bytes = 0
    for (const id of new Set(ids)) {
      if (bytes >= WORK_EVIDENCE_LIMITS.bytes) {
        rest.push(id)
        continue
      }
      // Reading a trace takes time, in which a grant can end or a workspace change its project.
      const query = await this.query(plugin, projectKey, check)
      const found = await this.deps.workEvidence?.read({ ...query, id })
      if (!found) {
        return workEvidenceReadResult.parse({ state: 'unavailable' })
      }
      if (found === 'gone') {
        gone.push(id)
        continue
      }
      bytes += jsonBytes(found.record)
      if (records.length > 0 && bytes > WORK_EVIDENCE_LIMITS.bytes) {
        rest.push(id)
      } else {
        records.push(found)
      }
    }
    await this.query(plugin, projectKey, check)
    return workEvidenceReadResult.parse({ state: 'ok', records, gone, rest })
  }

  private async query(
    { pluginKey, ...plugin }: ValidDiscoveredPlugin,
    projectKey: string,
    check: () => void
  ): Promise<WorkEvidenceQuery> {
    const places = await this.access.projectWorkspaces({ pluginKey, ...plugin }, projectKey, check)
    return { pluginKey, projectKey, places }
  }
}
