import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Command, Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  AVATAR_REVIEWED_CHANGE_CAPABILITY,
  AVATAR_VERIFIED_HOLD_CAPABILITY
} from '../../shared/avatar/avatar-capability'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { listAvatarActions } from '../plugins/plugin-avatar-actions'
import { invokePluginCommand } from '../plugins/plugin-command-invocation'
import type { PluginService } from '../plugins/plugin-service'
import { eraseRpcMethods, type RpcContext } from '../runtime/rpc/core'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../runtime/rpc/dispatcher-stream-options'
import { ASK_METHODS } from '../runtime/rpc/methods/fork-ask-question-tool/ask'
import {
  createAskRpcHarness,
  type AskRpcHarness
} from '../runtime/rpc/methods/fork-ask-question-tool/ask-rpc-test-harness'
import { PLUGIN_METHODS, setPluginServiceForRpc } from '../runtime/rpc/methods/plugins'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/rpc-caller-identity'
import { holdForYou } from './avatar-floor-hold'
import { AvatarGateError } from './avatar-gate'
import { createGateHarness, SESSION_ID, userTurn } from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'

// only the ask methods are registered, so the dispatcher's module graph stays small
vi.mock('../runtime/rpc/methods/index', () => ({ ALL_RPC_METHODS: [] }))

type LoadedPlugin = {
  prepare(registry: {
    command(id: string, handler: Command): void
    on(): void
    workflow(): void
  }): Promise<void> | void
  dispose?(): void
}
// computed specifiers keep the plugin's sources out of this project's file list; vitest loads the real worker
const PIPELINES_WORKER = '../../../plugins/pipelines/src/worker'
const pipelines: LoadedPlugin = (await import(/* @vite-ignore */ PIPELINES_WORKER)).default
const WORKSTREAMS_PROVIDER = '../../../plugins/pipelines/src/contracts/fake-workstreams-provider'
const { FakeWorkstreamsProvider } = await import(/* @vite-ignore */ WORKSTREAMS_PROVIDER)

const GENERATION = '28f32dfb-0656-4578-bd38-cffd908170e5'
const PROJECT = 'project:shop'
const FOLDER = 'folder:design'
const PLUGIN = {
  pluginKey: 'quirky.pipelines',
  rootDir: '/pipelines',
  manifest: pluginManifestSchema.parse({
    ...JSON.parse(
      readFileSync(
        new URL('../../../plugins/pipelines/quirky-plugin.json', import.meta.url),
        'utf8'
      )
    ),
    engines: { quirky: '>=2.0.0' }
  }),
  consentFingerprint: 'approved',
  contentHash: null,
  isDev: false,
  generation: GENERATION,
  projectScopes: [PROJECT, FOLDER]
}

const DESKTOP: RpcDispatchStreamingOptions = { caller: DESKTOP_RPC_CALLER }
const PHONE: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'phone-1',
  clientKind: 'mobile',
  callerScope: { kind: 'mobile' },
  clientCapabilities: [AVATAR_VERIFIED_HOLD_CAPABILITY, AVATAR_REVIEWED_CHANGE_CAPABILITY]
}
const OLD_PHONE: RpcDispatchStreamingOptions = {
  ...PHONE,
  clientCapabilities: [AVATAR_VERIFIED_HOLD_CAPABILITY]
}

const asks = createAskRpcHarness()
let host: AskRpcHarness
const cleanups: (() => void)[] = []

beforeEach(() => {
  vi.stubEnv('QUIRKY_PLUGIN_PROJECT_ID', undefined)
  host = asks.setup()
})

afterEach(() => {
  setPluginServiceForRpc(null)
  pipelines.dispose?.()
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
  asks.cleanup()
})

const Definition = z.looseObject({
  id: z.string(),
  name: z.string(),
  revision: z.number(),
  rawYaml: z.string(),
  archivedAt: z.number().nullable()
})

