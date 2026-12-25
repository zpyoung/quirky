import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { approvedUndoTurn, UNDO_OBJECTIVE } from './src/fixtures/approved-undo-turn.ts'
import { TWIN_WORKSPACE } from './src/fixtures/explorer-workspace.ts'
import { LOOP_RUNS, LOOP_STEPS, loopBinding } from './src/fixtures/interrupted-loop.ts'
import { LOOP_START, LOOP_WORKSPACE } from './src/fixtures/interrupted-loop-workspace.ts'
import { ownerInbox } from './src/fixtures/owner-inbox.ts'
import { exportOf, RECORDED_RUN, recordedBy, recordedSpan } from './src/fixtures/recorded-spans.ts'
import { SAMPLE_WORKSPACE } from './src/fixtures/sample-workspace.ts'
import { sourceHost } from './src/fixtures/source-host.ts'
import { UNDO_WORKSPACE } from './src/fixtures/undo-turn-workspace.ts'

const { path } = JSON.parse(readFileSync('release.json', 'utf8'))
const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))
const commands = [
  ...manifest.contributes.commands.map(({ id }) => id),
  ...manifest.contributes.provides.map(({ handler }) => handler)
]

test('the packed panel explores an index and opens what the host sent it', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-intelligence-panel-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const [panel] = manifest.contributes.panels
  const html = readFileSync(join(path, panel.entry), 'utf8')
  assert.doesNotMatch(html, /quirky:inline|https?:\/\/(?!www\.w3\.org\/)/)
  for (const { id } of manifest.contributes.panelCommands) {
    assert.ok(html.includes(id), `${id} is offered to a panel that never asks for it`)
  }

  const { default: plugin } = await import(pathToFileURL(join(path, manifest.main)).href)
  t.after(() => plugin.dispose())
  const host = sourceHost(TWIN_WORKSPACE)
  const { projectKey, workspaceId } = host
  const invoke = await preparePlugin(plugin, commands)
  const ask = (command, input = {}) =>
    invoke(command, host.context(directory, 'desktop'), { projectKey, ...input })

  assert.deepEqual(await invoke('explorer.projects', host.context(directory, 'desktop'), {}), {
    projects: [{ key: projectKey, label: 'Test' }]
  })
  const { status, index } = await ask('explorer.refresh', {
    operationId: 'release-panel',
    workspaceId,
    tree: 'working'
  })
  assert.equal(status, 'ready')
  const { generationId } = index
  const { items } = await ask('explorer.capabilities', {
    generationId,
    query: { text: 'items:save' }
  })
  assert.deepEqual(
    items.map(({ name, answers }) => [name, answers]),
    [['items:save', 2]]
  )
  host.state.pins.set('a'.repeat(64), host.state.disk)
  const pinned = await invoke('index.pinned', host.context(directory, 'desktop'), {
    operationId: 'release-pinned',
    workspaceId,
    pin: 'a'.repeat(64)
  })
  assert.equal(pinned.status, 'ready')
  assert.deepEqual(
    (await ask('explorer.indexes')).indexes.map((one) => one.generationId),
    [generationId]
  )
  assert.equal(
    (await invoke('index.saved', host.context(directory, 'desktop'), { workspaceId })).current
      .generationId,
    generationId
  )
  const { resourceId } = await invoke('context.open', host.context(directory, 'desktop'), {
    kind: 'turn',
    subject: 'turn-1',
    index: { generationId },
    starts: [items[0].start]
  })
  const context = await ask('explorer.context', { contextId: resourceId.replace('context:', '') })
  assert.deepEqual(context.starts, [items[0].start])

  const comparison = await invoke('context.open', host.context(directory, 'desktop'), {
    kind: 'range',
    subject: 'pinned..working',
    index: { generationId },
    before: { generationId: pinned.generationId }
  })
  const compared = await ask('explorer.changes', {
    contextId: comparison.resourceId.replace('context:', '')
  })
  assert.equal(compared.status, 'ok')
  assert.deepEqual(compared.changes, [])
})

