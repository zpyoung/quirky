import { describe, expect, it } from 'vitest'
import {
  PLUGIN_COMMAND_LIMIT,
  PLUGIN_ID_MAX_LENGTH,
  PLUGIN_SERVICE_LIMIT,
  parsePluginManifest,
  pluginManifestSchema
} from './plugin-manifest'

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    manifestVersion: 1,
    id: 'demo',
    publisher: 'quirky-samples',
    name: 'Demo',
    version: '1.0.0',
    engines: { quirky: '>=1.0.0' },
    pluginApi: 1,
    contributes: { panels: [], commands: [], events: [] },
    capabilities: [],
    ...overrides
  }
}

describe('pluginManifestSchema boundaries', () => {
  it('accepts documented dotted command namespaces with camel-case actions', () => {
    const result = parsePluginManifest(
      manifest({
        main: 'main.mjs',
        contributes: {
          panels: [],
          commands: [{ id: 'jupyter.restartKernel', title: 'Restart kernel' }],
          events: []
        }
      })
    )

    expect(result).toMatchObject({ ok: true })
  })

  it('rejects oversized identities and invalid semantic versions', () => {
    expect(parsePluginManifest(manifest({ id: 'a'.repeat(PLUGIN_ID_MAX_LENGTH + 1) })).ok).toBe(
      false
    )
    expect(parsePluginManifest(manifest({ version: '01.0.0' })).ok).toBe(false)
    expect(parsePluginManifest(manifest({ version: '1.0' })).ok).toBe(false)
    expect(parsePluginManifest(manifest({ version: '1.0.0-01' })).ok).toBe(false)
    expect(parsePluginManifest(manifest({ version: '1.0.0-alpha.1+build.5' })).ok).toBe(true)
  })

  it('rejects duplicate contribution ids', () => {
    const parsed = pluginManifestSchema.safeParse(
      manifest({
        main: 'main.mjs',
        contributes: {
          panels: [
            { id: 'dashboard', title: 'One', entry: 'one.html' },
            { id: 'dashboard', title: 'Two', entry: 'two.html' }
          ],
          commands: [
            { id: 'run', title: 'One' },
            { id: 'run', title: 'Two' }
          ],
          events: []
        }
      })
    )

    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      expect(parsed.error.issues.map((issue) => issue.message)).toEqual(
        expect.arrayContaining(['duplicate panels id: dashboard', 'duplicate commands id: run'])
      )
    }
  })

  it('caps contribution arrays before they reach renderer or worker registries', () => {
    const commands = Array.from({ length: PLUGIN_COMMAND_LIMIT + 1 }, (_, index) => ({
      id: `command-${index}`,
      title: `Command ${index}`
    }))
    expect(
      parsePluginManifest(
        manifest({
          main: 'main.mjs',
          contributes: { panels: [], commands, events: [] }
        })
      ).ok
    ).toBe(false)
  })
})

describe('workflow panels', () => {
  const workflow = manifest({
    pluginApi: 2,
    main: 'worker.mjs',
    requires: { commands: 1, 'chat.workflows': 1 },
    capabilities: [{ kind: 'chat:context' }, { kind: 'chat:render' }, { kind: 'chat:effects' }],
    contributes: {
      chatWorkflows: [
        {
          id: 'check-in',
          slashCommand: 'check-in',
          title: 'Check in',
          handler: 'check-in.update',
          schemaVersion: 1,
          surfaces: ['composer', 'transcript'],
          tools: [{ id: 'note', input: 'text', description: 'Record a note' }]
        }
      ]
    }
  })
  const panel = { workflowId: 'check-in', entry: 'ui\\check-in.html' }

  it('accepts workflow HTML without contributing a plugin tab or requiring a new contract', () => {
    expect(parsePluginManifest(workflow).ok).toBe(true)
    expect(parsePluginManifest({ ...workflow, workflowPanels: [panel] })).toMatchObject({
      ok: true,
      manifest: {
        workflowPanels: [{ workflowId: 'check-in', entry: 'ui/check-in.html' }],
        contributes: { panels: [] }
      }
    })
  })

  it('rejects ambiguous or undeclared workflow bindings and unsafe entries', () => {
    for (const workflowPanels of [
      [panel, panel],
      [{ ...panel, workflowId: 'unknown' }],
      [{ ...panel, entry: '../check-in.html' }],
      [{ ...panel, entry: 'ui/check-in.js' }],
      [{ ...panel, entry: '.git\\check-in.html' }],
      [{ ...panel, commands: ['run'] }]
    ]) {
      expect(parsePluginManifest({ ...workflow, workflowPanels })).toMatchObject({ ok: false })
    }
    expect(parsePluginManifest(manifest({ workflowPanels: [panel] }))).toMatchObject({
      ok: false
    })
  })
})

