import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Command, Context } from '@quirky/plugin-sdk'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import type { listAvatarActions } from '../plugins/plugin-avatar-actions'
import { invokePluginCommand } from '../plugins/plugin-command-invocation'
import type { PluginService } from '../plugins/plugin-service'
import { eraseRpcMethods, type RpcContext } from '../runtime/rpc/core'
import { PLUGIN_METHODS, setPluginServiceForRpc } from '../runtime/rpc/methods/plugins'
import { AvatarGateError } from './avatar-gate'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { createGateHarness, SESSION_ID, userTurn } from './avatar-gate.test-fixture'

// each plugin's generation from the round 13 listing; the card the user said yes to (0121.yml) carried the Issues one
const GENERATIONS = {
  issues: '6ea2380b-f089-4617-b751-1978ff4fa7db',
  pipelines: '28f32dfb-0656-4578-bd38-cffd908170e5',
  workstreams: '3bfe2e48-f779-4842-aba8-e83e124ffc71'
} as const
const ISSUES_GENERATION = GENERATIONS.issues
const GENERATION = GENERATIONS.workstreams
const PROJECT = 'project:github:zpyoung/workday-digest-service'
// the practice profile grants Issues, Pipelines and Workstreams to seven projects
const PROJECTS = [
  PROJECT,
  'project:github:zpyoung/workday-digest-web',
  'project:github:zpyoung/group-chat',
  'project:github:zpyoung/pando',
  'project:github:zpyoung/quirky',
  'project:github:zpyoung/runewright',
  'project:github:zpyoung/shopscout'
]
const LAST = PROJECTS.at(-1) ?? PROJECT
const ASKED =
  "And the digest: start a workstream so I can give a repository my own name, and that name shows everywhere instead of the real one. Service and web, one other agent reviews, merge both when green, and tell me when I can try it. First check I don't already have it."
const cleanups: (() => void)[] = []

type LoadedPlugin = {
  prepare(registry: {
    command(id: string, handler: Command): void
    on(): void
    workflow(): void
  }): Promise<void> | void
  dispose?(): void
}
// a computed specifier keeps the plugin's sources out of this project's file list; vitest still loads the real worker
const WORKSTREAMS_WORKER = '../../../plugins/workstreams/src/worker'
const workstreamsPlugin: LoadedPlugin = (await import(/* @vite-ignore */ WORKSTREAMS_WORKER))
  .default
const ISSUES_TOOLS = '../../../plugins/issues/src/tools'
const issuesTools: {
  runTool(caller: Context['invocation'], raw: unknown, run: () => Promise<unknown>): unknown
} = await import(/* @vite-ignore */ ISSUES_TOOLS)
const PIPELINES_TOOLS = '../../../plugins/pipelines/src/pipeline-tool-definitions'
const pipelinesTools: { PIPELINE_TOOL_DEFINITIONS: unknown[] } = await import(
  /* @vite-ignore */ PIPELINES_TOOLS
)