test('the packed plugin keeps its index across a restart and removes it with the grant', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-intelligence-release-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { default: plugin } = await import(pathToFileURL(join(path, manifest.main)).href)
  t.after(() => plugin.dispose())
  const host = sourceHost(SAMPLE_WORKSPACE, { base: SAMPLE_WORKSPACE })
  const { projectKey, workspaceId } = host
  let invoke = await preparePlugin(plugin, commands)
  const tool = (name, input) =>
    invoke('index.tools', host.context(directory), { method: 'call', projectKey, name, input })

  const catalog = await invoke('index.tools', host.context(directory), {
    method: 'list',
    projectKey
  })
  assert.equal(catalog.skill.name, 'code-intelligence')
  assert.ok(catalog.tools.every(({ inputSchema }) => inputSchema.type === 'object'))

  const first = await tool('refresh_index', { operationId: 'release-1', workspaceId })
  assert.equal(first.value.status, 'ready')
  assert.equal(first.value.stats.filesParsed, 6)
  const generationId = first.value.generation.id

  const beforeRestart = invoke
  await plugin.dispose()
  invoke = await preparePlugin(plugin, commands)
  await assert.rejects(
    beforeRestart('index.tools', host.context(directory), {
      method: 'call',
      projectKey,
      name: 'index_status',
      input: { workspaceId }
    }),
    /stale_generation/
  )
  assert.equal((await tool('index_status', { workspaceId })).value.status, 'current')
  const { value } = await tool('read_module', {
    generationId,
    path: 'src/main.ts',
    section: 'calls'
  })
  assert.equal(value.items[0].target.path, 'src/store.ts')

  const question = { index: { generationId }, start: { path: 'src/store.ts', symbol: 'load' } }
  const impact = await tool('change_impact', question)
  assert.equal(impact.value.evidence.callers, 'production')
  assert.deepEqual(
    await invoke('flow.impact', host.context(directory, 'desktop'), question),
    impact.value
  )
  const fault = {
    index: { generationId },
    start: { path: 'src/main.ts', symbol: 'start' },
    target: { path: 'src/store.ts', symbol: 'load' },
    fault: 'timeout'
  }
  const failure = await tool('analyze_failure', fault)
  assert.equal(failure.value.status, 'ok')
  assert.equal(failure.value.flows[0].remote, 'uncertain')
  assert.deepEqual(
    failure.value.steps.filter(({ category }) => category === 'stopped').map(({ name }) => name),
    ['format', 'extra']
  )
  assert.deepEqual(
    await invoke('failure.analyze', host.context(directory, 'desktop'), fault),
    failure.value
  )
  const checks = await tool('suggest_checks', fault)
  assert.equal(checks.value.proposals[0].kind, 'single_launch')
  assert.equal(checks.value.coverage.evidence, 'none')
  assert.equal(checks.value.execution, 'owner_decides')

  host.state.disk.set('src/format.ts', 'export const format = (value: string) => value\n')
  assert.equal((await tool('index_status', { workspaceId })).value.status, 'outdated')
  const next = await tool('refresh_index', { operationId: 'release-2', workspaceId })
  assert.equal(next.value.stats.filesParsed, 1)
  const baseline = await tool('refresh_index', {
    operationId: 'release-3',
    workspaceId,
    tree: 'base',
    base: 'c'.repeat(40)
  })
  const sides = {
    before: { generationId: baseline.value.generation.id },
    after: { generationId: next.value.generation.id },
    quotes: true
  }
  const compared = await tool('compare_behavior', sides)
  assert.equal(compared.value.compared.changedFiles, 1)
  assert.ok(compared.value.changes.length > 0)
  assert.deepEqual(
    await invoke('behavior.compare', host.context(directory, 'desktop'), sides),
    compared.value
  )
  assert.equal(host.state.pinned.size, 0)

  // The compressed shards have to be opened before a search for source text means anything.
  const db = new DatabaseSync(join(directory, 'code-intelligence.db'), { readOnly: true })
  t.after(() => db.close())
  const stored = db
    .prepare('SELECT outline, body, contract FROM shards')
    .all()
    .flatMap(({ outline, body, contract }) => [
      outline,
      inflateRawSync(body).toString(),
      ...(contract ? [inflateRawSync(contract).toString()] : [])
    ])
  assert.ok(stored.some((text) => text.includes('readFile')))
  assert.ok(stored.every((text) => !text.includes('private-literal')))

  host.state.granted = false
  await invoke('index.sweep', host.context(directory, 'job'), {
    job: { jobId: 'sweep', checkpoint: null },
    lease: { jobId: 'sweep', token: 'lease' }
  })
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM shards').get().total, 0)
  const [requeued] = host.state.requeued
  assert.equal(requeued.status, 'queued')
  assert.ok(requeued.dueAt > Date.now())
})