/** The real gate, floor, ask registry, plugin RPC and Pipelines worker on one temporary profile. */
async function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'avatar-pipelines-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const scopes = new FakeWorkstreamsProvider()
  const context = (invocation: Context['invocation']): Context =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Pipelines tools use only these context ports.
    ({
      invocation,
      profile: { directory: async () => ({ path: directory, generation: GENERATION }) },
      projects: {
        catalog: async () => ({
          approved: [PROJECT, FOLDER],
          detached: [],
          projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: [] }],
          folders: [{ id: 'design', name: 'Design', projectGroupId: null }],
          repos: [],
          groups: [],
          worktrees: []
        })
      },
      requests: {
        send: async (request: { projectKey: string; name: string; input: unknown }) => ({
          available: true,
          result: scopes.handle(request.projectKey, request.name, request.input)
        })
      },
      executionSnapshots: { readState: async () => ({ state: 'folder', activeSessions: 0 }) }
    }) as unknown as Context
  const commands = new Map<string, Command>()
  await pipelines.prepare({
    command: (id, handler) => void commands.set(id, handler),
    on: () => {},
    workflow: () => {}
  })
  const desktop: Context['invocation'] = {
    kind: 'desktop',
    subject: 'owner',
    projectKeys: [PROJECT, FOLDER]
  }
  /** The owner's own edit in the Pipelines panel, which never goes through the avatar. */
  const panel = async (view: 'read' | 'action', input: Record<string, unknown>) =>
    commands.get(`panel.${view}`)?.(context(desktop), { projectKey: PROJECT, ...input })
  const read = async (id: string) =>
    z.object({ definition: Definition }).parse(await panel('read', { view: 'definition', id }))
      .definition
  const plugins: Parameters<typeof listAvatarActions>[0] = {
    options: { projectId: undefined },
    whenReady: async () => {},
    getDiscovered: () => [PLUGIN],
    findValidPlugin: (key) => (key === PLUGIN.pluginKey ? PLUGIN : null),
    activationState: () => 'approved',
    invokeCommand: (key, command, input, caller) =>
      invokePluginCommand(
        {
          ensure: async () => ({
            commands: PLUGIN.manifest.contributes.commands.map(({ id }) => id),
            invokeCommand: async (id, args, invocation) =>
              commands.get(id)?.(context(invocation), args),
            deliverEvent: vi.fn(),
            lastActivityAt: () => 0,
            inFlightCount: () => 0,
            dispose: async () => {},
            kill: vi.fn(),
            onExit: vi.fn()
          })
        },
        () => PLUGIN,
        key,
        command,
        input,
        caller
      )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these RPC handlers only use the action ports implemented by this host fixture.
  setPluginServiceForRpc(plugins as PluginService)
  const harness = createGateHarness(userTurn('Make the Feature pipeline in Shop run the tests'), {
    holdForYou: (input) => holdForYou(host.registry, input)
  })
  cleanups.push(() => harness.stores.database.close())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: action handlers use only the transport caller and never access the runtime.
  const rpcContext = { caller: { kind: 'avatar', sessionId: SESSION_ID } } as RpcContext
  for (const name of ['plugins.listActions', 'plugins.runAction']) {
    const method = eraseRpcMethods(PLUGIN_METHODS).find((entry) => entry.name === name)
    if (!method || 'stream' in method) {
      throw new Error(`No RPC method ${name}`)
    }
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, name, (params) =>
      method.handler(method.params ? method.params.parse(params) : params, rpcContext)
    )
  }
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
    projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: [] }]
  }))
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'folderWorkspace.list', () => ({
    folderWorkspaces: [{ id: 'design', name: 'Design' }]
  }))

  const run = (name: string, input: Record<string, unknown>, projectKey = PROJECT) =>
    harness.gate.invoke(SESSION_ID, {
      verb: 'plugins.runAction',
      args: {
        pluginKey: PLUGIN.pluginKey,
        generation: GENERATION,
        projectKey,
        version: 1,
        name,
        input
      }
    })
  return { harness, run, read, panel, scopes }
}

/** The one card waiting for an answer, as the client reads it. */
async function card(): Promise<{ askId: string; text: string }> {
  await vi.waitFor(() => expect(host.askDb.listPending()).toHaveLength(1))
  const [row] = host.askDb.listPending()
  const { questions } = z
    .object({ questions: z.array(z.object({ question: z.string() })).length(1) })
    .parse(JSON.parse(row?.spec_json ?? 'null'))
  return { askId: row?.ask_id ?? '', text: questions[0]?.question ?? '' }
}

function answer(askId: string, value: boolean, transport: RpcDispatchStreamingOptions) {
  return new RpcDispatcher({ runtime: host.runtime, methods: ASK_METHODS }).dispatch(
    {
      id: 'rpc_1',
      authToken: 'token',
      method: 'ask.answer',
      params: { askId, answers: { allow: { value, source: 'input' } }, skipped: [] }
    },
    transport
  )
}

