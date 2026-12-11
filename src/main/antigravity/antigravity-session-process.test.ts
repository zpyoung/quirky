import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as appEnvironment from '../../shared/app-environment'
import { ANTIGRAVITY_LAUNCH_SPEC, acpLaunchSpecForProgram } from '../acp/acp-launch-specs'
import {
  ANTIGRAVITY_APP_DATA,
  antigravityConversationSlot,
  antigravityLegacyStore,
  copyAntigravityConversation
} from './antigravity-conversation-store'
import {
  ANTIGRAVITY_SESSION_STORE,
  readAntigravityChatLaunchAccount
} from './antigravity-session-process'
import * as login from './antigravity-isolated-login'
import * as accountHost from './native-account-host'
import { credential, harness } from './native-account-test-fixtures'
import * as nativeBackend from './native-credential-backend'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'antigravity-slot-test-'))
  roots.push(dataDirectory)
  const legacy = antigravityLegacyStore(dataDirectory)
  const command = '/test/agy'
  const spec = acpLaunchSpecForProgram(ANTIGRAVITY_LAUNCH_SPEC, command)
  const launch = {
    spec,
    command,
    args: spec.args({ fullAccess: false }),
    cwd: '/folder-workspace',
    env: { GEMINI_HOME: '/untrusted/override' },
    fullAccess: false,
    envToDelete: [],
    resume: null
  }
  const input = { dataDirectory, launch, assertCurrent: () => {} }
  return { dataDirectory, legacy, input }
}

async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text, { mode: 0o600 })
}

it('reuses a private managed login without opening the absent saved-account vault', async () => {
  const { dataDirectory, legacy } = await fixture()
  const contents = credential('legacy')
  await put(join(legacy, 'antigravity-oauth-token'), contents)
  vi.spyOn(appEnvironment, 'hasAppEnvironment').mockReturnValue(true)
  vi.spyOn(accountHost, 'getAntigravityAccountVaultPath').mockReturnValue(
    join(dataDirectory, 'absent-account-vault')
  )
  vi.spyOn(accountHost, 'getAntigravityAccountService').mockImplementation(() => {
    throw new Error('The native account backend is unavailable.')
  })

  await expect(
    login.resolveAntigravityIsolatedLogin({
      dataDirectory,
      home: dataDirectory,
      native: true,
      preferLegacy: false
    })
  ).resolves.toEqual({ contents })
})

it('does not choose legacy or saved credentials when a native read is refused', async () => {
  const { dataDirectory, legacy } = await fixture()
  const h = harness()
  const selected = (await h.service.addCurrentAccount()).activeAccountId!
  await h.service.selectAccount(selected)
  const vaultPath = join(dataDirectory, 'saved-accounts-vault')
  await put(vaultPath, 'inert vault presence')
  await put(join(legacy, 'antigravity-oauth-token'), credential('legacy'))
  vi.spyOn(appEnvironment, 'hasAppEnvironment').mockReturnValue(true)
  vi.spyOn(accountHost, 'getAntigravityAccountVaultPath').mockReturnValue(vaultPath)
  vi.spyOn(accountHost, 'getAntigravityAccountService').mockReturnValue(h.service)
  vi.spyOn(nativeBackend, 'createAntigravityHostCredentialBackend').mockReturnValue(h.backend)
  vi.mocked(h.backend.read).mockRejectedValue(new Error('Native authority could not be read.'))

  await expect(
    login.resolveAntigravityIsolatedLogin({
      dataDirectory,
      home: dataDirectory,
      native: true,
      preferLegacy: false
    })
  ).rejects.toThrow('Native authority could not be read')
  expect(h.getVault().selectedAccountId).toBe(selected)
  expect(h.backend.write).not.toHaveBeenCalled()
})

