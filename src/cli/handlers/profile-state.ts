import { z } from 'zod'
import type { CommandHandler } from '../dispatch'
import { printResult } from '../format'
import { rejectRemoteSelectionFlags } from '../remote-selection-flag-rejection'
import {
  getDefaultUserDataPath,
  RuntimeClientError,
  type RuntimeClient,
  type RuntimeRpcSuccess
} from '../runtime-client'
import {
  getProfileStateExports,
  runOfflineProfileStateRecovery
} from '../../main/persistence/profile-state/profile-state-recovery-command'
import { acquireProfileStateMaintenance } from '../../main/persistence/profile-state/profile-state-access'
import {
  isProfileStateRecoveryCommandError,
  type ProfileStateExportsResult,
  type ProfileStateRollbackResult,
  type ProfileStateOfflineResult,
  type ProfileStateOfflineSelector
} from '../../shared/profile-state-recovery-command'
import {
  canLaunchProfileStateRecovery,
  launchProfileStateRecovery
} from '../runtime/profile-state-recovery-launch'

function localSuccess<TResult>(result: TResult): RuntimeRpcSuccess<TResult> {
  return {
    id: 'local',
    ok: true,
    result,
    _meta: { runtimeId: 'local' }
  }
}

function formatExports(result: ProfileStateExportsResult): string {
  return [
    `profileId: ${result.profileId}`,
    `dataFile: ${result.dataFile}`,
    `databaseFile: ${result.databaseFile}`,
    'JSON exports:',
    ...(result.exportPaths.length > 0 ? result.exportPaths : ['(none)']),
    'SQLite backups:',
    ...(result.backups.length > 0
      ? result.backups.map((backup) => `${backup.id}: ${backup.path}`)
      : ['(none)'])
  ].join('\n')
}

function formatRollback(result: ProfileStateRollbackResult): string {
  return [
    `profileId: ${result.profileId}`,
    result.revision === null ? 'source: current JSON' : `revision: ${result.revision}`,
    ...(result.storage === 'sqlite' && result.backupId === undefined
      ? ['source: current SQLite']
      : []),
    `storage: ${result.storage}`,
    `restored: ${result.restoredPath}`,
    ...(result.repairedSections ?? []).map((section) => formatRepairedSection(section)),
    `quarantine: ${result.quarantineDirectory}`,
    `removedDatabaseFiles: ${result.removedDatabaseFiles.length}`
  ].join('\n')
}

function formatRepairedSection(
  {
    domain,
    backupId,
    backupCreatedAtMs
  }: NonNullable<ProfileStateRollbackResult['repairedSections']>[number],
  verb = 'repaired'
): string {
  if (backupId === null) {
    return `${verb} ${domain}: no readable backup, starts empty`
  }
  const savedAt =
    backupCreatedAtMs === undefined ? '' : ` saved ${new Date(backupCreatedAtMs).toLocaleString()}`
  return `${verb} ${domain}: from backup ${backupId}${savedAt}`
}

function formatOfflineRecovery(result: ProfileStateOfflineResult): string {
  if (!('kind' in result)) {
    return formatRollback(result)
  }
  if (result.kind === 'divergence-export') {
    return [
      `profileId: ${result.profileId}`,
      `Diverged rows: ${result.path}`,
      `quarantine: ${result.quarantineDirectory}`,
      'The active profile was not changed.'
    ].join('\n')
  }
  return [
    `profileId: ${result.profileId}`,
    `revision: ${result.revision}`,
    ...result.sections.map((section) => formatRepairedSection(section, 'would repair')),
    'Nothing was changed. Re-run with --yes to apply repair to this profile.'
  ].join('\n')
}

function rejectProfileStateRemoteSelection(flags: ReadonlyMap<string, string | boolean>): void {
  rejectRemoteSelectionFlags(
    flags,
    'profile-state recovery; it operates on profiles on this machine.'
  )
}

async function requireStoppedRuntime(client: RuntimeClient): Promise<void> {
  const status = await client.getCliStatus()
  if (status.result.runtime.reachable || status.result.app.running) {
    throw new RuntimeClientError(
      'runtime_error',
      'Stop Quirky before profile-state rollback or divergence export so no process can write the SQLite database.'
    )
  }
}

