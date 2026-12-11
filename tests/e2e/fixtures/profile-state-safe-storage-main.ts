import { app } from 'electron'
import { strict as assert } from 'node:assert'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ElectronAppEnvironment } from '../../../src/main/host/electron-app-environment'
import { ElectronSecretStore } from '../../../src/main/host/electron-secret-store'
import { runProfileStateBackup } from '../../../src/main/persistence/profile-state/profile-state-backup-worker'
import { openProfileStateDatabaseReadOnly } from '../../../src/main/persistence/profile-state/profile-state-database'
import {
  readProfileStateSnapshot,
  type ProfileStateSnapshot
} from '../../../src/main/persistence/profile-state/profile-state-documents'
import { profileStateJsonExportPath } from '../../../src/main/persistence/profile-state/legacy-json/profile-state-export-path'
import { createLiveProfileStateStore } from '../../../src/main/persistence/profile-state/profile-state-live-store-factory'
import {
  createProfileStateStore,
  type ProfileStateStoreFactoryOptions
} from '../../../src/main/persistence/profile-state/profile-state-store-factory'
import { applyBackgroundActivationPolicy } from '../../../src/main/window/foreground-activation-policy'
import { setAppEnvironment } from '../../../src/shared/app-environment'
import { getDefaultPersistedState } from '../../../src/shared/constants'
import { setSecretStore } from '../../../src/shared/secret-store'
import type { BrowserHistoryEntry } from '../../../src/shared/browser-workspace-types'
import { provider, syncFixtureStore } from './profile-state-safe-storage-provider'

function history(name: string, lastVisitedAt: number): BrowserHistoryEntry {
  const url = `https://${name}.invalid/path`
  return { url, normalizedUrl: url, title: name, lastVisitedAt, visitCount: 1 }
}

const oldImport = {
  ...history('sync-era-import', 1),
  // Large enough for the acknowledged owner's session-delta encoding.
  title: 'Synthetic imported history title. '.repeat(64),
  imported: true
} as const
const newImport = { ...history('async-era-import', 2), imported: true } as const
const recent = history('local-after-second-acknowledgement', 3)

function profilePaths(directory: string): ProfileStateStoreFactoryOptions {
  mkdirSync(directory, { recursive: true })
  return {
    profileId: 'isolated-secret-profile',
    dataFile: join(directory, 'quirky-data.json'),
    databaseFile: join(directory, 'profile-state.db')
  }
}

function readSnapshot(options: ProfileStateStoreFactoryOptions): ProfileStateSnapshot {
  const { db } = openProfileStateDatabaseReadOnly(options.databaseFile, options.profileId)
  try {
    return readProfileStateSnapshot(db)
  } finally {
    db.close()
  }
}

function assertProtectedHistory(
  json: string,
  expectedLocal: BrowserHistoryEntry,
  exactCiphertext?: string
): string {
  const { importedBrowserHistory, browserUrlHistory } = JSON.parse(json).workspaceSession
  assert.ok(typeof importedBrowserHistory === 'string' && importedBrowserHistory.length > 0)
  if (exactCiphertext !== undefined) {
    assert.equal(importedBrowserHistory, exactCiphertext)
  }
  assert.deepEqual(browserUrlHistory, [expectedLocal])
  assert.ok(!json.includes(oldImport.url) && !json.includes(newImport.url))
  return importedBrowserHistory
}

