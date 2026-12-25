import type { Context, ProjectCatalog } from '@quirky/plugin-sdk'

/** The only parts of the host this plugin uses. */
export type ResourceContext = Pick<
  Context,
  | 'invocation'
  | 'profile'
  | 'projects'
  | 'fileReferences'
  | 'captures'
  | 'requests'
  | 'sourceSnapshots'
  | 'projectActivity'
  | 'availability'
> & {
  liveResources: Pick<Context['liveResources'], 'open' | 'subscribe' | 'next' | 'release'>
  resourceViews: Pick<Context['resourceViews'], 'open'>
  sessions: Pick<
    Context['sessions'],
    'agents' | 'launch' | 'receipt' | 'draftLoop' | 'loopStart' | 'inspect'
  >
  workspaceTabs: Context['workspaceTabs']
}

export type ApprovedProject = {
  key: string
  label: string
  group: string | null
  kind: 'project' | 'folder'
}

/** Every scope in the catalog that `permitted` names. */
export function describeScopes(
  catalog: ProjectCatalog,
  permitted: ReadonlySet<string>
): ApprovedProject[] {
  const groups = new Map(catalog.groups.map(({ id, name }) => [id, name]))
  const groupOf = (id: string | null | undefined) => (id ? (groups.get(id) ?? null) : null)
  return [
    ...catalog.projects.map(({ id, displayName, sourceRepoIds }): ApprovedProject => {
      const repo = catalog.repos.find((entry) => sourceRepoIds.includes(entry.id))
      return {
        key: `project:${id}`,
        label: displayName,
        group: groupOf(repo?.projectGroupId),
        kind: 'project'
      }
    }),
    ...catalog.folders.map(({ id, name, projectGroupId }): ApprovedProject => ({
      key: `folder:${id}`,
      label: name,
      group: groupOf(projectGroupId),
      kind: 'folder'
    })),
    ...catalog.detached.map((key): ApprovedProject => ({
      key,
      label: key,
      group: null,
      kind: key.startsWith('folder:') ? 'folder' : 'project'
    }))
  ].filter(({ key }) => permitted.has(key))
}

export async function listApprovedProjects(
  context: ResourceContext
): Promise<{ canEdit: boolean; projects: ApprovedProject[] }> {
  const caller = context.invocation
  if (!caller || (caller.kind !== 'desktop' && caller.kind !== 'paired-device')) {
    throw new Error('scope_denied')
  }
  const catalog = await context.projects.catalog()
  const permitted = new Set(catalog.approved.filter((key) => caller.projectKeys.includes(key)))
  return {
    canEdit: caller.kind === 'desktop',
    projects: describeScopes(catalog, permitted)
  }
}
