import type { Context } from '@quirky/plugin-sdk'

/** The projects and folders that the panel's caller may see, approved ones without a listing included. */
export async function readPanelProjects(context: Context) {
  const caller = context.invocation
  if (!caller) {
    throw new Error('scope_denied')
  }
  const catalog = await context.projects.catalog()
  const allowed = new Set(caller.projectKeys)
  const entries = [
    ...catalog.projects
      .filter((p) => allowed.has(`project:${p.id}`))
      .map((p) => ({ key: `project:${p.id}`, label: p.displayName, kind: 'project' })),
    ...catalog.folders
      .filter((f) => allowed.has(`folder:${f.id}`))
      .map((f) => ({ key: `folder:${f.id}`, label: f.name, kind: 'folder' }))
  ]
  const listed = new Set(entries.map((entry) => entry.key))
  for (const key of catalog.approved) {
    if (allowed.has(key) && !listed.has(key)) {
      entries.push({ key, label: key, kind: key.startsWith('folder:') ? 'folder' : 'project' })
    }
  }
  return { projects: entries }
}
