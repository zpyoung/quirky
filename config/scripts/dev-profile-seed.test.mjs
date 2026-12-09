import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveDevProfileSeedSource, seedDevProfile } from './dev-profile-seed.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function hashTree(dir) {
  const hash = createHash('sha256')
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const file = path.join(entry.parentPath, entry.name)
      hash.update(path.relative(dir, file)).update(readFileSync(file))
    }
  }
  return hash.digest('hex')
}

function createSourceProfile() {
  const root = mkdtempSync(path.join(tmpdir(), 'quirky-seed-source-'))
  roots.push(root)
  const profileDir = path.join(root, 'profiles', 'local-default')
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(
    path.join(root, 'quirky-profile-index.json'),
    JSON.stringify({
      schemaVersion: 1,
      activeProfileId: 'local-default',
      profiles: [{ id: 'local-default' }]
    })
  )
  writeFileSync(path.join(root, 'SingletonLock'), 'locked')
  mkdirSync(path.join(root, 'Code Cache'))
  writeFileSync(path.join(root, 'Code Cache', 'blob'), 'cache')
  const db = new DatabaseSync(path.join(profileDir, 'profile-state.db'))
  db.exec(
    'CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT NOT NULL, domain_version INTEGER, revision INTEGER, updated_at INTEGER, content_hash TEXT)'
  )
  const insert = db.prepare("INSERT INTO profile_state_documents VALUES (?, ?, 1, 1, 0, 'hash')")
  insert.run('repos', JSON.stringify([{ id: 'repo-1', path: '/src/app' }]))
  insert.run(
    'settings',
    JSON.stringify({ theme: 'dark', aiVaultSearch: { enabled: true, historyDays: null } })
  )
  insert.run('sshTargets', JSON.stringify([{ id: 'ssh-1' }]))
  insert.run('workspaceSession', JSON.stringify({ tabsByWorktree: { a: [] } }))
  insert.run('sshRemotePtyLeases', JSON.stringify([{ ptyId: 'p' }]))
  insert.run('automations', JSON.stringify([{ id: 'nightly' }]))
  db.close()
  return root
}

describe('seedDevProfile', () => {
  it('writes an importable slim profile and never changes the source', async () => {
    const source = createSourceProfile()
    const before = hashTree(source)
    const target = path.join(mkdtempSync(path.join(tmpdir(), 'quirky-seed-target-')), 'profile')
    roots.push(path.dirname(target))

    await seedDevProfile({ sourceDir: source, targetDir: target, report: () => {} })

    expect(hashTree(source)).toBe(before)
    const seeded = JSON.parse(
      readFileSync(path.join(target, 'profiles', 'local-default', 'quirky-data.json'), 'utf8')
    )
    expect(seeded).toEqual({
      repos: [{ id: 'repo-1', path: '/src/app' }],
      settings: { theme: 'dark' },
      sshTargets: [{ id: 'ssh-1' }]
    })
    expect(readdirSync(target).sort()).toEqual([
      'profiles',
      'quirky-dev-seed.json',
      'quirky-profile-index.json'
    ])
  })

  it('refuses to overwrite a profile that already has state', async () => {
    const source = createSourceProfile()
    const target = mkdtempSync(path.join(tmpdir(), 'quirky-seed-target-'))
    roots.push(target)
    writeFileSync(path.join(target, 'quirky-profile-index.json'), '{"existing":true}')

    await expect(
      seedDevProfile({ sourceDir: source, targetDir: target, report: () => {} })
    ).rejects.toThrow('already has state')
    expect(readFileSync(path.join(target, 'quirky-profile-index.json'), 'utf8')).toBe(
      '{"existing":true}'
    )
  })
})

describe('resolveDevProfileSeedSource', () => {
  function homeWithDevProfile() {
    const home = mkdtempSync(path.join(tmpdir(), 'quirky-seed-home-'))
    roots.push(home)
    const devProfile = path.join(home, 'Library', 'Application Support', 'quirky-dev')
    mkdirSync(devProfile, { recursive: true })
    writeFileSync(path.join(devProfile, 'quirky-profile-index.json'), '{}')
    return { env: { HOME: home }, devProfile }
  }

  it('seeds a new worktree profile by default unless asked to start fresh', () => {
    const { env, devProfile } = homeWithDevProfile()

    expect(resolveDevProfileSeedSource({ profileKind: 'worktree', request: null, env })).toBe(
      devProfile
    )
    expect(resolveDevProfileSeedSource({ profileKind: 'worktree', request: '0', env })).toBeNull()
  })

  it('leaves shared and custom profiles empty unless seeding is asked for', () => {
    const { env, devProfile } = homeWithDevProfile()

    expect(resolveDevProfileSeedSource({ profileKind: 'shared', request: null, env })).toBeNull()
    expect(resolveDevProfileSeedSource({ profileKind: 'custom', request: null, env })).toBeNull()
    expect(resolveDevProfileSeedSource({ profileKind: 'custom', request: '', env })).toBe(
      devProfile
    )
  })

  it('starts a worktree profile empty when no default source has state', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'quirky-seed-home-'))
    roots.push(home)

    expect(
      resolveDevProfileSeedSource({ profileKind: 'worktree', request: null, env: { HOME: home } })
    ).toBeNull()
  })
})
