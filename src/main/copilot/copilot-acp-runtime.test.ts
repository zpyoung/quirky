import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createAcpModelCatalogProbe } from '../acp/acp-model-catalog-probe'
import { resolveAcpLaunchInvocation } from '../acp/acp-structured-launch-resolution'
import { COPILOT_LAUNCH_SPEC } from './copilot-acp-launch-spec'
import { resolveCopilotUserLaunchArgs } from './copilot-acp-user-launch-args'
import { findCopilotSessionTranscript } from './copilot-transcript-import'
import { decodeCopilotTranscriptLine } from './copilot-transcript-decoder'

const version = '1.0.119'
const listingId = '6d943cc6-da76-4f4e-8ccd-fb3fbf4c670a'
const terminalId = '9f1fdd82-77ed-456d-9ec5-00819c661bc8'
let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-copilot-acp-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const account = () => ({ variable: 'COPILOT_HOME', path: join(root, 'copilot-account') })
const config = () => ({
  homePath: root,
  dataDirectory: root,
  inheritedEnv: { COPILOT_ALLOW_ALL: '1', GITHUB_TOKEN: 'inherited' },
  resolveEnvironment: async () => ({
    HOME: root,
    GH_HOST: 'enterprise.example',
    COPILOT_ALLOW_ALL: '1',
    GH_TOKEN: 'login-shell',
    GH_ENTERPRISE_TOKEN: 'enterprise-login-shell'
  }),
  resolveLaunchEnv: () => ({
    COPILOT_ASSISTED_APPROVAL: '1',
    COPILOT_HOME: '/ignored',
    COPILOT_GITHUB_TOKEN: 'workspace',
    GITHUB_ENTERPRISE_TOKEN: 'enterprise-workspace'
  }),
  resolveCommand: () => '/tools/copilot'
})

it('uses the pinned account and keeps the enterprise host without ambient tokens or approval grants', async () => {
  const { env, envToDelete } = await resolveAcpLaunchInvocation(
    COPILOT_LAUNCH_SPEC,
    account(),
    config()
  )
  expect(env).toMatchObject({ COPILOT_HOME: account().path, GH_HOST: 'enterprise.example' })
  const removed = [
    'COPILOT_ALLOW_ALL',
    'COPILOT_ASSISTED_APPROVAL',
    'COPILOT_GITHUB_TOKEN',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN'
  ]
  expect(envToDelete).toEqual(removed)
  for (const key of removed) {
    expect(env).not.toHaveProperty(key)
  }
  expect(
    resolveCopilotUserLaunchArgs(
      [
        '--allow-all-tools',
        '--assisted-approval',
        '--mode=autopilot',
        '--trust-folder',
        '--allow-tool',
        'shell(*)',
        '--add-dir=~/project',
        '--deny-tool',
        'shell(rm)',
        'write(.env)',
        '--',
        '--log-level=debug'
      ],
      root
    )
  ).toEqual(['--add-dir', join(root, 'project'), '--deny-tool', 'shell(rm)', 'write(.env)'])
  for (const argument of ['--log-level=--allow-all', '--deny-tool=--allow-all']) {
    expect(() => resolveCopilotUserLaunchArgs([argument], root)).toThrow('not a flag')
  }
})

it('lists from a private workspace and removes only the proven listing, after exit', async () => {
  const state = join(account().path, 'session-state')
  const listingDir = join(state, listingId)
  const terminalDir = join(state, terminalId)
  const lockDir = join(state, '.session-operation-locks')
  await Promise.all(
    [listingDir, terminalDir, lockDir].map((folder) => mkdir(folder, { recursive: true }))
  )
  const lock = join(lockDir, `${listingId}.lock`)
  await writeFile(lock, '')
  await writeFile(join(terminalDir, 'events.jsonl'), '')
  let exit: (() => void) | undefined
  let probeCwd = ''
  const probe = createAcpModelCatalogProbe(COPILOT_LAUNCH_SPEC, {
    ...config(),
    probeVersion: async (_input, supports) => supports(version),
    connectSession: () => ({
      initialize: async () => ({ protocolVersion: 1 }),
      start: async ({ cwd }) => {
        probeCwd = cwd
        await writeFile(
          join(listingDir, 'workspace.yaml'),
          `id: ${listingId}\ncwd: ${JSON.stringify(cwd)}\n`
        )
        return {
          kind: 'new',
          sessionId: listingId,
          response: {
            sessionId: listingId,
            models: {
              currentModelId: 'auto',
              availableModels: [
                { modelId: 'auto', name: 'Auto' },
                { modelId: 'auto', name: 'Auto' }
              ]
            }
          }
        }
      },
      deleteSession: async () => {
        throw new Error('CLI does not implement session/delete')
      },
      close: async () => false,
      exited: false,
      onExit: (listener) => {
        exit = listener
      }
    })
  })
  const workspacePath = join(root, 'project')
  const listing = await probe(account(), { workspacePath })
  expect(listing.models.map(({ id }) => id)).toEqual(['auto'])
  expect(probeCwd).not.toEqual(workspacePath)
  await expect(stat(join(listingDir, 'workspace.yaml'))).resolves.toBeDefined()
  await expect(stat(probeCwd)).resolves.toBeDefined()
  expect(exit).toBeTypeOf('function')
  exit?.()
  await vi.waitFor(async () => {
    for (const path of [probeCwd, listingDir, lock]) {
      await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })
  await expect(stat(join(terminalDir, 'events.jsonl'))).resolves.toBeDefined()
})

it('adopts a terminal transcript inside the account, never a linked external transcript', async () => {
  const state = join(root, 'session-state')
  await mkdir(join(state, terminalId), { recursive: true })
  const nativePath = join(state, terminalId, 'events.jsonl')
  const message = JSON.stringify({
    type: 'user.message',
    id: 'u1',
    data: { content: 'Continue this' }
  })
  await writeFile(nativePath, message)
  await expect(findCopilotSessionTranscript(state, terminalId)).resolves.toBe(nativePath)
  expect(decodeCopilotTranscriptLine(message, 'entry')).toMatchObject({
    id: 'entry:u1',
    role: 'user',
    blocks: [{ type: 'text', text: 'Continue this' }]
  })
  expect(
    decodeCopilotTranscriptLine(
      JSON.stringify({
        type: 'assistant.message',
        agentId: 'worker',
        data: { content: 'Child transcript' }
      }),
      'child'
    )
  ).toBeNull()
  await mkdir(join(state, listingId))
  const outside = join(root, 'outside.jsonl')
  await writeFile(outside, message)
  await symlink(outside, join(state, listingId, 'events.jsonl'))
  await expect(findCopilotSessionTranscript(state, listingId)).resolves.toBeNull()
  await expect(findCopilotSessionTranscript(state, '../outside')).resolves.toBeNull()
})
