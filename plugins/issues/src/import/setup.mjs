import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import {
  digest,
  initialize,
  publish,
  receipt,
  transaction,
  version,
  withSetupLease
} from '../profile.mjs'
import { adoptLateRecords } from './late-records.mjs'
import { clearFailure, recordFailure } from './refusal.mjs'
import { fingerprint, withSnapshot, yamlFiles } from './snapshot.mjs'
import { sealedChecksum } from './validation.mjs'
import { stage } from './stage.mjs'

const migration = 'native-to-plugin-v1'
const defaultQuota = 4 * 1024 ** 3
// Stays under the host's ten minute limit for the whole run.
const leasePatience = 9 * 60_000

export function storageDirectory(profile) {
  return join(profile, 'plugin-data', 'quirky.issues')
}

function checkStage(db, report) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='setup'").get()) {
    return null
  }
  const row = db.prepare('SELECT receipt FROM setup WHERE singleton=1').get()
  if (!row) {
    return null
  }
  const sealed = JSON.parse(row.receipt)
  const { seal, ...metadata } = sealed
  if (
    sealed.profile !== report.profile ||
    sealed.approval !== report.approval ||
    sealed.sourceVersion !== report.sourceVersion ||
    db.prepare('PRAGMA user_version').get().user_version !== version ||
    seal !== sealedChecksum(db, metadata) ||
    sealed.fingerprint !== report.fingerprint ||
    sealed.targetVersion !== version ||
    sealed.migration !== migration ||
    db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok'
  ) {
    throw new Error('Staged generation does not match')
  }
  return sealed
}

function verifyPublication(path, report, result, quota) {
  const file = lstatSync(path)
  if (!file.isFile() || file.nlink !== 1 || file.size > quota) {
    throw new Error('Invalid staged file')
  }
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF; BEGIN')
    // Publication links just the main file. Never accept a seal that depends on
    // another writer's WAL or a generation changed while we verified the backup.
    if (
      db.prepare('PRAGMA journal_mode').get().journal_mode !== 'delete' ||
      checkStage(db, report)?.seal !== result.seal
    ) {
      throw new Error('Staged generation does not match')
    }
  } finally {
    db.close()
  }
}

function createEmpty(path, profile, declined) {
  const db = new DatabaseSync(path)
  try {
    const result = {
      profile,
      migration: 'empty',
      targetVersion: version,
      completedAt: Date.now(),
      // an owner who chose to start empty declined the old records, later ones included
      ...(declined ? { declined } : {})
    }
    transaction(db, () => {
      initialize(db)
      db.prepare('INSERT INTO setup VALUES (1,?)').run(JSON.stringify(result))
    })
    return result
  } finally {
    db.close()
  }
}

// Only a source that was never there may start empty, which permanently declines import.
function hasLegacyTracker(profile) {
  const source = join(profile, 'issues')
  const root = lstatSync(source, { throwIfNoEntry: false })
  if (!root) {
    return false
  }
  if (!root.isDirectory()) {
    throw new Error('Invalid source')
  }
  const names = readdirSync(source)
  if (names.includes('issues.db')) {
    return true
  }
  if (names.some((name) => name.startsWith('issues.db')) || yamlFiles(source).files.length) {
    throw new Error('Source database missing')
  }
  return false
}

async function waitForLease(directory, work, patience) {
  const deadline = Date.now() + patience
  for (;;) {
    let entered = false
    try {
      return await withSetupLease(directory, () => {
        entered = true
        return work()
      })
    } catch (error) {
      if (entered || error.errcode !== 5 || Date.now() >= deadline) {
        throw error
      }
      await delay(100)
    }
  }
}

