const FILE_KINDS = {
  'project-path': { file: 'File in any checkout', folder: 'Folder in any checkout' },
  'workspace-path': { file: 'File in one checkout', folder: 'Folder in one checkout' },
  'external-item': { file: 'File outside the project', folder: 'Folder outside the project' }
}
const PATH_KINDS = { 'project-path': 'Project path', 'workspace-path': 'Workspace path' }

export const isFile = ({ source }) => Object.hasOwn(FILE_KINDS, source.kind)

export function fileKind({ source, scope }) {
  const { kind, item } = source
  if (!item) {
    return PATH_KINDS[kind]
  }
  // A plain folder has no checkouts to tell apart.
  if (kind !== 'external-item' && scope?.projectKey.startsWith('folder:')) {
    return { file: 'File', folder: 'Folder' }[item]
  }
  return FILE_KINDS[kind][item]
}
