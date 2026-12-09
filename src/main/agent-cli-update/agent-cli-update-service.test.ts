import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@quirky/process-host'
import type * as VersionProbe from '../agent-cli-version-probe'
import { ALL_TUI_AGENTS } from '../../shared/tui-agent-display-names'
import { checkAgentCliUpdates, runAgentCliUpdate } from './agent-cli-update-service'

const fake = vi.hoisted(() => ({
  home: '',
  path: '',
  version: vi.fn<() => Promise<{ version: string | null }>>(),
  latest: vi.fn<() => Promise<string | null>>(),
  update: vi.fn()
}))

vi.mock('@quirky/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: fake.update
}))
vi.mock('../agent-cli-version-probe', async (importOriginal) => ({
  ...(await importOriginal<typeof VersionProbe>()),
  readAgentCliVersion: fake.version
}))
vi.mock('./agent-cli-latest-release', () => ({ latestAgentCliRelease: fake.latest }))
vi.mock('../quirky-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => join(fake.home, 'profile')
}))
vi.mock('../runtime/structured-agent-launch-support', () => ({
  resolveHostStructuredAgentLaunchEnvironment: () => ({ PATH: fake.path, HOME: fake.home })
}))

const settings = {
  disabledTuiAgents: ALL_TUI_AGENTS.filter((agent) => agent !== 'claude')
}

async function executable(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, '', { mode: 0o700 })
}

beforeEach(async () => {
  vi.resetAllMocks()
  fake.home = await mkdtemp(join(tmpdir(), 'quirky-agent-cli-update-'))
  fake.path = join(fake.home, 'bin')
  fake.version.mockResolvedValue({ version: '1.0.0' })
  fake.latest.mockResolvedValue('2.0.0')
})

afterEach(async () => {
  await rm(fake.home, { recursive: true, force: true })
})

it('ignores a PATH link to managed Claude but still offers the personal copy first', async () => {
  const managed = join(fake.home, 'profile/agent-runtimes/claude/releases/1.0.0/claude')
  await executable(managed)
  await mkdir(fake.path)
  await symlink(managed, join(fake.path, 'claude'))

  await expect(checkAgentCliUpdates(settings)).resolves.toEqual({ updates: [], updating: null })
  await expect(runAgentCliUpdate('claude', settings)).resolves.toEqual({
    ok: false,
    reason: 'not_available'
  })

  const personal = join(fake.home, 'personal')
  await executable(join(personal, 'claude'))
  fake.path = `${personal}:${fake.path}`
  await expect(checkAgentCliUpdates(settings)).resolves.toMatchObject({
    updates: [
      {
        agent: 'claude',
        installedVersion: '1.0.0',
        latestVersion: '2.0.0',
        action: { kind: 'update' }
      }
    ]
  })
})

it('offers a Homebrew command without executing the self-updater', async () => {
  const brew = join(fake.home, 'Caskroom/claude-code/1.0.0/claude')
  await executable(brew)
  await mkdir(fake.path)
  await symlink(brew, join(fake.path, 'claude'))

  await expect(checkAgentCliUpdates(settings)).resolves.toMatchObject({
    updates: [{ action: { kind: 'command', command: 'brew upgrade --cask claude-code' } }]
  })
  await expect(runAgentCliUpdate('claude', settings)).resolves.toEqual({
    ok: false,
    reason: 'not_available'
  })
  expect(fake.update).not.toHaveBeenCalled()
})

it('clears the offer when a failed updater actually leaves the selected copy current', async () => {
  await executable(join(fake.path, 'claude'))
  fake.update.mockImplementation(async () => {
    fake.version.mockResolvedValue({ version: '2.0.0' })
    return { code: 1, stdout: '', stderr: 'already installed', timedOut: false }
  })

  await expect(runAgentCliUpdate('claude', settings)).resolves.toEqual({ ok: true })
  await expect(checkAgentCliUpdates(settings)).resolves.toEqual({ updates: [], updating: null })
})

it('reports a stalled updater and allows retry without calling a still-behind clean exit success', async () => {
  await executable(join(fake.path, 'claude'))
  fake.update
    .mockResolvedValueOnce({ code: null, stdout: '', stderr: 'Waiting', timedOut: true })
    .mockResolvedValueOnce({ code: 0, stdout: '', stderr: '', timedOut: false })

  await expect(runAgentCliUpdate('claude', settings)).resolves.toMatchObject({
    ok: false,
    reason: 'timed_out'
  })
  await expect(runAgentCliUpdate('claude', settings)).resolves.toMatchObject({
    ok: false,
    reason: 'failed'
  })
  await expect(checkAgentCliUpdates(settings)).resolves.toMatchObject({
    updates: [{ agent: 'claude' }]
  })
})

it.each(['claude', 'codex'] as const)(
  'verifies a changed personal %s install when release metadata is unavailable',
  async (agent) => {
    await executable(join(fake.path, agent))
    const enabled = { disabledTuiAgents: ALL_TUI_AGENTS.filter((entry) => entry !== agent) }
    fake.latest.mockResolvedValue(null)
    fake.update.mockResolvedValueOnce({ code: 0, stdout: '', stderr: '', timedOut: false })
    await expect(runAgentCliUpdate(agent, enabled)).resolves.toMatchObject({
      ok: false,
      reason: 'unverified'
    })

    fake.update.mockImplementationOnce(async () => {
      fake.version.mockResolvedValue({ version: '1.1.0' })
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    })
    await expect(runAgentCliUpdate(agent, enabled)).resolves.toEqual({
      ok: true,
      verification: 'version_changed'
    })
  }
)

it('shares version probes across requests for five minutes, but invalidates a replaced binary', async () => {
  const program = join(fake.path, 'claude')
  await executable(program)
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  try {
    await expect(checkAgentCliUpdates(settings)).resolves.toMatchObject({
      updates: [{ agent: 'claude', installedVersion: '1.0.0' }]
    })
    fake.version.mockResolvedValue({ version: '1.1.0' })
    clock.mockReturnValue(now + 5 * 60_000 - 1)
    await expect(checkAgentCliUpdates(settings)).resolves.toMatchObject({
      updates: [{ agent: 'claude', installedVersion: '1.0.0' }]
    })
    clock.mockReturnValue(now + 5 * 60_000)
    await expect(checkAgentCliUpdates(settings)).resolves.toMatchObject({
      updates: [{ agent: 'claude', installedVersion: '1.1.0' }]
    })

    fake.version.mockResolvedValue({ version: '2.0.0' })
    await writeFile(program, 'new binary')
    await expect(checkAgentCliUpdates(settings)).resolves.toEqual({ updates: [], updating: null })
  } finally {
    clock.mockRestore()
  }
})