test('the packed plugin imports an approved run and forgets it with the grant', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-intelligence-spans-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { default: plugin } = await import(pathToFileURL(join(path, manifest.main)).href)
  t.after(() => plugin.dispose())
  const owner = ownerInbox()
  const host = sourceHost({}, { ownerApprovals: owner.ownerApprovals })
  const { projectKey, workspaceId } = host
  const invoke = await preparePlugin(plugin, commands)
  const tool = async (name, input) => {
    const call = { method: 'call', projectKey, name, input }
    return (await invoke('index.tools', host.context(directory), call)).value
  }
  const sweep = () =>
    invoke('index.sweep', host.context(directory, 'job'), {
      job: { jobId: 'sweep', checkpoint: null },
      lease: { jobId: 'sweep', token: 'lease' }
    })

  const { approvalId } = await tool('request_observations', {
    binding: { workspaceId, ...RECORDED_RUN }
  })
  const delivery = { approvalId, export: { text: exportOf(recordedBy([recordedSpan(1)])) } }
  assert.equal((await tool('import_observations', delivery)).reason, 'awaiting_owner')
  owner.restart()
  await sweep()
  owner.answer('approve')
  assert.equal((await tool('import_observations', delivery)).receipt.accepted, 1)
  assert.equal((await tool('import_observations', delivery)).receipt.duplicate, 1)
  const read = await tool('read_observations', { approvalId })
  assert.equal(read.spans.length, 1)
  assert.deepEqual(
    await invoke('observation.read', host.context(directory, 'desktop'), { approvalId }),
    read
  )
  const status = await tool('observation_status', { approvalId })
  assert.equal(status.approvals[0].summary.held, 1)
  assert.deepEqual(
    await invoke('observation.status', host.context(directory, 'desktop'), { approvalId }),
    status
  )

  host.state.granted = false
  await sweep()
  const db = new DatabaseSync(join(directory, 'code-observations.db'), { readOnly: true })
  t.after(() => db.close())
  for (const table of ['approvals', 'imports', 'streams', 'observations', 'refusals']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total, 0)
  }
})

