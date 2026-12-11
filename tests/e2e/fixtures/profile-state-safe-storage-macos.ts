import { app, safeStorage } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { ElectronAppEnvironment } from '../../../src/main/host/electron-app-environment'
import { ElectronSecretStore } from '../../../src/main/host/electron-secret-store'
import { runProfileStateBackup } from '../../../src/main/persistence/profile-state/profile-state-backup-worker'
import { openProfileStateDatabaseReadOnly } from '../../../src/main/persistence/profile-state/profile-state-database'
import { readProfileStateSnapshot } from '../../../src/main/persistence/profile-state/profile-state-documents'
import { createLiveProfileStateStore } from '../../../src/main/persistence/profile-state/profile-state-live-store-factory'
import { applyBackgroundActivationPolicy } from '../../../src/main/window/foreground-activation-policy'
import { setAppEnvironment } from '../../../src/shared/app-environment'
import { getDefaultPersistedState } from '../../../src/shared/constants'
import { setSecretStore } from '../../../src/shared/secret-store'
import type { BrowserHistoryEntry } from '../../../src/shared/browser-workspace-types'

class ProbeFailure extends Error {}

function check(condition: unknown, label: string): asserts condition {
  if (!condition) {
    throw new ProbeFailure(label)
  }
}

function history(name: string, lastVisitedAt: number): BrowserHistoryEntry {
  const url = `https://${name}.invalid/path`
  return { url, normalizedUrl: url, title: name, lastVisitedAt, visitCount: 1 }
}

const original: BrowserHistoryEntry = {
  ...history('native-sync-history', 1),
  title: 'Synthetic native history. '.repeat(64),
  imported: true
}
const local = history('acknowledged-local-history', 2)
const later: BrowserHistoryEntry = { ...history('native-async-history', 3), imported: true }
const profileId = 'isolated-native-profile'
const terminalFontSize = 18

function readSnapshot(databaseFile: string) {
  const { db } = openProfileStateDatabaseReadOnly(databaseFile, profileId)
  try {
    return readProfileStateSnapshot(db)
  } finally {
    db.close()
  }
}

function retained(json: string, expectedCiphertext: string, step: string): void {
  const { workspaceSession, settings } = JSON.parse(json)
  check(workspaceSession.importedBrowserHistory === expectedCiphertext, `${step}-ciphertext`)
  check(isDeepStrictEqual(workspaceSession.browserUrlHistory, [local]), `${step}-local-history`)
  check(settings.terminalFontSize === terminalFontSize, `${step}-settings`)
  check(!json.includes(original.url) && !json.includes(original.title), `${step}-plaintext`)
}