it('resumes legacy data from private stores while two live children hold different logins', async () => {
  const { dataDirectory, legacy, input } = await fixture()
  vi.spyOn(login, 'resolveAntigravityIsolatedLogin')
    .mockResolvedValueOnce({ contents: credential('a'), accountId: 'account-a' })
    .mockResolvedValue({ contents: credential('b'), accountId: 'account-b' })
  const source = join(legacy, 'conversations', 'history.db')
  await put(source, 'original')
  await put(`${source}-wal`, 'wal')
  await put(join(legacy, 'brain', 'history', '.system_generated', 'subagents', 'child.json'), '{}')
  await put(join(legacy, 'brain', 'child', 'output'), 'subagent')
  await put(
    join(legacy, 'brain', 'history', '.system_generated', 'swarm', 'members.json'),
    '{"members":{"worker":{"conversation_id":"swarm-worker"}}}'
  )
  await put(join(legacy, 'brain', 'swarm-worker', 'output'), 'swarm')
  await symlink(
    join(legacy, 'brain', 'child', 'output'),
    join(legacy, 'brain', 'history', 'linked')
  )
  const resume = {
    sessionId: 'history',
    key: 'history',
    mayBeUnsaved: () => false,
    unannouncedLosses: () => []
  }
  const sameChat = {
    ...input,
    sessionId: 'chat/one',
    launch: { ...input.launch, resume }
  }
  const one = await ANTIGRAVITY_SESSION_STORE.prepare(sameChat)
  const two = await ANTIGRAVITY_SESSION_STORE.prepare({ ...input, sessionId: 'chat/two' })
  expect(readAntigravityChatLaunchAccount('chat/one', 1)).toBeNull()
  one.onStarted?.(1, 'first')
  two.onStarted?.(1, 'other')
  expect(readAntigravityChatLaunchAccount('chat/one', 1)).toEqual({
    accountKey: 'account-a',
    generation: 'first'
  })
  expect(readAntigravityChatLaunchAccount('chat/two', 1)).toEqual({
    accountKey: 'account-b',
    generation: 'other'
  })
  const [appA, appB] = [one, two].map((child) => join(child.env.GEMINI_HOME, ANTIGRAVITY_APP_DATA))
  expect(one.args).toEqual([
    'acp',
    '--gemini-dir',
    one.env.GEMINI_HOME,
    '--app-data-dir',
    ANTIGRAVITY_APP_DATA
  ])
  expect(appA).not.toBe(appB)
  expect((await stat(appA)).mode & 0o777).toBe(0o700)
  expect(await login.readAntigravityProcessLogin(appA)).toBe(credential('a'))
  expect(await login.readAntigravityProcessLogin(appB)).toBe(credential('b'))
  const db = join(appA, 'conversations', 'history.db')
  expect(await readFile(`${db}-wal`, 'utf8')).toBe('wal')
  expect(await readFile(join(appA, 'brain', 'child', 'output'), 'utf8')).toBe('subagent')
  expect(await readFile(join(appA, 'brain', 'swarm-worker', 'output'), 'utf8')).toBe('swarm')
  await expect(stat(join(appA, 'brain', 'history', 'linked'))).rejects.toMatchObject({
    code: 'ENOENT'
  })
  await writeFile(db, 'chat only')
  expect(await readFile(source, 'utf8')).toBe('original')
  await expect(stat(join(appB, 'conversations', 'history.db'))).rejects.toMatchObject({
    code: 'ENOENT'
  })
  await one.cleanup()
  expect(readAntigravityChatLaunchAccount('chat/one', 1)).toBeNull()
  const next = await ANTIGRAVITY_SESSION_STORE.prepare(sameChat)
  next.onStarted?.(2, 'replacement')
  const nextApp = join(next.env.GEMINI_HOME, ANTIGRAVITY_APP_DATA)
  expect(await login.readAntigravityProcessLogin(nextApp)).toBe(credential('b'))
  expect(await readFile(join(nextApp, 'conversations', 'history.db'), 'utf8')).toBe('chat only')
  expect(readAntigravityChatLaunchAccount('chat/one', 1)).toBeNull()
  expect(readAntigravityChatLaunchAccount('chat/one', 2)).toEqual({
    accountKey: 'account-b',
    generation: 'replacement'
  })
  await next.cleanup()
  expect(await login.readAntigravityProcessLogin(appB)).toBe(credential('b'))
  await expect(stat(appA)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(
    await readFile(
      join(antigravityConversationSlot(dataDirectory, 'chat/one'), 'conversations', 'history.db'),
      'utf8'
    )
  ).toBe('chat only')
  await two.cleanup()
})

it('keeps a fork only in the target slot after the copy child exits', async () => {
  const { dataDirectory, legacy, input } = await fixture()
  vi.spyOn(login, 'resolveAntigravityIsolatedLogin').mockResolvedValue({
    contents: credential('a')
  })
  await put(join(legacy, 'conversations', 'original.db'), 'parent')
  const child = await ANTIGRAVITY_SESSION_STORE.prepareCopy({
    ...input,
    sessionId: 'parent',
    targetSessionId: 'fork',
    providerSessionId: 'original'
  })
  const appData = join(child.env.GEMINI_HOME, ANTIGRAVITY_APP_DATA)
  await put(join(appData, 'conversations', 'forked.db'), 'fork')
  await child.finalize('forked')
  await child.cleanup()
  const target = antigravityConversationSlot(dataDirectory, 'fork')
  expect(await readFile(join(target, 'conversations', 'forked.db'), 'utf8')).toBe('fork')
  for (const path of [
    join(target, 'conversations', 'original.db'),
    join(legacy, 'conversations', 'forked.db'),
    appData
  ]) {
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  }
  await ANTIGRAVITY_SESSION_STORE.deleteCopy({
    dataDirectory,
    targetSessionId: 'fork',
    providerSessionId: 'forked'
  })
  await expect(stat(join(target, 'conversations', 'forked.db'))).rejects.toMatchObject({
    code: 'ENOENT'
  })
  expect(await readFile(join(legacy, 'conversations', 'original.db'), 'utf8')).toBe('parent')
})

it('does not publish an aborted or changing source snapshot', async () => {
  const { dataDirectory, legacy } = await fixture()
  const target = antigravityConversationSlot(dataDirectory, 'chat')
  const db = join(legacy, 'conversations', 'session.db')
  await put(db, 'saved')
  await expect(
    copyAntigravityConversation(legacy, target, 'session', () => {
      throw new Error('aborted')
    })
  ).rejects.toThrow('aborted')
  await expect(stat(join(target, 'conversations', 'session.db'))).rejects.toMatchObject({
    code: 'ENOENT'
  })
  expect(await readFile(db, 'utf8')).toBe('saved')
  await expect(copyAntigravityConversation(legacy, target, '../session', () => {})).rejects.toThrow(
    'invalid conversation ID'
  )
})
