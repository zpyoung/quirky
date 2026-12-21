export function remapFolderKeys<
  T extends { childWorkspaceKey: string; parentWorkspaceKey: string }
>(lineage: T, folderIds: Record<string, string>): T | null {
  const remap = (key: string): string | null => {
    if (!key.startsWith('folder:')) {
      return key
    }
    const mapped = folderIds[key.slice('folder:'.length)]
    return mapped === undefined ? null : `folder:${mapped}`
  }
  const child = remap(lineage.childWorkspaceKey)
  const parent = remap(lineage.parentWorkspaceKey)
  if (child === null || parent === null) {
    return null
  }
  const childKey: T['childWorkspaceKey'] = child
  const parentKey: T['parentWorkspaceKey'] = parent
  return { ...lineage, childWorkspaceKey: childKey, parentWorkspaceKey: parentKey }
}