async function run(phase: string | undefined): Promise<void> {
  const root = process.env.QUIRKY_E2E_USER_DATA_DIR
  const home = process.env.QUIRKY_E2E_HOME_DIR
  // The audited Chromium provider and Electron's restored sync backend both honor this switch.
  check(
    process.platform === 'darwin' &&
      process.versions.electron === '45.6.1' &&
      app.commandLine.hasSwitch('use-mock-keychain') &&
      root &&
      home &&
      process.env.QUIRKY_BACKGROUND_LAUNCH === '1',
    'native-isolation'
  )
  app.setPath('userData', root)
  app.setPath('sessionData', root)
  app.disableHardwareAcceleration()
  applyBackgroundActivationPolicy()
  await app.whenReady()
  check(app.getPath('home') === home, 'scratch-home')
  setAppEnvironment(new ElectronAppEnvironment())

  const profile = join(root, 'profile')
  mkdirSync(profile, { recursive: true })
  const dataFile = join(profile, 'quirky-data.json')
  const databaseFile = join(profile, 'profile-state.db')
  const originalFile = join(root, 'original-ciphertext')
  const receiptFile = join(root, 'acknowledged-revision')
  const backupFile = join(root, 'profile-backup.db')
  const workerOptions = {
    workerPath: join(root, 'profile-writer.cjs'),
    backupWorkerPath: join(root, 'profile-backup.cjs')
  }
  const store = new ElectronSecretStore()
  setSecretStore(store)
  if (phase === 'seed') {
    check(await store.isEncryptionAvailable(), 'async-provider-not-ready')
    const plaintext = JSON.stringify([original])
    const cipher = safeStorage.encryptString(plaintext)
    check(cipher.toString('ascii', 0, 3) === 'v10', 'legacy-native-format')
    check((await store.decryptString(cipher)) === plaintext, 'sync-to-async-unseal')
    const ciphertext = cipher.toString('base64')
    const initial = getDefaultPersistedState(home)
    writeFileSync(originalFile, ciphertext, { mode: 0o600 })
    writeFileSync(
      dataFile,
      JSON.stringify({
        ...initial,
        workspaceSession: { ...initial.workspaceSession, importedBrowserHistory: ciphertext }
      }),
      { mode: 0o600 }
    )
    return
  }

  check(phase === 'refuse-write' || phase === 'refuse-restart' || phase === 'recover', 'phase')
  const ciphertext = readFileSync(originalFile, 'utf8')
  if (phase === 'recover') {
    const canary = 'disposable async storage canary'
    // Request decryption first, before either availability check can warm the native encryptor.
    const [opened, sealed, available, gap] = await Promise.all([
      store.decryptString(Buffer.from(ciphertext, 'base64')),
      store.encryptString(canary),
      store.isEncryptionAvailable(),
      store.describeProtectionGap()
    ])
    check(opened === JSON.stringify([original]), 'cold-legacy-unseal')
    check(available && gap === null, 'cold-provider-did-not-recover')
    check(!sealed.includes(canary), 'cold-canary-plaintext')
    check((await store.decryptString(sealed)) === canary, 'cold-async-roundtrip')
  } else {
    // A provider-disabled Electron build path must reject the *original* native ciphertext.
    const [refused, available, gap] = await Promise.all([
      store.decryptString(Buffer.from(ciphertext, 'base64')).then(
        () => false,
        () => true
      ),
      store.isEncryptionAvailable(),
      store.describeProtectionGap()
    ])
    check(refused && !available && gap !== null, 'native-provider-did-not-refuse')
  }

  const live = await createLiveProfileStateStore(
    { dataFile, databaseFile, profileId },
    workerOptions
  )
  try {
    if (phase === 'refuse-write') {
      check(live.migrated, 'legacy-migration')
      check(!live.store.getWorkspaceSession().browserUrlHistory?.length, 'refused-history-visible')
      const initialRevision = readSnapshot(databaseFile).revision
      live.store.updateSettings({ terminalFontSize })
      await live.store.flushPendingOrThrowAsync()
      const first = readSnapshot(databaseFile)
      check(first.revision > initialRevision, 'first-write-revision')
      const { settings, workspaceSession } = JSON.parse(first.json)
      check(settings.terminalFontSize === terminalFontSize, 'first-write-settings')
      check(workspaceSession.importedBrowserHistory === ciphertext, 'first-write-ciphertext')
      live.store.patchWorkspaceSession({ browserUrlHistory: [local] })
      await live.store.flushPendingOrThrowAsync({ fullCheckpoint: true })
      const second = readSnapshot(databaseFile)
      check(second.revision > first.revision, 'second-write-revision')
      retained(second.json, ciphertext, 'second-write')
      writeFileSync(receiptFile, String(second.revision), { mode: 0o600 })
      await runProfileStateBackup(
        { databasePath: databaseFile, profileId, targetPath: backupFile },
        undefined,
        workerOptions.backupWorkerPath
      )
      return
    }

    check(!live.migrated, 'unexpected-remigration')
    const revision = Number(readFileSync(receiptFile, 'utf8'))
    const current = readSnapshot(databaseFile)
    const backup = readSnapshot(backupFile)
    check(
      current.revision === revision && backup.revision === revision,
      'acknowledged-revision-lost'
    )
    retained(current.json, ciphertext, 'restarted-database')
    retained(backup.json, ciphertext, 'backup')
    const visible = live.store.getWorkspaceSession().browserUrlHistory
    if (phase === 'refuse-restart') {
      check(isDeepStrictEqual(visible, [local]), 'restart-refused-history-visible')
      return
    }

    check(isDeepStrictEqual(visible, [local, original]), 'original-history-not-exact')
    const { workspaceSession } = JSON.parse(backup.json)
    check(
      (await store.decryptString(
        Buffer.from(workspaceSession.importedBrowserHistory, 'base64')
      )) === JSON.stringify([original]),
      'backup-history-not-exact'
    )
    live.store.patchWorkspaceSession({ browserUrlHistory: [later, local, original] })
    await live.store.flushPendingOrThrowAsync()
    const updated = readSnapshot(databaseFile)
    const saved = JSON.parse(updated.json).workspaceSession
    check(updated.revision > revision, 'recovery-write-revision')
    check(isDeepStrictEqual(saved.browserUrlHistory, [local]), 'recovery-write-local-history')
    check(
      !updated.json.includes(later.url) && !updated.json.includes(original.url),
      'recovery-write-plaintext'
    )
    const unsealed = safeStorage.decryptString(Buffer.from(saved.importedBrowserHistory, 'base64'))
    check(isDeepStrictEqual(JSON.parse(unsealed), [later, original]), 'async-to-sync-unseal')
    check(readSnapshot(backupFile).json === backup.json, 'backup-changed-after-recovery')
  } finally {
    await live.store.freezeWritesAsync()
  }
}

const phase = process.argv.at(-1)
void run(phase).then(
  () => process.stdout.write(`PROFILE_PROBE_OK ${phase}\n`, () => app.exit(0)),
  (error: unknown) => {
    const label = error instanceof ProbeFailure ? error.message : 'unexpected-fixture-error'
    process.stderr.write(`PROFILE_PROBE_FAILURE ${label}\n`, () => app.exit(1))
  }
)