async function run(root: string, workerDirectory: string): Promise<void> {
  await app.whenReady()
  assert.equal(app.getPath('home'), process.env.QUIRKY_E2E_HOME_DIR)
  applyBackgroundActivationPolicy()
  setAppEnvironment(new ElectronAppEnvironment())
  const paths = profilePaths(join(root, 'profile'))
  const workerOptions = {
    workerPath: join(workerDirectory, 'profile-state-writer-worker-entry.js'),
    backupWorkerPath: join(workerDirectory, 'profile-state-backup-worker-entry.js')
  }
  const ciphertext = syncFixtureStore.encryptString(JSON.stringify([oldImport])).toString('base64')
  const initial = getDefaultPersistedState(app.getPath('home'))
  writeFileSync(
    paths.dataFile,
    JSON.stringify({
      ...initial,
      workspaceSession: { ...initial.workspaceSession, importedBrowserHistory: ciphertext }
    })
  )

  provider.mode = 'refused'
  setSecretStore(new ElectronSecretStore())
  const refused = await createLiveProfileStateStore(paths, workerOptions)
  let lastRevision: number
  try {
    assert.equal(refused.migrated, true)
    assert.ok(
      !refused.store.getWorkspaceSession().browserUrlHistory?.some((row) => row.imported)
    )
    lastRevision = readSnapshot(paths).revision
    for (const row of [history('local-after-first-acknowledgement', 2), recent]) {
      refused.store.patchWorkspaceSession({ browserUrlHistory: [row] })
      await refused.store.flushPendingOrThrowAsync()
      const snapshot = readSnapshot(paths)
      assert.ok(snapshot.revision > lastRevision)
      assertProtectedHistory(snapshot.json, row, ciphertext)
      lastRevision = snapshot.revision
    }
  } finally {
    await refused.store.freezeWritesAsync()
  }

  provider.mode = 'unavailable'
  setSecretStore(new ElectronSecretStore())
  const unavailable = await createLiveProfileStateStore(paths, workerOptions)
  try {
    assert.equal(unavailable.migrated, false)
    assert.deepEqual(unavailable.store.getWorkspaceSession().browserUrlHistory, [recent])
    unavailable.store.updateSettings({ terminalFontSize: 18 })
    await unavailable.store.flushPendingOrThrowAsync({ fullCheckpoint: true })
    const snapshot = readSnapshot(paths)
    assert.ok(snapshot.revision > lastRevision)
    assert.equal(JSON.parse(snapshot.json).settings.terminalFontSize, 18)
    assertProtectedHistory(snapshot.json, recent, ciphertext)
    const revision = await unavailable.store.writeLatestProfileStateJsonExportAsync()
    assert.ok(revision !== undefined && revision >= snapshot.revision)
    assertProtectedHistory(
      readFileSync(profileStateJsonExportPath(paths.dataFile, revision), 'utf8'),
      recent,
      ciphertext
    )
  } finally {
    await unavailable.store.freezeWritesAsync()
  }

  provider.mode = 'available'
  setSecretStore(new ElectronSecretStore())
  const reopened = await createLiveProfileStateStore(paths, workerOptions)
  let exported: string
  try {
    assert.equal(reopened.migrated, false)
    assert.deepEqual(reopened.store.getWorkspaceSession().browserUrlHistory, [recent, oldImport])
    reopened.store.patchWorkspaceSession({ browserUrlHistory: [recent, newImport, oldImport] })
    const revision = await reopened.store.writeLatestProfileStateJsonExportAsync()
    assert.ok(revision !== undefined)
    exported = readFileSync(profileStateJsonExportPath(paths.dataFile, revision), 'utf8')
    const sealed = assertProtectedHistory(exported, recent)
    const backupFile = join(root, 'protected-backup.db')
    await runProfileStateBackup(
      { databasePath: paths.databaseFile, profileId: paths.profileId, targetPath: backupFile },
      undefined,
      workerOptions.backupWorkerPath
    )
    const backup = readSnapshot({ ...paths, databaseFile: backupFile })
    assert.equal(backup.revision, revision)
    assertProtectedHistory(backup.json, recent, sealed)
  } finally {
    await reopened.store.freezeWritesAsync()
  }

  setSecretStore(syncFixtureStore)
  const compatibility = profilePaths(join(root, 'compatibility'))
  writeFileSync(compatibility.dataFile, exported)
  const direct = createProfileStateStore(compatibility)
  try {
    assert.deepEqual(direct.store.getWorkspaceSession().browserUrlHistory, [
      recent,
      newImport,
      oldImport
    ])
    const beforeWrite = readSnapshot(compatibility).revision
    direct.store.updateSettings({ terminalFontSize: 19 })
    direct.store.flushOrThrow()
    const { json, revision } = readSnapshot(compatibility)
    assert.ok(revision > beforeWrite)
    assert.equal(JSON.parse(json).settings.terminalFontSize, 19)
    const stored = assertProtectedHistory(json, recent)
    assert.deepEqual(JSON.parse(syncFixtureStore.decryptString(Buffer.from(stored, 'base64'))), [
      newImport,
      oldImport
    ])
  } finally {
    direct.store.freezeWrites()
  }
}

const [, , root, workerDirectory] = process.argv
if (!root || !workerDirectory) {
  throw new Error('Expected an isolated profile root and worker directory')
}
app.setPath('userData', root)
app.disableHardwareAcceleration()
applyBackgroundActivationPolicy()
void run(root, workerDirectory).then(
  () => app.exit(0),
  (error: unknown) => {
    console.error(error)
    app.exit(1)
  }
)
