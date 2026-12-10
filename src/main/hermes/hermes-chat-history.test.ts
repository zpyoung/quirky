import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AiVaultScanIssue } from '../../shared/ai-vault-types'
import { getAiVaultAgentProviderSession } from '../../shared/ai-vault-resume-startup'
import { getAgentResumeArgv } from '../../shared/agent-resume-argv'
import SyncDatabase from '../sqlite/sync-database'
import { HERMES_LAUNCH_SPEC } from './hermes-acp-launch-spec'
import { readHermesChatTranscript } from './hermes-chat-transcript'
import { listHermesSqliteSessions, parseHermesSqliteSession } from './hermes-history-scanner'

let temp: string
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'hermes-chat-'))
})
afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})

describe('Hermes account pin', () => {
  it('pins the requested live profile, then refuses a deleted or redirected home', async () => {
    const home = join(temp, 'hermes')
    const profile = join(home, 'profiles', 'work')
    await mkdir(profile, { recursive: true })
    await writeFile(join(profile, 'config.yaml'), '{}')
    const account = await HERMES_LAUNCH_SPEC.account.resolve({
      launchEnv: { HERMES_HOME: home },
      stateDirectory: temp,
      launchArgs: () => ['--profile=work', '--yolo']
    })
    expect(account).toEqual({ variable: 'HERMES_HOME', path: profile })
    const env = HERMES_LAUNCH_SPEC.account.environment(account, { HERMES_HOME: '/other' })
    await expect(HERMES_LAUNCH_SPEC.account.prepare?.(env)).resolves.toBeUndefined()
    await rm(profile, { recursive: true })
    await symlink(temp, profile)
    await expect(HERMES_LAUNCH_SPEC.account.prepare?.(env)).rejects.toThrow('pinned')
  })

  it('does not follow a sticky profile change after the root was pinned', async () => {
    const home = join(temp, 'hermes')
    await mkdir(join(home, 'profiles', 'other'), { recursive: true })
    const account = await HERMES_LAUNCH_SPEC.account.resolve({
      launchEnv: { HERMES_HOME: home },
      stateDirectory: temp
    })
    const env = HERMES_LAUNCH_SPEC.account.environment(account, {})
    await writeFile(join(home, 'profiles', 'other', 'config.yaml'), '{}')
    await writeFile(join(home, 'active_profile'), 'other\n')
    await expect(HERMES_LAUNCH_SPEC.account.prepare?.(env)).rejects.toThrow('pinned')
  })
})

it('lists shared SQLite history without hidden sessions, and imports bounded multimodal text without base64', async () => {
  const dir = join(temp, 'profiles', 'work')
  await mkdir(dir, { recursive: true })
  const dbPath = join(dir, 'state.db')
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, started_at REAL,
      cwd TEXT, title TEXT, hidden INTEGER);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
      INSERT INTO sessions VALUES ('s1', NULL, 1760000000, '/workspace', 'A saved chat', 0),
        ('s2', NULL, 1760000001, '/workspace', 'Hidden', 1);
      INSERT INTO messages VALUES (2, 's2', 'user', 'private', 1760000002);`)
    db.prepare('INSERT INTO messages VALUES (1, ?, ?, ?, ?)').run(
      's1',
      'user',
      '\u0000json:' +
        JSON.stringify([
          { type: 'text', text: 'Read this' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,DO_NOT_EXPORT' } }
        ]),
      1760000001
    )
  } finally {
    db.close()
  }
  const issues: AiVaultScanIssue[] = []
  const candidates = listHermesSqliteSessions({ dbPaths: [dbPath], limit: 20, issues })
  expect(issues).toEqual([])
  expect(candidates.map(({ file }) => file.path)).toEqual([`${dbPath}#s1`])
  const row = parseHermesSqliteSession({ dbPath, sessionId: 's1', platform: 'darwin' })
  expect(row).toMatchObject({ sessionId: 's1', title: 'A saved chat', cwd: '/workspace' })
  const metadata = row && getAiVaultAgentProviderSession(row)
  expect(metadata && getAgentResumeArgv('hermes', metadata)).toEqual([
    'hermes',
    '-p',
    'work',
    '--resume',
    's1'
  ])
  const transcript = readHermesChatTranscript({ dbPath, sessionId: 's1' })
  expect(transcript).toMatchObject({
    cwd: '/workspace',
    messages: [
      {
        role: 'user',
        blocks: [
          { type: 'text', text: 'Read this' },
          { type: 'text', text: '[image]' }
        ]
      }
    ]
  })
  expect(JSON.stringify(transcript)).not.toContain('DO_NOT_EXPORT')
})