function service(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'hub-server', command: 'node', ...overrides }
}

function withServices(
  services: unknown[],
  capabilities: unknown[] = [{ kind: 'service' }]
): Record<string, unknown> {
  return manifest({
    contributes: { panels: [], commands: [], events: [], services },
    capabilities
  })
}

describe('panel location and service contributions', () => {
  it('leaves panel location unset for the sidebar default and accepts main', () => {
    const result = parsePluginManifest(
      manifest({
        contributes: {
          panels: [
            { id: 'a', title: 'A', entry: 'a.html' },
            { id: 'b', title: 'B', entry: 'b.html', location: 'main' }
          ]
        }
      })
    )

    expect(result.ok && result.manifest.contributes.panels.map((p) => p.location)).toEqual([
      undefined,
      'main'
    ])
    expect(
      parsePluginManifest(
        manifest({
          contributes: { panels: [{ id: 'a', title: 'A', entry: 'a.html', location: 'floating' }] }
        })
      ).ok
    ).toBe(false)
  })

  it('leaves services unset when absent and fills service defaults', () => {
    const empty = parsePluginManifest(manifest())
    expect(empty.ok && empty.manifest.contributes.services).toBeUndefined()

    const parsed = parsePluginManifest(withServices([service()]))
    expect(parsed.ok && parsed.manifest.contributes.services?.[0]).toMatchObject({
      args: [],
      env: [],
      start: 'startup'
    })
  })

  it('requires the service capability for a non-empty services list', () => {
    const result = parsePluginManifest(withServices([service()], []))

    expect(result.ok).toBe(false)
    expect(!result.ok && result.error).toContain('service capability required')
  })

  it('enforces service count, id and port bounds', () => {
    const tooMany = Array.from({ length: PLUGIN_SERVICE_LIMIT + 1 }, (_, i) =>
      service({ id: `svc-${i}` })
    )
    expect(parsePluginManifest(withServices(tooMany)).ok).toBe(false)
    expect(parsePluginManifest(withServices([service({ id: 'Bad_Id' })])).ok).toBe(false)
    expect(parsePluginManifest(withServices([service({ port: 1023 })])).ok).toBe(false)
    expect(parsePluginManifest(withServices([service({ port: 65536 })])).ok).toBe(false)
    expect(parsePluginManifest(withServices([service({ port: 'auto' })])).ok).toBe(true)
    expect(parsePluginManifest(withServices([service({ command: 'a\0b' })])).ok).toBe(false)
  })

  it('rejects duplicate service ids and duplicate numeric ports but allows several auto ports', () => {
    expect(parsePluginManifest(withServices([service(), service({ command: 'other' })])).ok).toBe(
      false
    )
    expect(
      parsePluginManifest(
        withServices([service({ port: 4892 }), service({ id: 'second', port: 4892 })])
      ).ok
    ).toBe(false)
    expect(
      parsePluginManifest(
        withServices([service({ port: 'auto' }), service({ id: 'second', port: 'auto' })])
      ).ok
    ).toBe(true)
  })

  it('accepts exact and prefix env patterns and rejects short or malformed ones', () => {
    const ok = (env: string[]): boolean => parsePluginManifest(withServices([service({ env })])).ok
    expect(ok(['HOME', 'API_KEY', 'HUB_*', 'AB_C*'])).toBe(true)
    expect(ok(['AB*'])).toBe(false)
    expect(ok(['*'])).toBe(false)
    expect(ok(['lower'])).toBe(false)
    expect(ok(['A*B'])).toBe(false)
    expect(ok(Array.from({ length: 65 }, (_, i) => `VAR_${i}`))).toBe(false)
  })

  it('requires health and events paths to start with a single slash', () => {
    const ok = (extra: Record<string, unknown>): boolean =>
      parsePluginManifest(withServices([service(extra)])).ok
    expect(ok({ health: { path: '/healthz' }, events: { path: '/events' } })).toBe(true)
    expect(ok({ health: { path: '//evil.test' } })).toBe(false)
    expect(ok({ events: { path: 'events' } })).toBe(false)
  })
})

