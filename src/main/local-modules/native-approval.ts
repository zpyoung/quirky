import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron'

const DISPLAYED_MODULE_LIMIT = 12

type SourceApproval = {
  instance: string
  profileDirectory: string
  root: string
  selection: string
  ids: readonly string[]
  impacted: readonly string[]
}

export async function approveLocalModuleSource(
  owner: BrowserWindow | null,
  { instance, profileDirectory, root, selection, ids, impacted }: SourceApproval
): Promise<boolean> {
  const matches = ids.slice(0, DISPLAYED_MODULE_LIMIT)
  if (ids.length > matches.length) {
    matches.push(`… and ${ids.length - matches.length} more`)
  }
  const options: MessageBoxOptions = {
    type: 'warning',
    title: 'Approve Local Module Source',
    message: 'Allow this source to run trusted Quirky code?',
    detail: [
      `Instance: ${instance}`,
      `Profile: ${profileDirectory}`,
      `Root: ${root}`,
      `Selection: ${selection}`,
      '',
      `Matching modules (${ids.length}):`,
      ...matches,
      `Affected importers: ${impacted.length}`,
      '',
      'Anyone who can write matching files, including files created later, can run trusted application code with access to your data. Only approve a folder you trust. Approval ends when this app exits.'
    ].join('\n'),
    buttons: ['Cancel', 'Approve Source'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  }
  const { response } = owner
    ? await dialog.showMessageBox(owner, options)
    : await dialog.showMessageBox(options)
  return response === 1
}