async function refusal(promise: Promise<unknown>): Promise<AvatarGateError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  if (!(error instanceof AvatarGateError)) {
    throw new Error(`expected an AvatarGateError, got ${String(error)}`)
  }
  return error
}

/** Feature with its own test command, and no longer the default for features. */
const edited = (yaml: string) =>
  yaml
    .replace('check: tests-pass', 'check: tests-pass\n      command: pnpm test --run')
    .replace(/defaultFor:\n( {2}- .*\n)+/, 'defaultFor: []\n')

it('accepts previews only for approved writes, through a declared read', () => {
  const { manifest } = PLUGIN
  const withPreviews = (
    avatarPreviewActions: { name: string; summary: string; preview: string }[],
    requires: Record<string, unknown> = { ...manifest.requires }
  ) =>
    pluginManifestSchema.safeParse({
      ...manifest,
      requires,
      contributes: { ...manifest.contributes, avatarPreviewActions }
    }).success
  const save = { name: 'definitions_save', summary: 'Edit', preview: 'definitions_preview' }

  expect(withPreviews([save])).toBe(true)
  expect(withPreviews([save, save])).toBe(false)
  expect(withPreviews([{ ...save, name: 'definitions_get' }])).toBe(false)
  expect(withPreviews([{ ...save, name: 'undeclared' }])).toBe(false)
  expect(withPreviews([{ ...save, preview: 'runs_apply' }])).toBe(false)
  const { avatarPreviewActions: _contract, ...requires } = { ...manifest.requires }
  expect(withPreviews([save], requires)).toBe(false)
})

it('shows the whole change on the card, saves it from your phone, and restores it from the desktop', async () => {
  const { harness, run, read, scopes, panel } = await setup()
  const original = await read('feature')
  scopes.seedScope({ scopeId: 'ws-1', projectKey: PROJECT, members: [FOLDER_MEMBER] })
  await panel('action', {
    action: 'definition.create',
    payload: { id: 'design', starter: 'blank' }
  })
  const started = z.looseObject({ runId: z.string() }).parse(
    await panel('action', {
      action: 'run.apply',
      payload: { operationId: 'op-1', scopeId: 'ws-1', pipelineId: 'design' }
    })
  )

  const saving = run('definitions_save', {
    id: 'feature',
    expectedRevision: 1,
    yaml: edited(original.rawYaml)
  })
  const { askId, text } = await card()
  expect(text).toContain('Edit pipeline “Feature” in Shop')
  expect(text).toContain('\n+      command: pnpm test --run\n')
  expect(text).toContain('- stage "implement" check: each repository\'s own test command')
  expect(text).toContain('+ stage "implement" check: "pnpm test --run"')
  expect(text).toContain('issues: "feature" stops being the default, and no pipeline replaces it')
  expect(text).toContain('Runs already started keep the revision they started with.')

  expect(await answer(askId, true, OLD_PHONE)).toMatchObject({ ok: false })
  expect((await read('feature')).revision).toBe(1)
  expect(await answer(askId, true, PHONE)).toMatchObject({ ok: true })
  expect((await saving).result).toMatchObject({ ok: true, value: { id: 'feature', revision: 2 } })
  expect((await read('feature')).rawYaml).toBe(edited(original.rawYaml))
  expect(harness.floor.holds.at(-1)?.review).toEqual({
    pluginKey: 'quirky.pipelines',
    projectKey: PROJECT,
    recordId: 'feature'
  })

  const restoring = run('definitions_restore', {
    id: 'feature',
    expectedRevision: 2,
    targetRevision: 1
  })
  const restore = await card()
  expect(restore.text).toContain('\n-      command: pnpm test --run\n')
  expect(restore.text).toContain('issues: "feature" becomes the default, where there was none')
  await answer(restore.askId, true, DESKTOP)
  await restoring
  expect(await read('feature')).toMatchObject({ revision: 3, rawYaml: original.rawYaml })

  // a run in flight finishes on the revision it started with
  const design = await read('design')
  const changing = run('definitions_save', {
    id: 'design',
    expectedRevision: 1,
    yaml: design.rawYaml.replace('kind: approval', 'kind: orchestrator')
  })
  await answer((await card()).askId, true, DESKTOP)
  await changing
  const advanced = await panel('action', {
    action: 'run.advance',
    payload: { runId: started.runId, stageId: 'work' }
  })
  expect(advanced).toMatchObject({ outcome: 'needs-approval' })
})