it('negotiates API 2 contracts and limits panel reads to declared commands', () => {
  const v2 = manifest({
    pluginApi: 2,
    main: 'worker.mjs',
    requires: { commands: 1, storage: 1 },
    capabilities: [{ kind: 'storage' }, { kind: 'panel:invoke' }],
    contributes: {
      commands: [{ id: 'history.list', title: 'History' }],
      panelCommands: [{ id: 'history.list', access: 'read' }]
    }
  })
  expect(parsePluginManifest(v2)).toMatchObject({ ok: true })
  for (const overrides of [
    { pluginApi: 1 },
    { pluginApi: 3 },
    { requires: { storage: 2 } },
    { requires: { unknown: 1 } },
    { contributes: { panelCommands: [{ id: 'unknown', access: 'read' }] } }
  ]) {
    expect(parsePluginManifest({ ...v2, ...overrides })).toMatchObject({ ok: false })
  }
})

it('gives a worker secrets only when it asks for both the contract and the capability', () => {
  const parse = (requires: Record<string, number>, capabilities: { kind: string }[]) =>
    parsePluginManifest(
      manifest({
        pluginApi: 2,
        main: 'worker.mjs',
        requires: { commands: 1, ...requires },
        capabilities,
        contributes: { commands: [{ id: 'open', title: 'Open' }] }
      })
    ).ok
  expect(parse({ secrets: 1 }, [{ kind: 'secrets' }])).toBe(true)
  expect(parse({}, [{ kind: 'secrets' }])).toBe(false)
  expect(parse({ secrets: 1 }, [])).toBe(false)
})

it('lets a plugin review picked items only with the contract, the permission and a main panel', () => {
  const library = {
    pluginApi: 2,
    main: 'worker.mjs',
    requires: { projects: 1, invocation: 1, captures: 1 },
    capabilities: [{ kind: 'projects:read' }, { kind: 'captures:review' }],
    contributes: {
      panels: [{ id: 'library', title: 'Library', entry: 'library.html', location: 'main' }],
      captureReview: { panel: 'library', title: 'Save to Library' }
    }
  }
  expect(parsePluginManifest(manifest(library))).toMatchObject({ ok: true })
  for (const overrides of [
    { requires: { projects: 1, invocation: 1 } },
    { capabilities: [{ kind: 'projects:read' }] },
    { contributes: { panels: library.contributes.panels } },
    {
      contributes: {
        ...library.contributes,
        captureReview: { panel: 'other', title: 'Save to Library' }
      }
    }
  ]) {
    expect(parsePluginManifest(manifest({ ...library, ...overrides }))).toMatchObject({ ok: false })
  }
})

it.each([
  ['read what a project is doing', 'projectActivity', 'projectActivity:read'],
  ['read approved requirements', 'approvedRequirements', 'approvedRequirements:read'],
  ['read what became of chats', 'workEvidence', 'workEvidence:read'],
  ['open tabs in a workspace', 'workspaceTabs', 'workspaceTabs:open']
])('lets a plugin %s only with the contract and the permission', (_name, contract, kind) => {
  const reader = {
    pluginApi: 2,
    main: 'worker.mjs',
    requires: { projects: 1, invocation: 1, [contract]: 1 },
    capabilities: [{ kind: 'projects:read' }, { kind }]
  }
  expect(parsePluginManifest(manifest(reader))).toMatchObject({ ok: true })
  for (const overrides of [
    { requires: { projects: 1, invocation: 1 } },
    { capabilities: [{ kind: 'projects:read' }] },
    { requires: { [contract]: 1 }, capabilities: [{ kind }] }
  ]) {
    expect(parsePluginManifest(manifest({ ...reader, ...overrides }))).toMatchObject({
      ok: false
    })
  }
})

it('tells a plugin about panel sessions only where it learns who is calling', () => {
  const commands = [{ id: 'show', title: 'Show', internal: true }]
  const withSession = (requires: Record<string, number>) =>
    manifest({
      pluginApi: 2,
      main: 'worker.mjs',
      requires: { commands: 1, 'panels.session': 1, ...requires },
      capabilities: [],
      contributes: { commands }
    })
  expect(parsePluginManifest(withSession({ invocation: 1 }))).toMatchObject({ ok: true })
  expect(parsePluginManifest(withSession({}))).toMatchObject({ ok: false })
})