afterEach(() => {
  setPluginServiceForRpc(null)
  workstreamsPlugin.dispose?.()
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

async function setup(asked = ASKED) {
  vi.stubEnv('QUIRKY_PLUGIN_PROJECT_ID', undefined)
  const directory = mkdtempSync(join(tmpdir(), 'avatar-workstreams-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  const manifestOf = (id: string) =>
    pluginManifestSchema.parse({
      ...JSON.parse(
        readFileSync(new URL(`../../../plugins/${id}/quirky-plugin.json`, import.meta.url), 'utf8')
      ),
      engines: { quirky: '>=2.0.0' }
    })
  const pluginOf = (id: keyof typeof GENERATIONS) => ({
    pluginKey: `quirky.${id}`,
    rootDir: `/${id}`,
    manifest: manifestOf(id),
    consentFingerprint: 'approved',
    contentHash: null,
    isDev: false,
    generation: GENERATIONS[id],
    projectScopes: PROJECTS
  })
  const plugins = (['issues', 'pipelines', 'workstreams'] as const).map(pluginOf)
  const launch = vi.fn<Context['sessions']['launch']>(async () => ({
    status: 'started',
    sessionId: 'coordinator-1',
    surface: 'chat',
    agent: 'claude',
    model: null,
    startedAt: new Date(0).toISOString()
  }))
  const context = (invocation: Context['invocation']): Context => {
    // SAFETY: workstreams_create and the tool list use only these context ports.
    return {
      invocation,
      projects: {
        catalog: async () => ({
          approved: PROJECTS,
          projects: [],
          repos: [],
          worktrees: [],
          folders: [],
          groups: [],
          detached: []
        })
      },
      profile: { directory: async () => ({ path: directory, generation: GENERATION }) },
      workspaces: {
        createFolder: async () => ({
          status: 'created',
          workspaceId: 'folder:repo-names-home',
          hostId: 'local',
          path: join(directory, 'home'),
          createdFiles: []
        })
      },
      sessions: { launch }
    } as unknown as Context
  }
  const commands = new Map<string, Command>()
  await workstreamsPlugin.prepare({
    command: (id, handler) => {
      commands.set(id, handler)
    },
    on: () => {},
    workflow: () => {}
  })
  // Issues and Pipelines answer the listing with their real tool definitions; Workstreams runs its worker
  const run = async (
    pluginKey: string,
    id: string,
    args: unknown,
    invocation: Context['invocation']
  ) => {
    if (pluginKey === 'quirky.issues') {
      return issuesTools.runTool(invocation, args, async () => null)
    }
    if (pluginKey === 'quirky.pipelines') {
      return {
        skill: { name: 'quirky-pipelines', instructions: 'Manage pipelines.' },
        tools: pipelinesTools.PIPELINE_TOOL_DEFINITIONS
      }
    }
    const handler = commands.get(id)
    if (!handler) {
      throw new Error(`No registered Workstreams command ${id}`)
    }
    return handler(context(invocation), args)
  }
  const host: Parameters<typeof listAvatarActions>[0] = {
    options: { projectId: process.env.QUIRKY_PLUGIN_PROJECT_ID },
    whenReady: async () => {},
    getDiscovered: () => plugins,
    findValidPlugin: (key) => plugins.find(({ pluginKey }) => pluginKey === key) ?? null,
    activationState: () => 'approved',
    invokeCommand: (key, command, input, caller) => {
      const current = plugins.find(({ pluginKey }) => pluginKey === key)
      if (!current) {
        throw new Error(`No plugin ${key}`)
      }
      return invokePluginCommand(
        {
          ensure: async () => ({
            commands: current.manifest.contributes.commands.map(({ id }) => id),
            invokeCommand: (id, args, invocation) => run(key, id, args, invocation),
            deliverEvent: vi.fn(),
            lastActivityAt: () => 0,
            inFlightCount: () => 0,
            dispose: async () => {},
            kill: vi.fn(),
            onExit: vi.fn()
          })
        },
        () => current,
        key,
        command,
        input,
        caller
      )
    }
  }
  const harness = createGateHarness(userTurn(asked))
  cleanups.push(() => harness.stores.database.close())
  // SAFETY: these RPC handlers only use the action ports implemented by this host fixture.
  setPluginServiceForRpc(host as PluginService)
  // SAFETY: action handlers use only the transport caller and never access the runtime.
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
  return { harness, launch }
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

const action = (name: string, input: Record<string, unknown>, projectKey = PROJECT) => ({
  verb: 'plugins.runAction',
  args: {
    pluginKey: 'quirky.workstreams',
    generation: GENERATION,
    projectKey,
    version: 1,
    name,
    input
  }
})

it('lists every Workstreams action for each of the seven granted projects', async () => {
  const { harness } = await setup()
  const { result } = await harness.gate.invoke(SESSION_ID, {
    verb: 'plugins.listActions',
    args: {}
  })
  const listed = z
    .array(z.looseObject({ pluginKey: z.string(), projectKey: z.string(), name: z.string() }))
    .parse(result)
  for (const projectKey of PROJECTS) {
    const workstreams = listed.filter(
      (entry) => entry.pluginKey === 'quirky.workstreams' && entry.projectKey === projectKey
    )
    expect(workstreams.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'workstreams_create',
        'workstreams_summary_set',
        'workstreams_close_commit'
      ])
    )
    expect(workstreams.every((entry) => entry.listedInFull === true)).toBe(true)
  }
})

it.each([PROJECT, LAST])(
  'sends a guessed workstream action in %s back to the avatar instead of putting a doomed card to the user',
  async (projectKey) => {
    const { harness, launch } = await setup()
    harness.floor.outcome = 'approved'

    const guessed = await refusal(harness.gate.invoke(SESSION_ID, action('create', {}, projectKey)))
    expect(guessed.code).toBe('invalid_args')
    expect(guessed.message).toContain('no action named "create"')
    expect(guessed.message).toContain('workstreams_create')

    const empty = await refusal(
      harness.gate.invoke(SESSION_ID, action('workstreams_create', {}, projectKey))
    )
    expect(empty.code).toBe('invalid_args')
    expect(empty.message).toContain('Fix the fields before retrying: name')

    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.calls.some((call) => call.method === 'plugins.runAction')).toBe(false)
    expect(launch).not.toHaveBeenCalled()
  }
)

it.each([PROJECT, LAST])(
  'starts and then steers the workstream in %s once the user says yes',
  async (projectKey) => {
    const { harness, launch } = await setup()
    harness.floor.outcome = 'approved'

    const created = await harness.gate.invoke(
      SESSION_ID,
      action(
        'workstreams_create',
        { name: 'Repository custom names', goal: ASKED, launchOrchestrator: true },
        projectKey
      )
    )
    const workstream = z
      .looseObject({
        ok: z.literal(true),
        value: z.looseObject({ id: z.string(), name: z.string() })
      })
      .parse(created.result).value
    expect(workstream.name).toBe('Repository custom names')
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    expect(launch.mock.calls[0]?.[0]).toMatchObject({
      projectKey,
      workspaceId: 'folder:repo-names-home',
      prompt: ASKED
    })

    const holds = harness.floor.holds.length
    const steered = await harness.gate.invoke(
      SESSION_ID,
      action(
        'workstreams_summary_set',
        {
          id: workstream.id,
          stand: 'Service and web branches are open',
          next: 'One other agent reviews, then merge both when green',
          reason: 'Owner asked for a review before merging'
        },
        projectKey
      )
    )
    expect(harness.floor.holds.length).toBe(holds + 1)
    expect(steered.result).toMatchObject({ ok: true })
  }
)

type Attempt = { name: string; generation: string; input: Record<string, unknown> }

// acts like the avatar: each retry uses only what the previous refusal said
function retryFrom(message: string, previous: Attempt): Attempt {
  const next = { ...previous }
  const listed = /Its listed actions are: ([^.]+)\./u.exec(message)
  if (listed) {
    const guess = listed[1].split(', ').find((name) => name.endsWith(`_${previous.name}`))
    if (guess) {
      next.name = guess
    }
  }
  const generation = /(?:current generation is|is at generation) ([0-9a-f-]{36})/u.exec(message)
  if (generation) {
    next.generation = generation[1]
  }
  const schema = /Its input schema is (\{.*\})$/su.exec(message)
  if (schema) {
    const { properties, required } = z
      .object({
        properties: z.record(z.string(), z.unknown()),
        required: z.array(z.string()).default([])
      })
      .parse(JSON.parse(schema[1]))
    const wanted: Record<string, unknown> = {
      name: 'Repository custom names',
      goal: ASKED,
      launchOrchestrator: true
    }
    expect(required.every((field) => field in wanted)).toBe(true)
    next.input = Object.fromEntries(Object.entries(wanted).filter(([field]) => field in properties))
  }
  return next
}

it.each([
  ['the round 13 call', { name: 'create', generation: ISSUES_GENERATION, input: {} }],
  [
    'the listed name with the Issues generation',
    { name: 'workstreams_create', generation: ISSUES_GENERATION, input: {} }
  ]
])(
  'recovers from %s through the refusals alone and starts the workstream on yes',
  async (_case, first: Attempt) => {
    const { harness, launch } = await setup()
    harness.floor.outcome = 'approved'
    let attempt = first
    const refusals: string[] = []
    let result: unknown = null
    for (let tries = 0; tries < 4 && result === null; tries++) {
      try {
        result = (
          await harness.gate.invoke(SESSION_ID, {
            verb: 'plugins.runAction',
            args: { pluginKey: 'quirky.workstreams', projectKey: PROJECT, version: 1, ...attempt }
          })
        ).result
      } catch (caught) {
        if (!(caught instanceof AvatarGateError)) {
          throw caught
        }
        expect(caught.code).toBe('invalid_args')
        expect(caught.message.length).toBeLessThan(50_000)
        expect(harness.floor.holds).toEqual([])
        refusals.push(caught.message)
        attempt = retryFrom(caught.message, attempt)
      }
    }
    expect(refusals.length).toBeGreaterThan(0)
    expect(attempt).toMatchObject({ name: 'workstreams_create', generation: GENERATION })
    expect(harness.floor.holds).toHaveLength(1)
    expect(result).toMatchObject({ ok: true, value: { name: 'Repository custom names' } })
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    expect(launch.mock.calls[0]?.[0]).toMatchObject({ projectKey: PROJECT, prompt: ASKED })
  }
)

// round 32: the listing was cut, so the avatar never saw a generation (w211-too-large.yml)
const CANCEL_ASKED =
  'Two Roundtable issues for making chats stand out is one too many. Decide which one goes, and cancel it yourself, not through an agent.'
const ROUNDTABLE = 'project:github:zpyoung/group-chat'
const PLACEHOLDER_GENERATION = '00000000-0000-0000-0000-000000000000'

it('cancels an issue from a cut listing through the refusals of guessed Issues calls alone', async () => {
  const { harness } = await setup(CANCEL_ASKED)
  harness.floor.outcome = 'approved'
  const issues = (name: string, generation: string, input: Record<string, unknown>) => ({
    verb: 'plugins.runAction',
    args: {
      pluginKey: 'quirky.issues',
      generation,
      projectKey: ROUNDTABLE,
      version: 1,
      name,
      input
    }
  })
  const cancel = { id: 'WRK5-22', status: 'canceled', cancelReason: 'duplicate', ifRevision: 1 }

  let generation = ''
  for (const [name, input] of [
    ['show', { id: 'WRK5-22' }],
    ['update', cancel]
  ] as const) {
    const guessed = await refusal(
      harness.gate.invoke(SESSION_ID, issues(name, PLACEHOLDER_GENERATION, input))
    )
    expect(guessed.code).toBe('invalid_args')
    expect(guessed.message).toContain('No action ran.')
    expect(guessed.message).toContain(`is at generation ${ISSUES_GENERATION}`)
    expect(guessed.message).toContain('Its input schema is {')
    if (name === 'show') {
      generation = /is at generation ([0-9a-f-]{36})/u.exec(guessed.message)?.[1] ?? ''
    }
  }
  expect(harness.floor.holds).toEqual([])
  expect(harness.rpc.calls.some((call) => call.method === 'plugins.runAction')).toBe(false)

  expect(generation).toBe(ISSUES_GENERATION)
  // the fixture's Issues worker has no store, so only reaching the card matters here
  await harness.gate.invoke(SESSION_ID, issues('update', generation, cancel)).catch(() => null)
  expect(harness.floor.holds).toHaveLength(1)
})
