import { translate } from '@/i18n/i18n'
import type { ManagedRuntimeInstallState } from '../../../../shared/managed-runtime-install'
import type { ManagedRuntimeInstallSnapshot } from '@/runtime/managed-runtime-install-status'

export type ManagedRuntimeInstallAction =
  | { kind: 'install'; label: string }
  | { kind: 'cancel'; label: string; operationId: string }

export type ManagedRuntimeInstallView = {
  status: string | null
  spokenStatus: string | null
  /** Percent downloaded, while a download of known size runs. */
  progress: number | null
  /** Why the last operation or status read failed. */
  error: string | null
  action: ManagedRuntimeInstallAction | null
  /** Update or Reinstall for a copy on disk, offered in the row's menu beside Remove. */
  menuAction: ManagedRuntimeInstallAction | null
  /** The action is the first step to using the agent, so Settings draws it as a button. */
  prominent: boolean
  /** Settings may offer to delete the copy Quirky installed: one is there and nothing runs. */
  removable: boolean
  /** An active step without a measurable percentage. */
  busy: boolean
  /** Said after the actions, such as what Install downloads. */
  note: string | null
}

export const megabytes = (bytes: number): string => (bytes / 1_000_000).toFixed(1)

const EMPTY: ManagedRuntimeInstallView = {
  status: null,
  spokenStatus: null,
  progress: null,
  error: null,
  action: null,
  menuAction: null,
  prominent: false,
  removable: false,
  busy: false,
  note: null
}

function runningView(
  operation: NonNullable<ManagedRuntimeInstallState['operation']>,
  agent: string,
  cancelling: boolean
): ManagedRuntimeInstallView | null {
  const { phase, downloadedBytes: done, totalBytes: total } = operation
  if (phase === 'removing') {
    const status = translate('components.managed-runtime.removing', 'Removing…')
    return { ...EMPTY, status, busy: true }
  }
  if (phase !== 'downloading' && phase !== 'extracting' && phase !== 'verifying') {
    return null
  }
  const size = phase === 'downloading' && total !== null && total > 0 ? total : null
  let status: string
  let spokenStatus: string | null = null
  if (cancelling) {
    status = translate('components.managed-runtime.cancelling', 'Cancelling…')
  } else if (phase === 'extracting') {
    status = translate('components.managed-runtime.extractingShort', 'Unpacking…')
    spokenStatus = translate('components.managed-runtime.extracting', 'Unpacking {{agent}}…', {
      agent
    })
  } else if (phase === 'verifying') {
    status = translate('components.managed-runtime.verifying', 'Verifying…')
    spokenStatus = translate('components.managed-runtime.checkingDetail', 'Verifying {{agent}}…', {
      agent
    })
  } else if (size === null) {
    status = translate('components.managed-runtime.downloading', 'Downloading {{done}} MB.', {
      done: megabytes(done)
    })
  } else {
    status = translate(
      'components.managed-runtime.downloadingOf',
      'Downloading {{done}} MB of {{total}} MB.',
      { done: megabytes(done), total: megabytes(size) }
    )
  }
  const label = translate('components.managed-runtime.cancelShort', 'Cancel')
  return {
    ...EMPTY,
    status,
    spokenStatus,
    progress: size === null ? null : Math.min(100, (done / size) * 100),
    busy: size === null,
    action: { kind: 'cancel', label, operationId: operation.id }
  }
}

