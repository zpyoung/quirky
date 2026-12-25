import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { FakeWorkstreamsProvider } from './contracts/fake-workstreams-provider'
import plugin from './worker'

const manifest = JSON.parse(readFileSync(new URL('../quirky-plugin.json', import.meta.url), 'utf8'))
const cleanups: (() => void)[] = []
afterEach(() => {
  plugin.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

async function setup(projectKey: string) {
  const dir = mkdtempSync(join(tmpdir(), 'pipelines-avatar-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const scopes = new FakeWorkstreamsProvider()
  // SAFETY: this partial test context supplies every port used by the registered tools exercised below.
  const context = {
    invocation: { kind: 'avatar', subject: 'a'.repeat(64), projectKeys: [projectKey] },
    profile: { directory: async () => ({ path: dir, generation: 'current' }) },
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        detached: [],
        projects: projectKey.startsWith('project:')
          ? [{ id: projectKey.slice('project:'.length), displayName: 'Avatar', sourceRepoIds: [] }]
          : [],
        folders: projectKey.startsWith('folder:')
          ? [{ id: projectKey.slice('folder:'.length), name: 'Design', projectGroupId: null }]
          : [],
        repos: [],
        groups: [],
        worktrees: []
      })
    },
    requests: {
      send: async (req: { projectKey: string; name: string; input: unknown }) => ({
        available: true,
        result: scopes.handle(req.projectKey, req.name, req.input)
      })
    },
    executionSnapshots: {
      readState: async () => ({ state: 'folder', activeSessions: 0 })
    }
  } as unknown as Context
  const invoke = await preparePlugin(plugin, [
    ...manifest.contributes.commands.map((command: { id: string }) => command.id),
    ...manifest.contributes.provides.map((provider: { handler: string }) => provider.handler),
    ...manifest.contributes.liveResources.map((resource: { handler: string }) => resource.handler)
  ])
  const catalog = z
    .object({
      skill: z.object({ name: z.string(), instructions: z.string() }),
      tools: z.array(
        z.object({
          name: z.string(),
          description: z.string(),
          inputSchema: z.object({
            type: z.literal('object'),
            properties: z.record(z.string(), z.unknown())
          })
        })
      )
    })
    .parse(await invoke('tools.dispatch', context, { method: 'list', projectKey }))
  const call = async (name: string, input: Record<string, unknown>) => {
    expect(manifest.requires.avatarActions).toBe(1)
    expect(manifest.contributes.avatarActions).toContain(name)
    expect(catalog.tools.some((tool) => tool.name === name)).toBe(true)
    return z
      .discriminatedUnion('ok', [
        z.object({ ok: z.literal(true), value: z.json() }),
        z.object({ ok: z.literal(false), code: z.string(), message: z.string() })
      ])
      .parse(await invoke('tools.dispatch', context, { method: 'call', projectKey, name, input }))
  }
  return { scopes, context, invoke, call, catalog }
}

it('lets the avatar apply, inspect and stop a pipeline on an existing workstream without bypassing stage approval', async () => {
  const projectKey = 'project:avatar'
  const { scopes, call, context, invoke, catalog } = await setup(projectKey)
  const applyTool = catalog.tools.find((tool) => tool.name === 'runs_apply')
  expect(applyTool?.description).toMatch(/scopeId.*workstream's id/)
  const scopeParameter = z
    .object({ description: z.string() })
    .parse(applyTool?.inputSchema.properties.scopeId)
  expect(scopeParameter.description).toMatch(/workstream's id.*workstreams_list.*workstreams_show/)
  expect(scopeParameter.description).toMatch(/not a workspace id/)
  expect(catalog.skill.instructions).toMatch(/workstream's id as scopeId to runs_apply/)
  scopes.seedScope({
    scopeId: 'ws-checkout',
    projectKey,
    members: [
      {
        memberKey: 'design',
        workspaceId: 'folder:design',
        hostId: 'local',
        repoId: null,
        label: 'Design',
        kind: 'folder',
        ownership: 'attached',
        remote: false
      }
    ]
  })
  expect(await call('definitions_create', { id: 'design', starter: 'blank' })).toMatchObject({
    ok: true,
    value: { id: 'design', revision: 1 }
  })
  const input = { operationId: 'apply-design', scopeId: 'ws-checkout', pipelineId: 'design' }
  const applied = await call('runs_apply', input)
  expect(applied).toMatchObject({
    ok: true,
    value: { scopeId: 'ws-checkout', status: 'running', currentStageId: 'work' }
  })
  const {
    value: { runId }
  } = z.object({ value: z.object({ runId: z.string() }) }).parse(applied)
  expect(await call('runs_apply', input)).toMatchObject({ ok: true, value: { runId } })
  expect(await call('stage_advance', { runId, stageId: 'work' })).toMatchObject({
    ok: true,
    value: { outcome: 'needs-approval' }
  })
  expect(await call('runs_get', { runId })).toMatchObject({ ok: true, value: { run: { runId } } })
  expect(await call('runs_stop', { runId })).toMatchObject({
    ok: true,
    value: { runId, status: 'stopped' }
  })
  expect(await call('runs_get', { runId })).toMatchObject({
    ok: true,
    value: { run: { status: 'stopped' } }
  })
  await expect(
    invoke('tools.dispatch', context, {
      method: 'call',
      projectKey: 'project:other',
      name: 'definitions_create',
      input: { id: 'denied' }
    })
  ).rejects.toThrow('scope_denied')
})

it('preserves remote folder targeting and folder pipeline restrictions for avatar one-off runs', async () => {
  const projectKey = 'folder:design'
  const { call, scopes } = await setup(projectKey)
  await call('definitions_create', { id: 'design', starter: 'blank' })
  expect(
    await call('one_off_preflight', { workspaceId: 'folder:design', hostId: 'ssh:build' })
  ).toMatchObject({
    ok: true,
    value: {
      workspaceKind: 'folder',
      pipelines: expect.arrayContaining([
        expect.objectContaining({ id: 'bug-fix', available: false, blockedReason: 'needs-git' }),
        expect.objectContaining({ id: 'design', available: true })
      ])
    }
  })
  const input = {
    operationId: 'one-off-design',
    workspaceId: 'folder:design',
    hostId: 'ssh:build',
    pipelineId: 'design',
    goal: 'Review the design'
  }
  const started = await call('one_off_start', input)
  expect(started).toMatchObject({
    ok: true,
    value: {
      status: 'started',
      run: { oneOff: { hostId: 'ssh:build', goal: 'Review the design' } }
    }
  })
  const {
    value: {
      run: { runId, scopeId }
    }
  } = z
    .object({ value: z.object({ run: z.object({ runId: z.string(), scopeId: z.string() }) }) })
    .parse(started)
  expect(scopes.handle(projectKey, 'scope.get', { scopeId })).toMatchObject({
    found: true,
    snapshot: {
      members: [expect.objectContaining({ workspaceId: 'folder:design', hostId: 'ssh:build' })]
    }
  })
  expect(await call('one_off_start', input)).toMatchObject({ ok: true, value: { run: { runId } } })
  expect(await call('runs_stop', { runId })).toMatchObject({
    ok: true,
    value: { status: 'stopped' }
  })
})

const YAML_OF = z.object({ value: z.object({ rawYaml: z.string() }) })
const LINES_OF = z.object({
  ok: z.literal(true),
  value: z.object({ title: z.string(), recordId: z.string(), lines: z.array(z.string()) })
})

it('previews a definition change without saving it, and refuses what the library would refuse', async () => {
  const { call } = await setup('project:avatar')
  const { rawYaml } = YAML_OF.parse(await call('definitions_get', { id: 'feature' })).value
  const save = (yaml: string, expectedRevision = 1) =>
    call('definitions_preview', {
      action: 'definitions_save',
      input: { id: 'feature', expectedRevision, yaml }
    })

  const { value } = LINES_OF.parse(
    await save(
      rawYaml.replace(
        'check: tests-pass',
        'check: tests-pass\n      command: |\n        pnpm lint\n        pnpm test'
      )
    )
  )
  expect(value).toMatchObject({ title: 'Feature', recordId: 'feature' })
  expect(value.lines).toEqual(
    expect.arrayContaining([
      '+        pnpm lint',
      '- stage "implement" check: each repository\'s own test command',
      '+ stage "implement" check: "pnpm lint\\npnpm test\\n"',
      'task issues: still "feature"'
    ])
  )

  const endings = await save(rawYaml.replace('name: Feature', 'name: Mine').replace(/\n/g, '\r\n'))
  expect(LINES_OF.parse(endings).value.lines).toEqual(
    expect.arrayContaining(['+name: Mine', 'Line endings change too.'])
  )

  for (const [refused, code, message] of [
    [save(rawYaml), 'no_change', 'already has this YAML'],
    [save(rawYaml, 2), 'revision_conflict', 'is at revision 1, not 2'],
    [save(rawYaml.replace('  - task', '  - task\n  - bug')), 'invalid_definition', 'bug-fix'],
    [save(rawYaml.replace('id: feature', 'id: other')), 'invalid_definition', '"feature"']
  ] as const) {
    expect(await refused).toMatchObject({
      ok: false,
      code,
      message: expect.stringContaining(message)
    })
  }
  expect(await call('definitions_revisions', { id: 'feature' })).toMatchObject({
    value: [{ revision: 1 }]
  })
})

it('archives, lists and restores a definition, and explains what it resolves to', async () => {
  const { call } = await setup('project:avatar')
  expect(await call('definitions_archive', { id: 'bug-fix', expectedRevision: 1 })).toMatchObject({
    ok: true,
    value: { revision: 2 }
  })
  expect(await call('definitions_list', {})).toMatchObject({ value: [{ id: 'feature' }] })
  expect(await call('definitions_list', { includeArchived: true })).toMatchObject({
    value: [{ id: 'bug-fix' }, { id: 'feature' }]
  })
  expect(
    await call('definitions_restore', { id: 'bug-fix', expectedRevision: 2, targetRevision: 1 })
  ).toMatchObject({ ok: true, value: { revision: 3, archivedAt: null } })
  expect(await call('definitions_get', { id: 'bug-fix' })).toMatchObject({
    value: {
      explanation: {
        startsByDefaultFor: ['bug'],
        needsGit: true,
        commands: [
          'stage "reproduce" check: the failing test the agent declares',
          'stage "fix" check: the locked failing test, on the base commit and now'
        ],
        notChecked: expect.stringContaining('skill is installed')
      }
    }
  })
})

it('keeps edits of saved definitions from callers that show the owner no approval', async () => {
  const { context, invoke } = await setup('project:avatar')
  const script: Context = {
    ...context,
    invocation: { kind: 'local-cli', subject: 'script', projectKeys: ['project:avatar'] }
  }
  const dispatch = (input: Record<string, unknown>) =>
    invoke('tools.dispatch', script, { projectKey: 'project:avatar', ...input })
  const listed = z
    .object({ tools: z.array(z.object({ name: z.string() })) })
    .parse(await dispatch({ method: 'list' }))
    .tools.map(({ name }) => name)
  expect(listed).toContain('definitions_preview')
  for (const name of ['definitions_save', 'definitions_archive', 'definitions_restore']) {
    expect(listed).not.toContain(name)
    expect(
      await dispatch({ method: 'call', name, input: { id: 'feature', expectedRevision: 1 } })
    ).toMatchObject({ ok: false, code: 'owner_only' })
  }
})