const FOLDER_MEMBER = {
  memberKey: 'design',
  workspaceId: 'folder:design',
  hostId: 'local',
  repoId: null,
  label: 'Design',
  kind: 'folder',
  ownership: 'attached',
  remote: false
}

it('saves nothing when you decline, or when the pipeline changes before or while you decide', async () => {
  const { run, read, panel } = await setup()
  const original = await read('feature')
  const mine = { id: 'feature', expectedRevision: 1, yaml: edited(original.rawYaml) }

  const declined = refusal(run('definitions_save', mine))
  await answer((await card()).askId, false, PHONE)
  expect((await declined).code).toBe('avatar_floor_declined')
  expect((await read('feature')).revision).toBe(1)

  const overtaken = refusal(run('definitions_save', mine))
  const { askId } = await card()
  const theirs = original.rawYaml.replace('name: Feature', 'name: Theirs')
  await panel('action', {
    action: 'definition.saveYaml',
    payload: { id: 'feature', rawYaml: theirs, expectedRevision: 1 }
  })
  await answer(askId, true, PHONE)
  expect((await overtaken).message).toContain('revision 2, not 1')
  expect(await read('feature')).toMatchObject({ revision: 2, rawYaml: theirs })

  const stale = await refusal(run('definitions_save', mine))
  expect(stale.message).toContain('Read it again with definitions_get')
  expect(host.askDb.listPending()).toEqual([])
})

it('never runs a change it could not show whole, or that reads differently once you approve', async () => {
  const { harness, run, read } = await setup()
  const preview = (lines: string[]) =>
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'plugins.runAction', () => ({
      ok: true,
      value: { title: 'Feature', recordId: 'feature', lines }
    }))
  const archive = { id: 'feature', expectedRevision: 1 }

  preview(['+'.repeat(30_000)])
  expect((await refusal(run('definitions_archive', archive))).message).toContain('too long')
  expect(host.askDb.listPending()).toEqual([])

  preview(['keeps the \u202Eexact\nlines'])
  const archiving = refusal(run('definitions_archive', archive))
  const { askId, text } = await card()
  expect(text).toContain('keeps the \\u{202e}exact\\u{a}lines')
  preview(['something else'])
  await answer(askId, true, PHONE)
  expect((await archiving).message).toContain('the change you reviewed')
  expect((await read('feature')).archivedAt).toBeNull()
})

it("reads why a stage is stopped from the run's own checks, without asking you", async () => {
  const { harness, read, panel, scopes } = await setup()
  scopes.seedScope({ scopeId: 'ws-1', projectKey: PROJECT, members: [FOLDER_MEMBER] })
  await panel('action', {
    action: 'definition.create',
    payload: { id: 'design', starter: 'blank' }
  })
  await panel('action', {
    action: 'definition.saveYaml',
    payload: {
      id: 'design',
      expectedRevision: 1,
      rawYaml: (await read('design')).rawYaml.replace('kind: approval', 'kind: reviewer')
    }
  })
  const { runId } = z.looseObject({ runId: z.string() }).parse(
    await panel('action', {
      action: 'run.apply',
      payload: { operationId: 'op-1', scopeId: 'ws-1', pipelineId: 'design' }
    })
  )
  await panel('action', { action: 'run.advance', payload: { runId, stageId: 'work' } })

  const { result } = await harness.gate.invoke(SESSION_ID, {
    verb: 'plugins.runAction',
    args: {
      pluginKey: PLUGIN.pluginKey,
      generation: GENERATION,
      projectKey: PROJECT,
      version: 1,
      name: 'runs_get',
      input: { runId },
      readOnly: true
    }
  })
  expect(result).toMatchObject({
    ok: true,
    value: {
      run: { status: 'running', definition: { id: 'design', revision: 2 } },
      stages: [
        {
          stageId: 'work',
          checks: [
            {
              outcome: 'failed',
              reason: 'missing_verdict',
              diagnostic: 'No reviewer verdict for design.'
            }
          ]
        }
      ]
    }
  })
  expect(host.askDb.listPending()).toEqual([])
})

