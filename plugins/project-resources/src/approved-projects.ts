import type { Context } from '@quirky/plugin-sdk'

/** The only parts of the host this plugin uses. */
export type ResourceContext = Pick<Context, 'invocation' | 'profile' | 'projects'>

type ApprovedProject = {
  key: string
  label: string
  group: string | null
  kind: 'project' | 'folder'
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
  const groups = new Map(catalog.groups.map(({ id, name }) => [id, name]))
  const groupOf = (id: string | null | undefined) => (id ? (groups.get(id) ?? null) : null)
  const projects: ApprovedProject[] = [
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
  ]
  return {
    canEdit: caller.kind === 'desktop',
    projects: projects.filter(({ key }) => permitted.has(key))
  }
}