it('admits jobs.waits only beside jobs and a project grant', () => {
  const waits = (requires: Record<string, unknown>) =>
    parsePluginManifest(
      manifest({
        pluginApi: 2,
        main: 'worker.mjs',
        requires,
        capabilities: [{ kind: 'jobs:own' }, { kind: 'projects:read' }]
      })
    )

  expect(waits({ projects: 1, jobs: 1, 'jobs.waits': 1 })).toMatchObject({ ok: true })
  expect(waits({ projects: 1, 'jobs.waits': 1 })).toMatchObject({ ok: false })
  expect(waits({ jobs: 1, 'jobs.waits': 1 })).toMatchObject({ ok: false })
})

it('admits checks only beside durable waits and read access to pull requests', () => {
  const requires = { 'jobs.waits': 1, jobs: 1, projects: 1, pullRequests: 1, invocation: 1 }
  const checks = (kinds: string[], contracts: Record<string, number> = requires) =>
    parsePluginManifest(
      manifest({
        pluginApi: 2,
        main: 'worker.mjs',
        requires: { ...contracts, checks: 1 },
        capabilities: kinds.map((kind) => ({ kind }))
      })
    )

  const read = ['jobs:own', 'projects:read', 'pullRequests:read']
  expect(checks(read)).toMatchObject({ ok: true })
  expect(checks(['jobs:own', 'projects:read'])).toMatchObject({ ok: false })
  expect(checks(read, { jobs: 1, projects: 1, pullRequests: 1, invocation: 1 })).toMatchObject({
    ok: false
  })
})

it.each(['sessions.children', 'sessions.chats'])('admits %s only beside sessions', (contract) => {
  const manifestWith = (requires: Record<string, unknown>) =>
    parsePluginManifest(
      manifest({
        pluginApi: 2,
        main: 'worker.mjs',
        requires: { invocation: 1, projects: 1, [contract]: 1, ...requires },
        capabilities: [
          { kind: 'projects:read' },
          ...(requires.sessions ? [{ kind: 'sessions:manage' }] : [])
        ]
      })
    )

  expect(manifestWith({ sessions: 1 })).toMatchObject({ ok: true })
  expect(manifestWith({})).toMatchObject({ ok: false })
})

it.each(['sessions.limits', 'sessions.isolated', 'sessions.readOnly', 'sessions.continue'])(
  'admits %s only beside sessions.chats',
  (contract) => {
    const manifestWith = (requires: Record<string, unknown>) =>
      parsePluginManifest(
        manifest({
          pluginApi: 2,
          main: 'worker.mjs',
          requires: { invocation: 1, projects: 1, sessions: 1, [contract]: 1, ...requires },
          capabilities: [{ kind: 'projects:read' }, { kind: 'sessions:manage' }]
        })
      )

    expect(manifestWith({ 'sessions.chats': 1 })).toMatchObject({ ok: true })
    expect(manifestWith({})).toMatchObject({ ok: false })
  }
)

it('admits workspaces.discard only beside workspaces', () => {
  const discard = (requires: Record<string, unknown>, capabilities: unknown[]) =>
    parsePluginManifest(
      manifest({
        pluginApi: 2,
        main: 'worker.mjs',
        requires: { projects: 1, invocation: 1, 'workspaces.discard': 1, ...requires },
        capabilities: [{ kind: 'projects:read' }, ...capabilities]
      })
    )

  expect(discard({ workspaces: 1 }, [{ kind: 'workspaces:manage' }])).toMatchObject({ ok: true })
  expect(discard({}, [])).toEqual({
    ok: false,
    error: expect.stringContaining('workspaces.discard@1 requires workspaces@1')
  })
})

it('keeps a chat view built for another kit major readable, and no other contract', () => {
  const view = (requires: Record<string, unknown>) =>
    parsePluginManifest(
      manifest({
        pluginApi: 2,
        requires,
        capabilities: [{ kind: 'chatView:appCode' }],
        contributes: {
          chatViews: [{ id: 'board', title: 'Board', entry: 'view/a.mjs', defaultFor: [] }]
        }
      })
    )

  expect(view({ chatView: 1 })).toMatchObject({ ok: true })
  expect(view({ chatView: 2 })).toMatchObject({ ok: true })
  for (const chatView of [0, -1, 1.5, '2']) {
    expect(view({ chatView })).toMatchObject({ ok: false })
  }
  expect(view({ chatView: 2, commands: 2 })).toMatchObject({ ok: false })
})