function settledView(state: ManagedRuntimeInstallState, agent: string): ManagedRuntimeInstallView {
  const { operation } = state
  const failed = operation?.phase === 'failed'
  const error = failed
    ? (operation.error ??
      (operation.kind === 'install'
        ? translate('components.managed-runtime.failedTitle', "Couldn't install {{agent}}", {
            agent
          })
        : translate('components.managed-runtime.failed', 'Installation failed. Try again.')))
    : null
  const view = (
    status: string | null,
    label: string | null,
    note: string | null = null,
    menuLabel: string | null = null
  ): ManagedRuntimeInstallView => ({
    ...EMPTY,
    status,
    error,
    action: label === null ? null : { kind: 'install', label },
    menuAction: menuLabel === null ? null : { kind: 'install', label: menuLabel },
    removable: state.canRemove === true,
    note
  })
  if (state.source === 'external') {
    // Older hosts identify their fallback CLIs by auto-updates, without a precedence field.
    const preferred =
      state.externalTakesPrecedence ??
      (state.updatesAutomatically === true || state.installedVersion !== null)
    return {
      ...view(
        translate('components.managed-runtime.externalShort', 'Uses your own copy'),
        state.available && !preferred
          ? translate('components.managed-runtime.installManaged', "Install Quirky's copy")
          : null
      ),
      spokenStatus: translate('components.managed-runtime.external', 'Uses your own {{agent}}', {
        agent
      }),
      error: preferred && operation?.kind === 'install' ? null : error
    }
  }
  if (state.installedVersion !== null && state.updatesAutomatically) {
    return view(
      translate(
        'components.managed-runtime.installedByQuirky',
        'Installed by Quirky · {{version}}',
        {
          version: state.installedVersion
        }
      ),
      null,
      null,
      state.available
        ? translate('components.managed-runtime.reinstall', 'Reinstall {{agent}}', { agent })
        : null
    )
  }
  if (state.installedVersion !== null && state.fault !== undefined) {
    // a latched runtime failure is repaired by reinstalling, which reverifies the copy
    const repair = translate('components.managed-runtime.repair', 'Repair')
    return {
      ...view(translate('components.managed-runtime.installed', 'Installed'), repair),
      error: error ?? state.fault,
      prominent: true
    }
  }
  if (state.installedVersion !== null) {
    const reinstall = translate('components.managed-runtime.reinstall', 'Reinstall {{agent}}', {
      agent
    })
    // Reinstalling a current copy checks it and repairs what's missing, so it needs the pin.
    const label = !state.installedCurrent
      ? translate('components.managed-runtime.update', 'Update')
      : state.available
        ? reinstall
        : null
    return view(translate('components.managed-runtime.installed', 'Installed'), null, null, label)
  }
  if (!state.available) {
    return view(
      state.unavailableReason ??
        translate(
          'components.managed-runtime.unavailable',
          '{{agent}} is not available on this host.',
          { agent }
        ),
      null
    )
  }
  if (state.damaged) {
    const status = translate(
      'components.managed-runtime.damaged',
      'This copy of {{agent}} is damaged.',
      { agent }
    )
    // The repair is the next step, so it is the row's button rather than a menu item.
    const label = translate('components.managed-runtime.reinstallShort', 'Reinstall')
    return { ...view(status, label), prominent: true }
  }
  const retry = translate('components.managed-runtime.tryAgain', 'Try again')
  if (operation?.kind === 'install' && operation.phase === 'cancelled') {
    return view(translate('components.managed-runtime.cancelled', 'Installation cancelled.'), retry)
  }
  // A failed install says only why, beside Try again.
  if (operation?.kind === 'install' && failed) {
    return view(null, retry)
  }
  // The size says what Install costs.
  const install = translate('components.managed-runtime.installShort', 'Install')
  const size = state.downloadBytes
  return {
    ...view(
      translate('components.managed-runtime.notInstalled', 'Not installed.'),
      install,
      size === undefined
        ? null
        : translate('components.managed-runtime.downloadSize', '{{size}} MB download.', {
            size: Math.ceil(size / 1_000_000)
          })
    ),
    prominent: true
  }
}

/** What an install row says and offers for the host's answer. `cancelling`: this row's Cancel is
 *  still out, so it says so until the host's cancel settles. */
export function managedRuntimeInstallView(
  snapshot: ManagedRuntimeInstallSnapshot,
  agent: string,
  cancelling = false
): ManagedRuntimeInstallView {
  if (snapshot.kind !== 'known') {
    return {
      ...EMPTY,
      error:
        snapshot.kind === 'readFailed'
          ? translate(
              'components.managed-runtime.readFailed',
              'Could not check {{agent}} on this host. Retrying.',
              { agent }
            )
          : null
    }
  }
  const { operation } = snapshot.state
  return (
    (operation ? runningView(operation, agent, cancelling) : null) ??
    settledView(snapshot.state, agent)
  )
}