it('copies and archives in a folder project, and names every problem instead of asking you', async () => {
  const { run, read } = await setup()
  const { rawYaml } = await read('feature')
  const copying = run(
    'definitions_create',
    { id: 'feature-fast', name: 'Fast feature', copyFrom: 'feature', copyRevision: 1 },
    FOLDER
  )
  const { askId, text } = await card()
  expect(text).toContain('Create pipeline “Fast feature” in Design')
  expect(text).toContain('as a copy of "feature" at revision 1')
  expect(text).toContain('+ stage "implement" check:')
  await answer(askId, true, PHONE)
  expect((await copying).result).toMatchObject({
    ok: true,
    value: { id: 'feature-fast', name: 'Fast feature', defaultFor: [] }
  })

  const broken = await refusal(
    run('definitions_save', {
      id: 'feature',
      expectedRevision: 1,
      yaml: rawYaml.replace('  - id: tech-spec', '  - id: discovery')
    })
  )
  expect(broken.code).toBe('invalid_args')
  expect(broken.message).toContain('discovery')
  expect(host.askDb.listPending()).toEqual([])
})

it('keeps asking under an allow rule, and never asks under a refuse rule', async () => {
  const { harness, run, read } = await setup()
  const { rawYaml } = await read('feature')
  const rule = (effect: 'allow' | 'refuse') =>
    harness.stores.rules.add(
      {
        text: `${effect} plugin actions`,
        kind: 'action',
        action: { verb: 'plugins.runAction', effect },
        scope: { kind: 'global', id: null }
      },
      'user'
    )
  const edit = { id: 'feature', expectedRevision: 1, yaml: edited(rawYaml) }

  rule('allow')
  const held = refusal(run('definitions_save', edit))
  const { askId, text } = await card()
  expect(text).toContain('Changes you review first always ask.')
  await answer(askId, false, DESKTOP)
  await held

  rule('refuse')
  const refused = await refusal(run('definitions_save', edit))
  expect(refused.message).toContain('A rule refuses this.')
  expect(host.askDb.listPending()).toEqual([])
  expect((await read('feature')).revision).toBe(1)
})

it.each([
  ['fails', () => Promise.reject(new Error('listing unavailable'))],
  ['leaves the project out', () => []]
])('never saves unreviewed under an allow rule when the listing %s', async (_case, listing) => {
  const { harness, run, read } = await setup()
  const { rawYaml } = await read('feature')
  harness.stores.rules.add(
    {
      text: 'allow plugin actions',
      kind: 'action',
      action: { verb: 'plugins.runAction', effect: 'allow' },
      scope: { kind: 'global', id: null }
    },
    'user'
  )
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'plugins.listActions', listing)

  const edit = { id: 'feature', expectedRevision: 1, yaml: edited(rawYaml) }
  await expect(run('definitions_save', edit)).rejects.toThrow('review_required')
  const forged = await refusal(
    harness.gate.invoke(SESSION_ID, {
      verb: 'plugins.runAction',
      args: {
        pluginKey: PLUGIN.pluginKey,
        generation: GENERATION,
        projectKey: PROJECT,
        version: 1,
        name: 'definitions_save',
        input: edit,
        reviewed: true
      }
    })
  )
  expect(forged.code).toBe('invalid_args')
  expect(host.askDb.listPending()).toEqual([])
  expect((await read('feature')).revision).toBe(1)
})

it('lists writes you review first before others when they do not all fit, since only those need the listing', async () => {
  const { avatarPreviewActions: _previews, ...contributes } = PLUGIN.manifest.contributes
  const other = {
    ...PLUGIN,
    pluginKey: 'quirky.other',
    manifest: { ...PLUGIN.manifest, contributes }
  }
  const host: Parameters<typeof listAvatarActions>[0] = {
    options: { projectId: PROJECT },
    whenReady: async () => {},
    getDiscovered: () => [other, PLUGIN],
    findValidPlugin: () => null,
    activationState: () => 'approved',
    invokeCommand: async () => ({
      skill: { name: 'tools', instructions: 'Tools.' },
      tools: [
        {
          name: 'definitions_save',
          description: 'Save',
          inputSchema: { type: 'object', properties: {}, note: 'x'.repeat(300_000) }
        }
      ]
    })
  }

  expect((await listAvatarActions(host, SESSION_ID)).map(({ pluginKey }) => pluginKey)).toEqual([
    PLUGIN.pluginKey
  ])
})