describe.each([
  { opened: 'sidebar', access: 'projects' },
  { opened: 'search', access: 'search' }
])('workspace slots with $opened', ({ opened, access }) => {
  const requires = {
    commands: 1,
    invocation: 1,
    projects: 1,
    'panels.project': 1,
    'panels.slots': 1,
    'ui.slots': 1
  }
  const capabilities = [{ kind: 'panel:invoke' }, { kind: 'projects:read' }]
  const selector = { id: 'notes.read', title: 'Read project notes', internal: true }
  const slot = {
    id: 'notes.workspace',
    location: 'workspace',
    when: 'workspace',
    title: 'Notes',
    icon: 'list',
    panel: 'notes',
    command: 'notes.open',
    [opened]: { command: selector.id }
  }
  const contributes = {
    // Another projects selector keeps the ordinary panel slot valid if this reader is removed.
    commands: [
      { id: slot.command, title: 'Open notes' },
      { id: 'projects.list', title: 'List projects' },
      selector
    ],
    panelCommands: [
      { id: selector.id, access },
      { id: 'projects.list', access: 'projects' }
    ],
    panels: [{ id: 'notes', title: 'Notes', entry: 'notes.html', location: 'main' }],
    slots: [slot]
  }
  const definition = manifest({
    pluginApi: 2,
    main: 'worker.mjs',
    requires: { ...requires, [opened]: 1 },
    capabilities: [...capabilities, { kind: `${opened}:contribute` }],
    contributes
  })

  it.each(['workspace', 'folder', 'worktree'])('accepts the opt-in for %s slots', (when) => {
    const readerSlot = { ...slot, when }
    expect(
      parsePluginManifest({ ...definition, contributes: { ...contributes, slots: [readerSlot] } })
    ).toMatchObject({ ok: true, manifest: { contributes: { slots: [readerSlot] } } })
  })

  it('requires the versioned opt-in and explicit permission', () => {
    for (const overrides of [
      { requires },
      { requires: { ...requires, [opened]: 2 } },
      { capabilities },
      { contributes: { ...contributes, slots: [{ ...slot, [opened]: undefined }] } }
    ]) {
      expect(parsePluginManifest({ ...definition, ...overrides })).toMatchObject({ ok: false })
    }
    expect(
      parsePluginManifest(manifest({ capabilities: [{ kind: `${opened}:contribute` }] }))
    ).toMatchObject({ ok: false })
  })

  it.each([
    { location: 'status' },
    { when: 'always' },
    { panel: undefined },
    { [opened]: { command: selector.id, unknown: true } }
  ])('rejects unsupported placements and fields (%j)', (override) => {
    expect(
      parsePluginManifest({
        ...definition,
        contributes: { ...contributes, slots: [{ ...slot, ...override }] }
      })
    ).toMatchObject({ ok: false })
  })

  it('does not promote a public, undeclared, or conflicting command to a reader', () => {
    for (const override of [
      { commands: [...contributes.commands.slice(0, 2), { ...selector, internal: undefined }] },
      { panelCommands: contributes.panelCommands.slice(1) },
      {
        panelCommands: [
          { id: selector.id, access: 'project' },
          ...contributes.panelCommands.slice(1)
        ]
      },
      { slots: [{ ...slot, command: selector.id }] }
    ]) {
      expect(
        parsePluginManifest({ ...definition, contributes: { ...contributes, ...override } })
      ).toMatchObject({ ok: false })
    }
  })
})

describe('loopHistory@1', () => {
  const requires = { commands: 1, invocation: 1, projects: 1, loopHistory: 1 }
  const capabilities = [{ kind: 'projects:read' }, { kind: 'loopHistory:read' }]
  const definition = manifest({
    pluginApi: 2,
    main: 'worker.mjs',
    requires,
    capabilities,
    contributes: { commands: [{ id: 'audit', title: 'Audit', internal: true }] }
  })

  it('needs both the contract and the permission a person agrees to', () => {
    expect(parsePluginManifest(definition)).toMatchObject({ ok: true })
    const { loopHistory: _contract, ...withoutContract } = requires
    for (const overrides of [
      { requires: withoutContract },
      { capabilities: capabilities.slice(0, 1) }
    ]) {
      expect(parsePluginManifest({ ...definition, ...overrides })).toMatchObject({ ok: false })
    }
  })
})