export async function setup({
  profile,
  action = 'preview',
  approval,
  quota = defaultQuota,
  mappedKeys = new Set(),
  progress = () => {}
}) {
  if (!Number.isSafeInteger(quota) || quota <= 0) {
    throw new Error('Invalid quota')
  }
  const owner = realpathSync(profile)
  const profileId = digest(owner)
  const directory = storageDirectory(owner)
  const parent = join(owner, 'plugin-data')
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  if (!lstatSync(parent).isDirectory()) {
    throw new Error('Invalid destination')
  }
  const pending = join(directory, '.staging.db')

  async function perform(action, approval, automatic = false) {
    const current = receipt(directory)
    if (current) {
      if (
        action === 'status' ||
        (action === 'apply' && current.migration === migration && current.approval === approval) ||
        (action === 'empty' && current.migration === 'empty')
      ) {
        return current
      }
      throw new Error('Destination already active')
    }
    if (action === 'status') {
      return { profile: profileId, staged: existsSync(pending) }
    }
    if (action === 'discard') {
      for (const suffix of ['', '-journal', '-wal', '-shm']) {
        rmSync(pending + suffix, { force: true })
      }
      return { profile: profileId, staged: false }
    }
    const scratch = mkdtempSync(join(directory, '.inspection-'))
    try {
      if (action === 'empty') {
        if (existsSync(pending)) {
          throw new Error('Discard staging first')
        }
        const path = join(scratch, 'empty.db')
        const result = createEmpty(path, profileId, !automatic)
        publish(directory, path)
        return result
      }
      if (!['preview', 'apply'].includes(action)) {
        throw new Error('Unknown action')
      }
      return await withSnapshot(owner, scratch, quota, async (snapshot) => {
        const report = {
          profile: profileId,
          migration,
          sourceVersion: snapshot.version,
          targetVersion: version,
          fingerprint: snapshot.id,
          approval: digest(JSON.stringify([migration, profileId, snapshot.id]))
        }
        if (action === 'apply' && report.approval !== approval) {
          throw new Error('Review this snapshot before importing')
        }
        progress({ phase: 'snapshot' })
        const path = action === 'preview' ? join(scratch, 'preview.db') : pending
        if (existsSync(path) && (!lstatSync(path).isFile() || statSync(path).nlink !== 1)) {
          throw new Error('Invalid staged file')
        }
        const db = new DatabaseSync(path)
        let result
        try {
          db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL')
          result = checkStage(db, report) ?? stage(snapshot, db, report, progress, mappedKeys)
        } finally {
          db.close()
        }
        if (statSync(path).size > quota) {
          throw new Error('Exceeded quota')
        }
        progress({ phase: 'sealed' })
        if (action === 'preview') {
          snapshot.checkSource()
          return { ...result, completedAt: null }
        }
        const archive = join(directory, `backup-${snapshot.id}`)
        if (!existsSync(archive)) {
          renameSync(snapshot.root, archive)
        }
        progress({ phase: 'backup' })
        if ((await fingerprint(archive, yamlFiles(archive).files)) !== snapshot.id) {
          throw new Error('Backup mismatch')
        }
        verifyPublication(path, report, result, quota)
        snapshot.checkSource()
        publish(directory, path)
        progress({ phase: 'published' })
        return result
      })
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }

  async function importOnce() {
    const current = receipt(directory)
    if (current) {
      const late = current.declined ? null : adoptLateRecords(owner, directory)
      if (late && Object.values(late).some(Boolean)) {
        console.error(JSON.stringify({ lateImport: late }))
      }
      return current
    }
    const names = readdirSync(directory)
    for (const name of names.filter((entry) => entry.startsWith('.inspection-'))) {
      rmSync(join(directory, name), { recursive: true, force: true })
    }
    if (!hasLegacyTracker(owner)) {
      if (existsSync(pending) || names.some((name) => name.startsWith('backup-'))) {
        throw new Error('Source missing after an import attempt')
      }
      return perform('empty', undefined, true)
    }
    const preview = await perform('preview')
    try {
      return await perform('apply', preview.approval)
    } catch (error) {
      if (!existsSync(pending)) {
        throw error
      }
      // Staging is inert, so one rebuild covers a changed snapshot or an unusable leftover.
      await perform('discard')
      return perform('apply', preview.approval)
    }
  }

  async function importReportingFailure() {
    try {
      const result = await importOnce()
      clearFailure(directory)
      return result
    } catch (error) {
      recordFailure(directory, error)
      throw error
    }
  }

  return action === 'auto'
    ? waitForLease(directory, importReportingFailure, leasePatience)
    : withSetupLease(directory, () => perform(action, approval))
}
