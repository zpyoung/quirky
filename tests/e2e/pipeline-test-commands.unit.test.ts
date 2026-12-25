import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { WorkstreamCoordination } from '../../plugins/workstreams/src/domain/workstream-coordination'
import { WorkstreamDecisions } from '../../plugins/workstreams/src/domain/workstream-decisions'
import { WorkstreamLifecycle } from '../../plugins/workstreams/src/domain/workstream-lifecycle'
import { WorkstreamsScopeProvider } from '../../plugins/workstreams/src/providers/scope-provider'
import { readScopeTestMetadata } from '../../plugins/workstreams/src/providers/test-metadata-provider'
import { WorkstreamsDb } from '../../plugins/workstreams/src/store/workstreams-db'
import plugin from '../../plugins/pipelines/src/worker'

const manifest = z
  .object({
    contributes: z.object({
      commands: z.array(z.object({ id: z.string() })),
      provides: z.array(z.object({ handler: z.string() })),
      liveResources: z.array(z.object({ handler: z.string() }))
    })
  })
  .parse(
    JSON.parse(
      readFileSync(new URL('../../plugins/pipelines/quirky-plugin.json', import.meta.url), 'utf8')
    )
  )
const projectKey = 'project:shop'
const head = 'a'.repeat(40)
const cleanups: (() => void)[] = []

const PNPM = {
  'package.json': JSON.stringify({
    packageManager: 'pnpm@10.0.0',
    scripts: { test: 'touch ran && vitest' }
  }),
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n"
}
const PYTEST = {
  'pyproject.toml': '[project]\nname = "api"\n\n[tool.pytest.ini_options]\naddopts = "-q"\n',
  'uv.lock': 'version = 1\n'
}
const CARGO = { 'Cargo.toml': '[package]\nname = "core"\nversion = "0.1.0"\n' }

type Workspace = { files?: Record<string, string>; hostId?: string; folder?: true }