test('the packed plugin keeps a confirmed link across a restart and a detach, not past the grant', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-intelligence-links-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { default: plugin } = await import(pathToFileURL(join(path, manifest.main)).href)
  t.after(() => plugin.dispose())
  const { approvedRequirements, state } = approvedUndoTurn()
  const host = sourceHost(UNDO_WORKSPACE, { approvedRequirements })
  const { projectKey, workspaceId } = host
  Object.assign(state, { workspaceId, reviews: 'met' })
  let invoke = await preparePlugin(plugin, commands)
  const tool = async (name, input) => {
    const call = { method: 'call', projectKey, name, input }
    return (await invoke('index.tools', host.context(directory), call)).value
  }
  const refresh = (operationId) => tool('refresh_index', { operationId, workspaceId })
  const scenario = async () => {
    const of = { objectiveId: UNDO_OBJECTIVE, scenarioId: 'SC-2' }
    return (await tool('trace_requirements', { workspaceId, of })).obligations[0].status
  }

  const { generation } = await refresh('release-links-1')
  const { link } = await tool('propose_mapping', {
    workspaceId,
    generationId: generation.id,
    objectiveId: UNDO_OBJECTIVE,
    requirementId: 'R3',
    scenarioId: 'SC-2',
    approvalRevision: 1,
    targets: [{ kind: 'range', path: 'src/main/undo/undo-turn.ts', lines: { start: 5, end: 8 } }],
    rationale: 'It writes the earlier contents of one file back.',
    confidence: 'high'
  })
  const { mappingId, revision } = link
  const confirm = (panel) =>
    invoke('explorer.mapping', host.context(directory, 'desktop', panel), {
      projectKey,
      change: { action: 'confirm', mappingId, revision, generationId: generation.id }
    })
  await assert.rejects(confirm(false), /scope_denied/)
  assert.equal((await confirm(true)).status, 'ok')

  await plugin.dispose()
  invoke = await preparePlugin(plugin, commands)
  assert.equal(await scenario(), 'confirmed')
  const { counts, obligations } = await invoke(
    'explorer.requirements',
    host.context(directory, 'desktop', true),
    {
      projectKey,
      workspaceId,
      generationId: generation.id,
      of: { objectiveId: UNDO_OBJECTIVE },
      show: 'attention'
    }
  )
  assert.deepEqual([counts.confirmed, counts.unmapped, obligations.length], [1, 5, 5])
  const question = {
    workspaceId,
    of: { objectiveId: UNDO_OBJECTIVE, scenarioId: 'SC-2' },
    show: 'all'
  }
  const proven = await tool('find_verification_gaps', question)
  assert.equal(proven.obligations[0].status, 'confirmed')
  assert.equal(proven.requirements.R3.verified, true)
  assert.deepEqual(
    await invoke('verification.gaps', host.context(directory, 'desktop'), question),
    proven
  )

  const sweep = () =>
    invoke('index.sweep', host.context(directory, 'job'), {
      job: { jobId: 'sweep', checkpoint: null },
      lease: { jobId: 'sweep', token: 'lease' }
    })
  host.state.detached = true
  await sweep()
  host.state.detached = false
  await refresh('release-links-2')
  assert.equal(await scenario(), 'confirmed')

  host.state.granted = false
  await sweep()
  const db = new DatabaseSync(join(directory, 'code-mappings.db'), { readOnly: true })
  t.after(() => db.close())
  for (const table of ['mappings', 'places', 'events']) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get().total, 0)
  }
})

test('the packed plugin replays an interrupted run after a restart and forgets an erased one', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'code-intelligence-replay-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { default: plugin } = await import(pathToFileURL(join(path, manifest.main)).href)
  t.after(() => plugin.dispose())
  const owner = ownerInbox()
  const host = sourceHost(LOOP_WORKSPACE, { ownerApprovals: owner.ownerApprovals })
  const { projectKey, workspaceId } = host
  let invoke = await preparePlugin(plugin, commands)
  const tool = async (name, input) => {
    const call = { method: 'call', projectKey, name, input }
    return (await invoke('index.tools', host.context(directory), call)).value
  }

  const { run, text } = LOOP_RUNS.failed
  const binding = loopBinding(workspaceId, run)
  const { approvalId } = await tool('request_observations', { binding })
  owner.answer('approve')
  await tool('import_observations', { approvalId, export: { text } })
  const { generation } = await tool('refresh_index', {
    operationId: 'release-replay',
    workspaceId,
    tree: 'head'
  })
  const question = {
    approvalId,
    index: { generationId: generation.id },
    start: LOOP_START,
    files: [{ text: LOOP_STEPS }]
  }
  const answer = await tool('match_observations', question)
  assert.deepEqual(answer.coverage.steps, {
    observed: 1,
    ambiguous: 0,
    unknown: 6,
    instrumented: 2
  })

  await plugin.dispose()
  invoke = await preparePlugin(plugin, commands)
  assert.deepEqual(await tool('match_observations', question), answer)
  const desktop = () => invoke('observation.match', host.context(directory, 'desktop'), question)
  assert.deepEqual(await desktop(), answer)

  await tool('erase_observations', { approvalId })
  assert.deepEqual(await desktop(), {
    matcher: 'span-steps@1',
    status: 'unavailable',
    reason: 'erased'
  })
})
