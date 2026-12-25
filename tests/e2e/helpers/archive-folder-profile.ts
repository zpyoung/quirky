import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { prepareIssueArchive } from './issues-pilot'

/** A profile whose one workspace is the folder `folder:archive`, holding the issue ARC-41. */
export async function prepareArchiveFolderProfile(
  directory: string,
  buildPlugins: (base: string) => Promise<string[]>,
  settings: Record<string, unknown> = {}
): Promise<void> {
  await prepareIssueArchive(directory, 'history')
  const base = join(directory, 'authors')
  const folderPath = join(directory, 'archive')
  await mkdir(base)
  await mkdir(folderPath)
  const file = join(directory, 'quirky-data.json')
  const profile = JSON.parse(await readFile(file, 'utf8'))
  profile.projectGroups = [
    {
      id: 'root',
      name: 'History',
      parentPath: directory,
      parentGroupId: null,
      createdFrom: 'folder-scan',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 1,
      updatedAt: 1
    }
  ]
  profile.folderWorkspaces = [
    {
      id: 'archive',
      projectGroupId: 'root',
      name: 'Archive',
      folderPath,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    }
  ]
  profile.settings = {
    ...profile.settings,
    ...settings,
    pluginSystemEnabled: true,
    devPluginPaths: await buildPlugins(base)
  }
  await writeFile(file, JSON.stringify(profile))
}
