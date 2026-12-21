import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron'
import type {
  LocalModuleActivationAction,
  LocalModuleActivationPlan,
  LocalModuleStateRisk
} from '../../shared/local-modules/activation-plan'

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

const ROUTE_TITLES: Record<LocalModuleActivationAction, string> = {
  refresh: 'Refresh in Place',
  remount: 'Apply with Reset',
  'replace-service': 'Replace Service',
  'reload-windows': 'Reload Affected Windows',
  'isolated-build': 'Open Isolated Build',
  blocked: 'Keep Current'
}

const RISK_TEXT: Record<LocalModuleStateRisk, string> = {
  'component-state': 'state inside the listed views',
  'unsaved-draft': 'unsaved drafts the window cannot checkpoint',
  'editor-model': 'open editor models',
  store: 'in-memory app state',
  'persisted-data': 'saved data',
  terminal: 'live terminals in the reloaded windows',
  'agent-session': 'agent sessions in the reloaded windows',
  'browser-contents': 'browser tab contents',
  'worker-request': 'requests in flight to the replaced service',
  'window-document': 'the current page in the reloaded windows'
}

/**
 * Asks for the consent an activation plan needs beyond source trust: resetting state, reloading
 * windows or running more privileged code. Only this native prompt can grant it.
 */
export async function approveLocalModuleActivation(
  owner: BrowserWindow | null,
  instance: string,
  plan: LocalModuleActivationPlan
): Promise<boolean> {
  const groups = plan.groups.filter(({ action }) => action !== 'refresh')
  const risks = [...new Set(groups.flatMap(({ stateAtRisk }) => stateAtRisk))]
  const windows = [...new Set(groups.flatMap((group) => group.windows))]
  const lines = groups
    .slice(0, DISPLAYED_MODULE_LIMIT)
    .flatMap((group) => [
      `• ${group.reason}`,
      ...(group.chain.length > 1 ? [`  via ${group.chain.join(' → ')}`] : [])
    ])
  const options: MessageBoxOptions = {
    type: 'warning',
    title: 'Apply Local Module Change',
    message: `${ROUTE_TITLES[plan.action]}?`,
    detail: [
      `Instance: ${instance}`,
      `Plan: ${plan.id.slice(0, 12)}`,
      '',
      ...lines,
      ...(windows.length ? ['', `Windows: ${windows.join(', ')}`] : []),
      ...(risks.length
        ? ['', 'This can reset:', ...risks.map((risk) => `• ${RISK_TEXT[risk]}`)]
        : []),
      ...(plan.consent.includes('privileged-code')
        ? ['', 'This runs local code with more privilege than an in-place refresh.']
        : []),
      '',
      'Canceling keeps the current version running.'
    ].join('\n'),
    buttons: ['Keep Current', ROUTE_TITLES[plan.action]],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  }
  const { response } = owner
    ? await dialog.showMessageBox(owner, options)
    : await dialog.showMessageBox(options)
  return response === 1
}