function parseRevision(flags: Map<string, string | boolean>): number {
  const rawRevision = flags.get('revision')
  if (typeof rawRevision !== 'string' || rawRevision.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Profile-state rollback requires --revision.')
  }
  const revision = Number(rawRevision)
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Invalid profile-state revision: ${rawRevision}`
    )
  }
  return revision
}

export const PROFILE_STATE_HANDLERS: Record<string, CommandHandler> = {
  'profile state exports': async ({ client, flags, json }) => {
    rejectProfileStateRemoteSelection(flags)
    const profileId = parseProfileId(flags)
    if (flags.has('diverged')) {
      if (flags.get('diverged') !== true) {
        throw new RuntimeClientError('invalid_argument', '--diverged does not take a value.')
      }
      const result = await runRecovery(client, { kind: 'divergence-export' }, profileId)
      printResult(localSuccess(result), json, formatOfflineRecovery)
      return
    }
    const result = translateRecoveryError(() =>
      getProfileStateExports(getDefaultUserDataPath(), profileId)
    )
    printResult(localSuccess(result), json, formatExports)
  },
  'profile state rollback': async ({ client, flags, json }) => {
    rejectProfileStateRemoteSelection(flags)
    const result = await runRecovery(client, parseSelector(flags), parseProfileId(flags))
    printResult(localSuccess(result), json, formatOfflineRecovery)
  }
}

async function runRecovery(
  client: RuntimeClient,
  selector: ProfileStateOfflineSelector,
  profileId?: string
): Promise<ProfileStateOfflineResult> {
  const userDataPath = getDefaultUserDataPath()
  if (canLaunchProfileStateRecovery()) {
    await requireStoppedRuntime(client)
    return launchProfileStateRecovery({
      userDataPath,
      selector,
      ...(profileId ? { profileId } : {})
    })
  }
  const maintenance = acquireProfileStateMaintenance(userDataPath)
  try {
    await requireStoppedRuntime(client)
    return translateRecoveryError(() =>
      runOfflineProfileStateRecovery(userDataPath, selector, maintenance, profileId)
    )
  } finally {
    maintenance.release()
  }
}

function parseSelector(flags: Map<string, string | boolean>): ProfileStateOfflineSelector {
  const selectors = [
    'repair',
    'revision',
    'backup',
    'current-json',
    'current-sqlite',
    'latest-json'
  ] as const
  if (selectors.filter((flag) => flags.has(flag)).length !== 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Select exactly one of --repair, --revision, --backup, --current-json, --current-sqlite, or --latest-json.'
    )
  }
  const yes = flags.get('yes')
  if (flags.has('yes') && (!flags.has('repair') || yes !== true)) {
    throw new RuntimeClientError('invalid_argument', '--yes is only accepted with --repair.')
  }
  for (const kind of ['repair', 'current-json', 'current-sqlite', 'latest-json'] as const) {
    if (flags.has(kind)) {
      if (flags.get(kind) !== true) {
        throw new RuntimeClientError('invalid_argument', `--${kind} does not take a value.`)
      }
      return { kind: kind === 'repair' && yes !== true ? 'repair-preview' : kind }
    }
  }
  if (!flags.has('backup')) {
    return { kind: 'json', revision: parseRevision(flags) }
  }
  const backupId = flags.get('backup')
  if (typeof backupId !== 'string' || backupId.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Profile-state rollback requires --backup.')
  }
  return { kind: 'sqlite', backupId }
}

function translateRecoveryError<T>(operation: () => T): T {
  try {
    return operation()
  } catch (error) {
    if (isProfileStateRecoveryCommandError(error)) {
      throw new RuntimeClientError(error.code, error.message)
    }
    throw error
  }
}

function parseProfileId(flags: ReadonlyMap<string, string | boolean>): string | undefined {
  if (!flags.has('profile-id')) {
    return undefined
  }
  const parsed = z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
    .safeParse(flags.get('profile-id'))
  if (!parsed.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Select a valid profile with --profile-id <id>.'
    )
  }
  return parsed.data
}
