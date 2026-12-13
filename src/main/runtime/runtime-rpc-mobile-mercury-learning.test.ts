import './rpc/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProfileStoragePaths from '../quirky-profiles/profile-storage-paths'
import type { QuirkyRuntimeService } from './quirky-runtime'
import { DeviceRegistry } from './device-registry'
import { QuirkyRuntimeRpcServer } from './runtime-rpc'
import { MERCURY_LEARNING_METHODS } from './rpc/methods/mercury-learning'

const learning = vi.hoisted(() => ({
  memory: {
    status: vi.fn(),
    correct: vi.fn(),
    forget: vi.fn(),
    add: vi.fn(),
    exportNotes: vi.fn()
  },
  skills: {
    history: vi.fn(),
    restore: vi.fn(),
    share: vi.fn(),
    edit: vi.fn()
  },
  setOptIn: vi.fn(),
  ref: (target: { role: string; botId?: string }) => ({ profile: target.botId ?? target.role })
}))

vi.mock('../mercury-learning/mercury-learning-host', () => ({
  getMercuryLearning: () => learning
}))
vi.mock('../quirky-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<typeof ProfileStoragePaths>()),
  getProfileUserDataPath: () => '/profile'
}))
vi.mock('../bots/bot-services', () => ({
  getBotServices: () => ({
    runtime: { store: { getBot: (id: string) => ({ id, deletedAt: null }) } }
  })
}))

const bot = { role: 'bot', botId: 'bot-1' }
const avatar = { role: 'avatar' }

function phoneServer() {
  const userDataPath = mkdtempSync(join(tmpdir(), 'quirky-mercury-learning-phone-'))
  // SAFETY: the dispatch path reads only these members of the runtime.
  const runtime = {
    configureNotificationDismissalStore: () => {},
    getRuntimeId: () => 'test-runtime',
    getStatus: vi.fn().mockResolvedValue({ graphStatus: 'ok' })
  } as unknown as QuirkyRuntimeService
  const server = new QuirkyRuntimeRpcServer({
    runtime,
    methods: MERCURY_LEARNING_METHODS,
    userDataPath,
    enableWebSocket: false
  })
  const registry = new DeviceRegistry(userDataPath)
  server['deviceRegistry'] = registry
  const phone = registry.addDevice('phone', 'mobile')
  const replies = new Map<string, Record<string, unknown>>()
  const call = async (id: string, method: string, params: unknown) => {
    await server['handleWebSocketMessage'](
      JSON.stringify({ id, method, params, deviceToken: phone.token }),
      (response) => {
        const reply = JSON.parse(response) as Record<string, unknown>
        replies.set(String(reply.id), reply)
      },
      () => {}
    )
    return replies.get(id)
  }
  return { call, revoke: () => registry.removeDevice(phone.deviceId) }
}

beforeEach(() => {
  vi.clearAllMocks()
  learning.memory.correct.mockResolvedValue({ entry: { id: 'sha256:b' }, revision: 8 })
  learning.skills.history.mockResolvedValue({ name: 'deploy', current: 3, revisions: [] })
  learning.skills.restore.mockResolvedValue({ id: 'review-2' })
  learning.skills.share.mockResolvedValue({ id: 'review-3', status: 'pending' })
})

describe('Mercury memory and skills from a paired phone', () => {
  it('corrects, reads history, restores and shares through the revision-fenced calls the computer makes', async () => {
    const { call } = phoneServer()

    expect(
      await call('correct', 'mercuryLearning.noteCorrect', {
        target: bot,
        scope: { target: 'user' },
        entryId: 'sha256:a',
        expectedRevision: 7,
        text: 'Prefers tabs'
      })
    ).toMatchObject({ ok: true })
    expect(
      await call('history', 'mercuryLearning.skillHistory', { target: bot, name: 'deploy' })
    ).toMatchObject({ ok: true, result: { current: 3 } })
    expect(
      await call('restore', 'mercuryLearning.skillRestore', {
        target: bot,
        name: 'deploy',
        revision: 2
      })
    ).toMatchObject({ ok: true })
    expect(
      await call('share', 'mercuryLearning.skillShare', {
        source: bot,
        destination: avatar,
        name: 'deploy',
        revision: 3
      })
    ).toMatchObject({ ok: true, result: { status: 'pending' } })

    expect(learning.memory.correct).toHaveBeenCalledWith(
      { profile: 'bot-1' },
      { target: 'user' },
      'sha256:a',
      7,
      'Prefers tabs'
    )
    expect(learning.skills.restore).toHaveBeenCalledWith({ profile: 'bot-1' }, 'deploy', 2)
    expect(learning.skills.share).toHaveBeenCalledWith(
      { profile: 'bot-1' },
      { profile: 'avatar' },
      'deploy',
      3
    )
  })

  it('refuses sharing a skill into the profile it came from', async () => {
    const { call } = phoneServer()

    expect(
      await call('self', 'mercuryLearning.skillShare', {
        source: bot,
        destination: bot,
        name: 'deploy',
        revision: 3
      })
    ).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(learning.skills.share).not.toHaveBeenCalled()
  })

  it('keeps export, review edits, added notes and opt-ins on the computer', async () => {
    const { call } = phoneServer()

    expect(await call('export', 'mercuryLearning.notesExport', { target: bot })).toMatchObject({
      ok: false,
      error: { code: 'unauthorized', message: 'Export memory from Quirky on your computer.' }
    })
    for (const [id, method, params] of [
      [
        'edit',
        'mercuryLearning.skillEdit',
        {
          target: bot,
          proposalId: 'review-1',
          files: [{ action: 'put', path: 'SKILL.md', content: 'x' }]
        }
      ],
      [
        'add',
        'mercuryLearning.noteAdd',
        { target: bot, scope: { target: 'user' }, text: 'Prefers tabs' }
      ],
      ['optIn', 'mercuryLearning.setOptIn', { target: bot, optIn: 'skillUse', enabled: true }]
    ] as const) {
      expect(await call(id, method, params)).toMatchObject({
        ok: false,
        error: { code: 'forbidden' }
      })
    }
    expect(learning.memory.exportNotes).not.toHaveBeenCalled()
    expect(learning.skills.edit).not.toHaveBeenCalled()
    expect(learning.memory.add).not.toHaveBeenCalled()
    expect(learning.setOptIn).not.toHaveBeenCalled()
  })

  it('reaches nothing once the phone is revoked', async () => {
    const { call, revoke } = phoneServer()
    expect(revoke()).toBe(true)

    expect(
      await call('correct', 'mercuryLearning.noteCorrect', {
        target: bot,
        scope: { target: 'user' },
        entryId: 'sha256:a',
        expectedRevision: 7,
        text: 'Prefers tabs'
      })
    ).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect(
      await call('share', 'mercuryLearning.skillShare', {
        source: bot,
        destination: avatar,
        name: 'deploy',
        revision: 3
      })
    ).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect(learning.memory.correct).not.toHaveBeenCalled()
    expect(learning.skills.share).not.toHaveBeenCalled()
  })
})