afterEach(() => {
  plugin.dispose?.()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

const checkView = z.object({
  stages: z.array(
    z.object({
      stageId: z.string(),
      checks: z.array(
        z.object({
          memberKey: z.string(),
          outcome: z.string(),
          reason: z.string(),
          command: z.string().nullable(),
          cwd: z.string().nullable()
        })
      )
    })
  )
})

const preview = z.object({
  checks: z.array(
    z.object({
      stageId: z.string(),
      members: z.array(
        z.object({ label: z.string(), repoKey: z.string().nullable(), command: z.unknown() })
      )
    })
  )
})

async function setup(workspaces: Record<string, Workspace>) {
  const directory = mkdtempSync(join(tmpdir(), 'pipeline-test-commands-'))
  const db = new WorkstreamsDb(':memory:')
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  for (const [name, workspace] of Object.entries(workspaces)) {
    for (const [file, content] of Object.entries({ '.keep': '', ...workspace.files })) {
      const path = join(directory, 'workspaces', name, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    }
  }
  const names = Object.keys(workspaces)
  const git = names.filter((name) => !workspaces[name]!.folder)
  const catalog: Context['projects']['catalog'] = async () => ({
    approved: [projectKey],
    detached: [],
    projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: git }],
    folders: [],
    repos: git.map((id) => ({ id, projectGroupId: null })),
    groups: [],
    worktrees: git.map((name) => ({ id: `${name}::/w/${name}`, repoId: name, projectId: 'shop' }))
  })
  const root = (workspaceId: string) =>
    join(directory, 'workspaces', workspaceId.split('/').at(-1) ?? '')
  const readFile = vi.fn<Context['workspaces']['readFile']>(
    async ({ workspaceId, relativePath }) => {
      const path = join(root(workspaceId), relativePath)
      return existsSync(path)
        ? { found: true, content: readFileSync(path, 'utf8'), sha256: '0'.repeat(64) }
        : { found: false }
    }
  )
  const lifecycle = new WorkstreamLifecycle(db, {})
  const decisions = new WorkstreamDecisions(db, {
    ownerApprovals: {
      submit: async ({ correlationId }) => ({
        status: 'pending',
        approvalId: `approval:${correlationId}`,
        correlationId
      }),
      withdraw: async () => ({ withdrawn: true }),
      changes: async () => ({ items: [], cursor: null })
    }
  })
  const provider = new WorkstreamsScopeProvider(
    db,
    lifecycle,
    new WorkstreamCoordination(db, {}),
    decisions,
    {}
  )
  // SAFETY: the metadata provider uses only these host capabilities.
  const providerContext = {
    projects: { catalog },
    workspaces: {
      readFile,
      inspect: async ({ workspaceId }: { workspaceId: string }) => ({
        exists: existsSync(root(workspaceId)),
        kind: 'git',
        reachable: true
      })
    }
  } as unknown as Context
  const metadataReads = vi.fn()
  const send: Context['requests']['send'] = async ({ name, input, projectKey: key }) => {
    const answer = async (): Promise<unknown> => {
      switch (name) {
        case 'scope.acquire':
          return provider.acquire(key, 'quirky.pipelines', input)
        case 'scope.get':
          return provider.get(key, input)
        case 'scope.changes':
          return provider.changes(key, input)
        case 'scope.report':
          return provider.report(key, input)
        case 'scope.requestDecision':
          return provider.requestDecision(key, input)
        case 'scope.testMetadata':
          metadataReads()
          return readScopeTestMetadata(providerContext, db, key, input)
        default:
          throw new Error(`Unexpected request: ${name}`)
      }
    }
    return { available: true, result: z.record(z.string(), z.unknown()).parse(await answer()) }
  }
  const run = vi.fn<Context['executionSnapshots']['run']>(async () => ({
    status: 'completed',
    exitCode: 0,
    timedOut: false,
    stdout: 'ok',
    stderr: '',
    headBefore: head,
    headAfter: head,
    sourceChanged: false,
    durationMs: 5
  }))
  // SAFETY: the worker commands exercised here use only these host capabilities.
  const context = {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
    profile: { directory: async () => ({ path: directory, generation: 'current' }) },
    projects: { catalog },
    requests: { send },
    executionSnapshots: {
      run,
      readState: async () => ({
        state: 'git',
        headOid: head,
        dirty: false,
        dirtyPaths: [],
        branch: 'feat/x',
        activeSessions: 0
      })
    }
  } as unknown as Context
  const invoke = await preparePlugin(plugin, [
    ...manifest.contributes.commands.map((command) => command.id),
    ...manifest.contributes.provides.map((provided) => provided.handler),
    ...manifest.contributes.liveResources.map((resource) => resource.handler)
  ])
  const created = await lifecycle.create({
    operationId: 'create',
    projectKey,
    name: 'Mixed',
    goal: 'Ship it',
    launchOrchestrator: false,
    attachedWorkspaces: names.map((name) => ({
      workspaceId: `${name}::/w/${name}`,
      hostId: workspaces[name]!.hostId ?? 'local',
      label: name,
      isFolder: Boolean(workspaces[name]!.folder),
      repoId: workspaces[name]!.folder ? null : name
    }))
  })
  if (created.status !== 'created') {
    throw new Error(created.reason)
  }
  const scopeId = created.workstream.id
  const call = async (name: string, input: Record<string, unknown>) =>
    z
      .object({ value: z.unknown() })
      .parse(await invoke('tools.dispatch', context, { method: 'call', projectKey, name, input }))
      .value
  const act = (action: string, payload: Record<string, unknown>) =>
    invoke('panel.action', context, { projectKey, action, payload })
  const read = (view: string, input: Record<string, unknown>) =>
    invoke('panel.read', context, { projectKey, view, ...input })
  return {
    run,
    metadataReads,
    act,
    read,
    call,
    scopeId,
    commands: async (target: Record<string, string>) =>
      preview.parse(await read('test-commands', { id: 'verify', ...target })).checks[0]!.members,
    apply: async (pipelineId: string) =>
      z
        .object({ runId: z.string() })
        .parse(await call('runs_apply', { scopeId, pipelineId, operationId: 'apply' })).runId,
    advance: async (runId: string, stageId: string, test: Record<string, string> = {}) =>
      z
        .object({ outcome: z.string() })
        .parse(await call('stage_advance', { runId, stageId, ...test })).outcome,
    write: (name: string, file: string, content: string) =>
      writeFileSync(join(directory, 'workspaces', name, file), content),
    /** Runs each snapshot command for real, on a copy of the workspace or of its starting commit. */
    runSnapshotsForReal: () => {
      const base = join(directory, 'base')
      cpSync(join(directory, 'workspaces'), base, { recursive: true })
      run.mockImplementation(async (request) => {
        const cwd = mkdtempSync(join(directory, 'snapshot-'))
        cpSync(
          request.baseRef
            ? join(base, request.workspaceId.split('/').at(-1)!)
            : root(request.workspaceId),
          cwd,
          { recursive: true }
        )
        for (const overlay of request.overlays ?? []) {
          writeFileSync(join(cwd, overlay.relativePath), overlay.content)
        }
        const result = await runProcess({
          program: '/bin/sh',
          args: ['-c', request.command],
          cwd,
          env: { ...process.env, ...request.env }
        })
        return {
          status: 'completed',
          exitCode: result.code,
          timedOut: false,
          stdout: result.stdout,
          stderr: result.stderr,
          headBefore: head,
          headAfter: head,
          sourceChanged: false,
          durationMs: 5
        }
      })
    },
    checks: async (runId: string, stageId: string) =>
      checkView
        .parse(await read('run-detail', { runId }))
        .stages.find((stage) => stage.stageId === stageId)!.checks,
    card: () => db.getWorkstream(projectKey, scopeId)!.decisions.at(-1)!,
    answer: async (optionId: string) =>
      decisions.settleDecision({
        projectKey,
        workstreamId: scopeId,
        decisionId: db.getWorkstream(projectKey, scopeId)!.decisions.at(-1)!.id,
        optionId,
        actor: 'owner',
        role: 'owner'
      })
  }
}

/** A one-stage pipeline with the given gate, so no run has to pass Discovery and Tech spec first. */
async function verifyPipeline(f: Awaited<ReturnType<typeof setup>>, command: string | null) {
  const rawYaml = [
    '# kept by hand',
    'id: verify',
    'name: Verify',
    'stages:',
    '  - id: check',
    '    name: Check',
    '    prompt: Run the tests.',
    '    gate:',
    '      kind: evidence',
    '      check: tests-pass',
    ...(command ? [`      command: ${command}`] : []),
    ''
  ].join('\n')
  await f.call('definitions_create', { id: 'verify', starter: 'blank' })
  const saved = await f.act('definition.saveYaml', { id: 'verify', rawYaml, expectedRevision: 1 })
  expect(saved).toMatchObject({ issues: [], valid: true, rawYaml })
  return rawYaml
}

it('runs each project of a mixed workstream with its own command, and nothing until every project has one', async () => {
  const f = await setup({
    web: { files: PNPM },
    api: { files: PYTEST },
    core: { files: CARGO },
    search: { hostId: 'peer-1' },
    notes: { folder: true }
  })
  await verifyPipeline(f, null)
  expect(await f.commands({ scopeId: f.scopeId })).toMatchObject([
    { label: 'web', command: { status: 'resolved', command: 'pnpm test', cwd: null } },
    {
      label: 'api',
      command: { status: 'resolved', command: 'uv run pytest', evidence: 'uv.lock' }
    },
    { label: 'core', command: { status: 'resolved', command: 'cargo test' } },
    { label: 'search', command: { status: 'unavailable' } },
    { label: 'notes', repoKey: null, command: { status: 'unavailable' } }
  ])
  expect(f.run).not.toHaveBeenCalled()

  const runId = await f.apply('verify')
  expect(await f.advance(runId, 'check')).toBe('needs-approval')
  expect(f.run).not.toHaveBeenCalled()
  expect(f.card().question).toContain(
    'Quirky ran no tests, because it could not choose a test command. search: This workspace is on another computer'
  )
  expect((await f.checks(runId, 'check')).map((c) => [c.outcome, c.reason])).toEqual([
    ['skipped', 'not_run'],
    ['skipped', 'not_run'],
    ['skipped', 'not_run'],
    ['unavailable', 'test_command_unavailable'],
    ['unavailable', 'folder_workspace']
  ])

  await f.act('settings.saveTestCommand', {
    repoKey: 'search',
    command: 'go test ./...',
    cwd: './services/search/'
  })
  await f.answer('send-back')
  await f.advance(runId, 'check')
  expect(
    f.run.mock.calls.map(([request]) => [request.hostId, request.command, request.cwdRelative])
  ).toEqual([
    ['local', 'pnpm test', undefined],
    ['local', 'uv run pytest', undefined],
    ['local', 'cargo test', undefined],
    ['peer-1', 'go test ./...', 'services/search']
  ])
  expect((await f.checks(runId, 'check')).slice(5)).toMatchObject([
    { outcome: 'verified', command: 'pnpm test', cwd: null },
    { outcome: 'verified', command: 'uv run pytest', cwd: null },
    { outcome: 'verified', command: 'cargo test', cwd: null },
    { outcome: 'verified', command: 'go test ./...', cwd: 'services/search' },
    { outcome: 'unavailable', reason: 'folder_workspace', command: null }
  ])
})

it('asks about conflicting metadata before running, then runs the project override', async () => {
  const f = await setup({
    web: { files: { ...PNPM, 'package-lock.json': '{}' } }
  })
  await verifyPipeline(f, null)
  const workspaceId = 'worktree:web::/w/web'
  expect(await f.commands({ workspaceId })).toMatchObject([
    {
      repoKey: 'web',
      command: { status: 'ambiguous', candidates: ['pnpm test', 'npm test'] }
    }
  ])
  const runId = await f.apply('verify')
  expect(await f.advance(runId, 'check')).toBe('needs-approval')
  expect(f.run).not.toHaveBeenCalled()

  await expect(
    f.act('settings.saveTestCommand', { repoKey: 'web', command: 'pnpm test', cwd: '../other' })
  ).rejects.toThrow()
  await f.act('settings.saveTestCommand', { repoKey: 'web', command: 'pnpm test:ci', cwd: '' })
  expect(await f.commands({ workspaceId })).toMatchObject([
    { command: { status: 'resolved', command: 'pnpm test:ci', source: 'override' } }
  ])
  await f.answer('send-back')
  expect(await f.advance(runId, 'check')).toBe('passed')
  expect(f.run.mock.calls.map(([request]) => request.command)).toEqual(['pnpm test:ci'])

  await f.act('settings.saveTestCommand', { repoKey: 'web', command: '' })
  expect(await f.commands({ workspaceId })).toMatchObject([{ command: { status: 'ambiguous' } }])
})

it('keeps a command written in an existing pipeline, whatever the project or its override says', async () => {
  const f = await setup({ web: { files: PNPM } })
  const rawYaml = await verifyPipeline(f, 'make verify   ')
  await f.act('settings.saveTestCommand', { repoKey: 'web', command: 'pnpm test:ci', cwd: 'app' })
  expect(await f.commands({ scopeId: f.scopeId })).toMatchObject([
    { command: { status: 'resolved', command: 'make verify', source: 'definition', cwd: null } }
  ])
  const runId = await f.apply('verify')
  expect(await f.advance(runId, 'check')).toBe('passed')
  expect(f.run).toHaveBeenCalledOnce()
  expect(f.run.mock.calls[0]![0]).toMatchObject({ command: 'make verify' })
  expect(f.run.mock.calls[0]![0]).not.toHaveProperty('cwdRelative')
  expect(f.metadataReads).not.toHaveBeenCalled()
  expect(await f.read('definition', { id: 'verify' })).toMatchObject({ definition: { rawYaml } })
})

const REPRODUCTION = { testCommand: 'sh repro.sh', testFile: 'repro.sh' }

it('locks the test declared when Reproduce is handed over, and holds Fix to that version', async () => {
  const f = await setup({ web: { files: { 'total.txt': 'wrong\n' } }, api: {} })
  f.runSnapshotsForReal()
  const runId = await f.apply('bug-fix')
  expect(await f.advance(runId, 'reproduce')).toBe('failed')
  const [web] = await f.checks(runId, 'reproduce')
  expect(web).toMatchObject({ reason: 'missing_declared_test' })
  const memberKey = web!.memberKey

  f.write('web', 'repro.sh', 'grep -q right total.txt # é\n')
  await expect(f.advance(runId, 'reproduce', REPRODUCTION)).rejects.toThrow('Set memberKey')
  await expect(
    f.advance(runId, 'reproduce', { ...REPRODUCTION, memberKey, testFile: 'missing.sh' })
  ).rejects.toThrow('web has no file missing.sh')
  expect(await f.advance(runId, 'reproduce', { ...REPRODUCTION, memberKey })).toBe('passed')
  expect((await f.checks(runId, 'reproduce')).slice(2)).toMatchObject([
    { memberKey, outcome: 'verified', command: 'sh repro.sh' }
  ])

  f.write('web', 'repro.sh', 'exit 0\n')
  expect(await f.advance(runId, 'fix')).toBe('failed')
  f.write('web', 'total.txt', 'right\n')
  expect(await f.advance(runId, 'fix')).toBe('passed')
  expect(await f.checks(runId, 'fix')).toMatchObject([
    { memberKey, reason: 'check_failed' },
    { memberKey, outcome: 'verified' }
  ])
})

it('asks the owner, instead of passing Reproduce, when the declared command never ran', async () => {
  const f = await setup({ web: { files: { 'repro.sh': 'exit 1\n' } } })
  f.runSnapshotsForReal()
  const runId = await f.apply('bug-fix')
  expect(
    await f.advance(runId, 'reproduce', { ...REPRODUCTION, testCommand: 'no-such-runner repro.sh' })
  ).toBe('needs-approval')
  expect(f.card().question).toContain('did not see their tests fail')
})

it('lets Fix declare its own test after the owner skips Reproduce', async () => {
  const f = await setup({ web: { files: { 'total.txt': 'wrong\n' } } })
  f.runSnapshotsForReal()
  const runId = await f.apply('bug-fix')
  for (let attempt = 0; attempt < 3; attempt++) {
    expect(await f.advance(runId, 'reproduce')).toBe('failed')
  }
  await f.answer('skip')
  f.write('web', 'repro.sh', 'grep -q right total.txt\n')
  expect(await f.advance(runId, 'fix', REPRODUCTION)).toBe('failed')
  f.write('web', 'total.txt', 'right\n')
  expect(await f.advance(runId, 'fix')).toBe('passed')
})
