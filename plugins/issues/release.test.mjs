import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { preparePlugin } from '@quirky/plugin-sdk/test'

const { path, hash } = JSON.parse(readFileSync('release.json', 'utf8'))
const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))

test('packed setup and worker run independently across invocations and reloads', async (t) => {
  const profile = mkdtempSync(join(tmpdir(), 'tracker-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const project = 'project:p1'
  const target = { project }
  const context = {
    botItems: { list: async () => [] },
    projects: {
      catalog: async () => ({
        approved: [project],
        projects: [{ id: 'p1', displayName: 'Quirky', sourceRepoIds: ['repo'] }],
        worktrees: [{ id: 't1', repoId: 'repo', projectId: 'p1' }],
        repos: [],
        folders: [],
        groups: [],
        detached: []
      })
    },
    profile: {
      directory: async () => ({
        path: join(profile, 'plugin-data', 'quirky.issues'),
        generation: hash
      })
    },
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [project] }
  }
  const url = pathToFileURL(join(path, manifest.main))
  const commands = [
    ...manifest.contributes.commands.filter((command) => !command.openPanel).map((c) => c.id),
    ...manifest.contributes.provides.map((p) => p.handler)
  ]
  const { default: plugin } = await import(url.href)
  const invoke = await preparePlugin(plugin, commands, ['pullRequest.observed'])
  await assert.rejects(invoke('list', context, { target }), /setup required/)
  const report = JSON.parse(
    execFileSync(process.execPath, [join(path, manifest.profileSetup), profile, 'empty'], {
      encoding: 'utf8'
    })
  )
  assert.equal(report.migration, 'empty')
  await assert.rejects(
    invoke(
      'list',
      { ...context, invocation: undefined },
      { target, invocation: context.invocation }
    ),
    /scope_denied/
  )
  await assert.rejects(
    invoke(
      'list',
      { ...context, invocation: { ...context.invocation, projectKeys: ['project:unknown'] } },
      { target }
    ),
    /scope_denied/
  )
  const filed = await invoke('create', context, {
    target,
    kind: 'bug',
    title: 'Close the stale tab',
    status: 'todo'
  })
  assert.equal(filed.value.issue.id, 'QRK-1')
  const claims = await Promise.all([
    invoke('claim', context, { target }),
    invoke('claim', context, { target })
  ])
  assert.equal(claims.filter((result) => result.value.issue).length, 1)
  const agent = { ...context, invocation: { ...context.invocation, kind: 'local-cli' } }
  const result = await invoke('create', agent, {
    target,
    kind: 'idea',
    title: 'Remember the search query',
    actor: { kind: 'human' }
  })
  assert.equal(result.value.issue.filedBy.kind, 'unknown-agent')
  const ref = { target, id: 'QRK-1' }
  await invoke('comment', agent, { ...ref, body: 'Investigating' })
  const avatar = { kind: 'avatar', subject: 'avatar', projectKeys: [project] }
  const recent = manifest.contributes.exports.find((e) => e.name === 'recentIssues')
  const summary = manifest.contributes.exports.find((e) => e.name === 'issueSummary')
  const voice = (command, input, caller = avatar) =>
    invoke(command, { ...context, invocation: caller }, input)
  assert.deepEqual(recent.consumers, ['avatar'])
  assert.deepEqual(summary.consumers, ['avatar'])
  const statuses = await voice(recent.command, {})
  assert.equal(statuses.length, 2)
  assert.deepEqual(
    statuses.find((item) => item.id === 'QRK-1'),
    { id: 'QRK-1', status: 'in_progress' }
  )
  const detailBeforeAvatar = (await invoke('show', context, ref)).value
  const entry = JSON.parse(await voice(summary.command, { id: 'QRK-1' }))
  assert.deepEqual(entry, {
    id: 'QRK-1',
    status: 'in_progress',
    title: 'Close the stale tab',
    revision: detailBeforeAvatar.issue.revision
  })
  await assert.rejects(voice(summary.command, { id: 'QRK-1', target }))
  await assert.rejects(voice(recent.command, {}, context.invocation), /scope_denied/)
  await assert.rejects(voice(recent.command, {}, { ...avatar, subject: 'another' }), /scope_denied/)
  await assert.rejects(
    voice(recent.command, {}, { ...avatar, projectKeys: [project, 'project:p2'] }),
    /scope_denied/
  )
  await assert.rejects(
    voice(summary.command, { id: 'QRK-1' }, { ...avatar, projectKeys: ['project:p2'] }),
    /scope_denied/
  )
  await assert.rejects(voice('create', { target, title: 'Injected', kind: 'bug' }), /scope_denied/)
  assert.deepEqual((await invoke('show', context, ref)).value, detailBeforeAvatar)
  const tools = (request, from = agent) =>
    invoke(manifest.contributes.tools, from, { projectKey: project, ...request })
  const catalog = await tools({ method: 'list' })
  assert.equal(catalog.skill.name, 'issues')
  for (const { name } of catalog.tools) {
    if (name.startsWith('workflow_')) {
      assert.ok(catalog.skill.instructions.includes(name), name)
    }
  }
  for (const example of catalog.skill.instructions
    .split('\n')
    .filter((line) => line.startsWith('{'))) {
    assert.doesNotThrow(() => JSON.parse(example))
  }
  assert.ok(catalog.tools.some((tool) => tool.name === 'workflow_runs_list'))
  assert.ok(!catalog.tools.some((tool) => tool.name.includes('approve')))
  const create = catalog.tools.find((tool) => tool.name === 'create')
  assert.equal(create.inputSchema.type, 'object')
  assert.equal(create.inputSchema.properties.target, undefined)
  const read = { method: 'call', name: 'show', input: { id: 'QRK-1' } }
  const phone = {
    ...context,
    invocation: { kind: 'paired-device', subject: 'phone', projectKeys: [project] }
  }
  assert.equal((await tools(read, phone)).value.issue.uid, filed.value.issue.uid)
  assert.equal((await tools({ ...read, input: ref })).code, 'invalid_argument')
  await assert.rejects(tools({ ...read, projectKey: 'project:p2' }), /scope_denied/)
  await assert.rejects(tools({ ...read, name: 'approval_decide' }), /scope_denied/)
  await assert.rejects(tools(read, { ...agent, invocation: undefined }), /scope_denied/)
  const panel = (name, input = {}, from = phone) =>
    invoke('panel.action', from, { name, projectKey: project, input })
  assert.equal((await invoke('panel.projects', phone, {})).projects[0].workspaces[0], 'worktree:t1')
  assert.equal((await panel('inbox', { text: 'stale', kind: ['bug'] })).value.items[0].id, 'QRK-1')
  assert.equal((await panel('inbox', { text: 'stale', priority: ['high'] })).value.items.length, 0)
  assert.equal((await panel('show', { id: 'QRK-1' })).value.issue.id, 'QRK-1')
  await assert.rejects(panel('approval.list'), /scope_denied/)
  await assert.rejects(panel('recovery.list'), /scope_denied/)
  await assert.rejects(panel('recovery.resolve'), /scope_denied/)
  const recovery = (await panel('recovery.list', {}, context)).value
  assert.equal(recovery.receipt.migration, 'empty')
  assert.deepEqual(recovery.records, [])
  await assert.rejects(panel('show', ref), /scope_denied/)
  await assert.rejects(panel('inbox', {}, agent), /scope_denied/)
  await assert.rejects(
    invoke('panel.action', phone, { name: 'inbox', projectKey: 'folder:f', input: {} }),
    /scope_denied/
  )
  await assert.rejects(panel('start.options'), /scope_denied/)
  await assert.rejects(panel('start.cancel', { digest: 'a'.repeat(64) }), /scope_denied/)
  for (const off of ['quirky.workstreams', 'quirky.pipelines', 'both', 'neither']) {
    const ownerWithProviders = {
      ...context,
      availability: {
        check: async ({ pluginKey, projectKey }) => {
          assert.equal(projectKey, project)
          return off === pluginKey || off === 'both'
            ? { available: false, reason: 'not_enabled' }
            : { available: true }
        }
      }
    }
    assert.deepEqual((await panel('start.options', {}, ownerWithProviders)).value, {
      workstreams: ['quirky.workstreams', 'both'].includes(off) ? 'not_enabled' : null,
      pipelines: ['quirky.pipelines', 'both'].includes(off) ? 'not_enabled' : null
    })
    assert.equal((await panel('show', { id: 'QRK-1' }, ownerWithProviders)).value.issue.id, 'QRK-1')
  }
  const authority = 'a'.repeat(64)
  const consumer = {
    ...context,
    invocation: { kind: 'plugin', subject: 'quirky.workstreams', authority, projectKeys: [project] }
  }
  const owner = {
    ...context,
    requests: {
      verify: async (claim) => claim.authority === authority && claim.projectKey === project
    }
  }
  const send = (method, input, from = consumer) => invoke(`export.${method}`, from, input)
  const decide = (proposal, approve = true, from = owner) =>
    invoke('approval.decide', from, { projectKey: project, approve, digest: proposal.value.digest })
  const lookup = await send('lookup', { id: 'QRK-1' })
  assert.equal(lookup.value.uid, filed.value.issue.uid)
  const search = await send('search', { text: 'query', limit: 1 })
  assert.equal(search.value.items[0].uid, result.value.issue.uid)
  const first = await send('changes', { limit: 1 })
  const more = await send('changes', { cursor: first.value.cursor })
  assert.ok(more.value.items.length >= 3)
  assert.notEqual(first.value.items[0].eventId, more.value.items[0].eventId)
  await assert.rejects(send('search', {}, context), /scope_denied/)
  const draft = {
    operationId: 'file-1',
    draft: { title: 'Record all receipt details', description: 'Check across restart' }
  }
  const proposal = await send('propose', draft)
  assert.equal(proposal.value.status, 'pending')
  assert.deepEqual(await send('propose', draft), proposal)
  assert.equal(
    (await send('propose', { ...draft, draft: { ...draft.draft, title: 'Replaced' } })).code,
    'conflict'
  )
  await assert.rejects(decide(proposal, true, agent), /scope_denied/)
  await assert.rejects(
    decide(proposal, true, { ...owner, requests: { verify: async () => false } }),
    /scope_denied/
  )
  const queue = await invoke('approval.list', owner, { projectKey: project })
  assert.equal(queue.value[0].payload.draft.title, draft.draft.title)
  const approved = await decide(proposal)
  assert.equal(approved.value.result.issue.id, 'QRK-3')
  assert.deepEqual(await decide(proposal), approved)
  assert.deepEqual(await send('outcome', { operationId: 'file-1' }), approved)
  const denied = await send('propose', { ...draft, operationId: 'file-2' })
  assert.equal((await decide(denied, false)).value.status, 'refused')
  const subject = { uid: result.value.issue.uid, revision: result.value.issue.revision }
  const link = await send('link', {
    ...subject,
    reference: 'workstream:old',
    operationId: 'link-1'
  })
  assert.equal((await decide(link)).value.result.reference, 'workstream:old')
  const reserve = async (operationId) => decide(await send('reserve', { ...subject, operationId }))
  const held = await reserve('reserve-1')
  assert.equal((await reserve('reserve-2')).code, 'conflict')
  const release = await send('release', {
    ...subject,
    operationId: 'release-1',
    reservationId: held.value.result.reservationId
  })
  assert.equal((await decide(release)).value.status, 'applied')
  const reservation = await reserve('reserve-3')
  const commit = await send('commit', {
    ...subject,
    operationId: 'commit-1',
    reservationId: reservation.value.result.reservationId,
    reference: 'workstream:new'
  })
  const started = await decide(commit)
  assert.equal(started.value.result.reference, 'workstream:new')
  assert.deepEqual(await decide(commit), started)
  const worked = await invoke('show', context, { target, id: 'QRK-2' })
  assert.equal(worked.value.issue.status, 'in_progress')
  assert.equal(worked.value.issue.linkedWork.length, 2)
  const stale = await send('link', {
    ...subject,
    reference: 'workstream:conflict',
    operationId: 'link-2'
  })
  assert.equal(stale.code, 'conflict')
  const definition = { id: 'build', revision: 4, digest: '1'.repeat(64) }
  const pipelineRun = { kind: 'pipeline-run', runId: 'run:build-on', scopeId: 'scope:1' }
  const providerResults = new Map()
  const submitted = new Map()
  const calls = []
  const providers = {
    ...context,
    requests: {
      send: async ({ pluginKey, name, input, projectKey }) => {
        assert.equal(projectKey, project)
        calls.push(name)
        if (name === 'definitions.list') {
          return {
            available: true,
            result: { items: [{ ...definition, title: 'Build' }], cursor: null }
          }
        }
        const { operationId } = input
        if (name === 'operations.get') {
          return { available: true, result: providerResults.get(operationId) }
        }
        if (pluginKey === 'quirky.pipelines') {
          assert.deepEqual(input.definition, definition)
          if (operationId === 'build-refused') {
            return {
              available: true,
              result: { status: 'refused', operationId, reason: 'Definition changed' }
            }
          }
        }
        assert.equal(input.tracker.namespace, 'quirky.issues')
        assert.equal(input.workspace, 'worktree:t1')
        submitted.set(operationId, input)
        assert.equal(providerResults.has(operationId), false)
        const reference = name === 'runs.start' ? pipelineRun : `run:${operationId}`
        providerResults.set(operationId, { status: 'committed', operationId, reference })
        if (name === 'runs.start') {
          return {
            available: true,
            result: { status: 'refused', operationId, reason: 'start_failed' }
          }
        }
        throw new Error('reply lost')
      }
    }
  }
  const disabled = {
    ...context,
    requests: { send: async () => ({ available: false, reason: 'not_enabled' }) }
  }
  const planStart = async (operationId, issue, provider = 'quirky.workstreams') => {
    const plan = await invoke('start.plan', providers, {
      provider,
      operationId,
      projectKey: project,
      uid: issue.uid,
      revision: issue.revision,
      workspace: 'worktree:t1',
      ...(provider === 'quirky.pipelines' ? { definition } : {})
    })
    return { projectKey: project, digest: plan.value.digest }
  }
  const plan = await planStart('work-1', approved.value.result.issue)
  const pending = async (input = {}) => (await panel('start.pending', input, context)).value
  const reviewed = (await pending()).records[0].request
  assert.equal(reviewed.brief, draft.draft.title)
  assert.equal(reviewed.tracker.id, 'QRK-3')
  assert.equal(reviewed.tracker.projectKey, project)
  assert.deepEqual(await planStart('work-1', approved.value.result.issue), plan)
  await assert.rejects(panel('start.pending'), /scope_denied/)
  const changePrefix = (prefix) => invoke('configure', context, { projectKey: project, prefix })
  assert.equal((await changePrefix('TEAM')).ok, true)
  assert.equal((await invoke('start.approve', providers, plan)).code, 'conflict')
  assert.equal(calls.length, 0)
  assert.equal((await changePrefix('QRK')).ok, true)
  const uncertain = await invoke('start.approve', providers, plan)
  assert.equal(uncertain.value.status, 'uncertain')
  assert.equal(submitted.get('work-1').brief, reviewed.brief)
  assert.deepEqual(submitted.get('work-1').tracker, reviewed.tracker)
  const blocked = await planStart('work-2', approved.value.result.issue)
  assert.equal((await invoke('start.approve', providers, blocked)).code, 'conflict')
  const missing = await invoke('start.approve', disabled, plan)
  assert.equal(missing.value.status, 'uncertain')
  assert.equal(missing.value.reason, 'not_enabled')
  const recovered = await invoke('start.approve', providers, plan)
  assert.equal(recovered.value.reference, 'run:work-1')
  assert.deepEqual(await invoke('start.approve', providers, plan), recovered)
  assert.deepEqual(calls, ['work.create', 'operations.get'])
  assert.equal(
    (await invoke('pipeline.list', disabled, { projectKey: project })).value.reason,
    'not_enabled'
  )
  const selectable = await invoke('pipeline.list', providers, { projectKey: project })
  assert.equal(selectable.value.items[0].revision, 4)
  const task = await invoke('create', context, {
    target,
    kind: 'task',
    title: 'Prepare the archived build',
    status: 'todo'
  })
  for (let index = 0; index < 25; index++) {
    await planStart(`queued-${index}`, task.value.issue)
  }
  const initial = await pending()
  assert.equal(initial.more, true)
  assert.equal(initial.records.length, 25)
  const last = await pending({ after: initial.records.at(-1).cursor })
  assert.equal(last.more, false)
  assert.deepEqual(
    last.records.map((row) => row.request.operationId),
    ['queued-24']
  )
  const absent = await planStart('build-off', task.value.issue, 'quirky.pipelines')
  assert.equal((await invoke('start.approve', disabled, absent)).value.status, 'refused')
  const refused = await planStart('build-refused', task.value.issue, 'quirky.pipelines')
  const declined = await invoke('start.approve', providers, refused)
  assert.equal(declined.value.status, 'refused')
  assert.equal(declined.value.reason, 'Definition changed')
  const canceled = await planStart('build-canceled', task.value.issue, 'quirky.pipelines')
  const beforeCancel = calls.length
  assert.equal((await invoke('start.cancel', providers, canceled)).value.status, 'refused')
  assert.equal((await invoke('start.approve', providers, canceled)).value.status, 'refused')
  assert.equal(calls.length, beforeCancel)
  const live = await planStart('build-on', task.value.issue, 'quirky.pipelines')
  const beforeStart = calls.length
  const ambiguous = await invoke('start.approve', providers, live)
  assert.equal(ambiguous.value.status, 'uncertain')
  assert.equal(ambiguous.value.reason, 'outcome_unknown')
  assert.equal((await invoke('start.cancel', providers, live)).code, 'conflict')
  const duplicate = await planStart('build-again', task.value.issue, 'quirky.pipelines')
  assert.equal((await invoke('start.approve', providers, duplicate)).code, 'conflict')
  const receipt = providerResults.get('build-on')
  for (const invalid of [
    { status: 'missing', operationId: 'build-on' },
    { ...receipt, reference: 'run:build-on' },
    { ...receipt, reference: { ...pipelineRun, runId: '../other' } },
    { ...receipt, operationId: 'other' }
  ]) {
    providerResults.set('build-on', invalid)
    assert.equal((await invoke('start.approve', providers, live)).value.status, 'uncertain')
  }
  providerResults.set('build-on', receipt)
  const startedPipeline = await invoke('start.approve', providers, live)
  assert.equal(startedPipeline.value.status, 'applied')
  assert.deepEqual(JSON.parse(startedPipeline.value.reference), pipelineRun)
  assert.deepEqual(await invoke('start.approve', providers, live), startedPipeline)
  assert.deepEqual(calls.slice(beforeStart), ['runs.start', ...Array(5).fill('operations.get')])
  const linkedPipeline = await invoke('show', context, { target, id: task.value.issue.id })
  assert.deepEqual(linkedPipeline.value.issue.linkedWork, [
    { kind: 'external', provider: 'quirky.pipelines', reference: startedPipeline.value.reference }
  ])
  const expired = await send('propose', { ...draft, operationId: 'file-expired' })
  const now = Date.now
  try {
    Date.now = () => expired.value.expiresAt
    assert.equal((await decide(expired)).code, 'conflict')
    assert.equal((await send('outcome', { operationId: 'file-expired' })).value.status, 'expired')
  } finally {
    Date.now = now
  }
  const yaml = `id: annotate
name: Annotate a new bug
claims_issue: false
approval: ask
max_active: 1
trigger:
  type: issue
  match: { kind: [bug] }
  accept_automation_filed: false
start: annotate
steps:
  annotate:
    issue_action: { comment: "Remember to check both tabs" }
    next: tell
  tell:
    notify: { to: [desktop, mobile], text: "Check complete" }
    next: end
`
  const validation = await invoke('workflow.validate', disabled, { target, yaml })
  assert.deepEqual(validation.value.problems, [])
  const handoff = `${yaml.slice(0, yaml.indexOf('    issue_action:'))}    action: hand_to_bot
    bot: scout
    done: end
`
  const unavailable = await invoke('workflow.validate', disabled, { target, yaml: handoff })
  assert.ok(unavailable.value.problems.some((problem) => problem.code === 'bots_unavailable'))
  const createRule = () => invoke('workflow.save', disabled, { target, yaml, ifRevision: 0 })
  const saved = await createRule()
  assert.equal((await createRule()).code, 'conflict')
  assert.equal(saved.ok, true, JSON.stringify(saved))
  const enabled = await invoke('workflow.setEnabled', disabled, {
    target,
    workflow: 'annotate',
    enabled: true
  })
  assert.equal(enabled.ok, true, JSON.stringify(enabled))
  const listRules = await invoke('workflow.list', disabled, { target })
  assert.equal(listRules.value.workflows.length, 1)
  const inspected = await invoke('workflow.get', disabled, { target, workflow: 'annotate' })
  assert.equal(inspected.value.workflow.yaml, yaml)
  const settings = (patch = {}, from = context) => invoke('workflow.settings', from, patch)
  await assert.rejects(settings({}, phone), /scope_denied/)
  await assert.rejects(settings({}, agent), /scope_denied/)
  await assert.rejects(
    settings(
      {},
      {
        ...context,
        projects: {
          catalog: async () => ({
            ...(await context.projects.catalog()),
            approved: [project, 'project:p2']
          })
        }
      }
    ),
    /scope_denied/
  )
  const expected = (await settings()).value.version
  await assert.rejects(settings({ expected, hostMaxActive: 101 }))
  const paused = (await settings({ expected, paused: true })).value
  assert.equal(paused.paused, true)
  assert.equal((await settings({ expected, hostMaxActive: 2 })).code, 'conflict')
  await assert.rejects(settings({ expected: paused.version, paused: false }))
  const item = await invoke('create', context, {
    target,
    title: 'Tab order changes after a restart',
    kind: 'bug'
  })
  const jobId = randomUUID()
  const lease = { jobId, token: randomUUID() }
  let checkpoint = null
  let valid = true
  const alerts = []
  const jobContext = {
    projectAlerts: {
      send: async (input) => {
        alerts.push(input)
        return { delivered: true }
      }
    },
    ...disabled,
    invocation: { kind: 'job', subject: jobId, projectKeys: [project] },
    jobs: {
      verify: async ({ lease: proof }) => {
        assert.deepEqual(proof, lease)
        if (!valid) {
          throw new Error('stale_lease')
        }
        return { expiresAt: Date.now() + 60000 }
      },
      checkpoint: async (input) => {
        assert.deepEqual(input.lease, lease)
        checkpoint = input.checkpoint
        assert.equal(input.status, 'queued')
      }
    }
  }
  const tick = () =>
    invoke('automation.tick', jobContext, {
      job: { handler: 'automation', version: 1, jobId, checkpoint },
      lease
    })
  await assert.rejects(
    invoke('automation.tick', context, {
      job: { handler: 'automation', version: 1, jobId, checkpoint },
      lease
    }),
    /scope_denied/
  )
  valid = false
  await assert.rejects(tick(), /stale_lease/)
  valid = true
  assert.equal((await tick()).errors, 0)
  const waiting = (await settings()).value
  assert.equal(waiting.heldByPause, 1)
  const resume = { paused: false, onResume: 'start' }
  assert.equal((await settings({ ...resume, expected: paused.version })).code, 'conflict')
  assert.equal((await settings({ ...resume, expected: waiting.version })).value.paused, false)
  assert.equal((await tick()).errors, 0)
  assert.equal((await tick()).errors, 0)
  const history = await invoke('workflow.runs.list', disabled, {
    target,
    issue: item.value.issue.id
  })
  assert.equal(history.value.runs.length, 1)
  assert.equal(history.value.runs[0].state, 'done')
  const after = await invoke('show', context, { target, id: item.value.issue.id })
  assert.equal(
    after.value.activity.filter((a) => a.body === 'Remember to check both tabs').length,
    1
  )
  await tick()
  const notices = alerts.filter((alert) => alert.body === 'Check complete')
  assert.equal(notices.length, 1)
  assert.equal(notices[0].projectKey, project)
  assert.deepEqual(notices[0].lease, lease)
  assert.deepEqual(notices[0].to, ['desktop', 'mobile'])
  assert.match(notices[0].operationId, /^[0-9a-f]{64}$/)
  const editRule = (input, from = { ...agent, requests: disabled.requests }) =>
    tools(
      { method: 'call', name: 'workflow_save', input: { workflow: 'annotate', ...input } },
      from
    )
  const changes = { yaml: yaml.replace('both tabs', 'three tabs'), ifRevision: 1 }
  await assert.rejects(editRule(changes, phone), /scope_denied/)
  await assert.rejects(editRule(changes, context), /scope_denied/)
  await assert.rejects(
    tools({ method: 'call', name: 'workflow_review', input: {} }),
    /scope_denied/
  )
  assert.equal((await editRule({ yaml })).code, 'invalid_argument')
  assert.equal((await editRule({ ...changes, target })).code, 'invalid_argument')
  const firstEdit = await editRule(changes)
  assert.equal(firstEdit.value.proposedRev, 2)
  assert.equal((await editRule(changes)).code, 'conflict')
  const replacement = yaml.replace('both tabs', 'all tabs')
  const secondEdit = await editRule({ yaml: replacement, ifRevision: 2 })
  assert.equal(secondEdit.value.proposedRev, 3)
  assert.equal(secondEdit.value.workflow.yaml, yaml)
  assert.equal(secondEdit.value.workflow.proposed.yaml, replacement)
  assert.equal(secondEdit.value.workflow.proposed.author.kind, 'unknown-agent')
  const accepted = await invoke('workflow.review', disabled, {
    target,
    workflow: 'annotate',
    rev: 3,
    decision: 'accept',
    contentHash: secondEdit.value.workflow.proposed.contentHash
  })
  assert.equal(accepted.value.workflow.yaml, replacement)
  const worktreeId = 'repo::/sibling'
  const source = {
    workspace: `worktree:${worktreeId}`,
    branch: 'verify-branch',
    commit: 'b'.repeat(40),
    agent: 'codex',
    session: 'a'.repeat(64)
  }
  const author = {
    ...agent,
    projects: {
      catalog: async () => {
        const identities = await context.projects.catalog()
        identities.worktrees.push({ id: worktreeId, repoId: 'repo', projectId: 'p1' })
        return identities
      }
    },
    invocation: { ...agent.invocation, source }
  }
  const fileFromAgent = {
    method: 'call',
    name: 'create',
    input: { title: 'Overflow when opening a pinned dashboard', kind: 'bug' }
  }
  const guarded = await tools(fileFromAgent, author)
  assert.equal(guarded.ok, true, JSON.stringify(guarded))
  assert.deepEqual(guarded.value.issue.filedBy, {
    kind: 'agent',
    tool: 'codex',
    model: null,
    session: { agentSessionId: source.session },
    worktreeId,
    branch: source.branch,
    commit: source.commit
  })
  const probes = []
  jobContext.repositoryReviews = {
    inspect: async (query) => {
      probes.push(query)
      return { state: 'unknown' }
    }
  }
  assert.equal((await tick()).errors, 0)
  const heldHistory = await invoke('workflow.runs.list', disabled, {
    target,
    issue: guarded.value.issue.id
  })
  assert.equal(heldHistory.value.runs.length, 1)
  assert.equal(heldHistory.value.runs[0].state, 'held')
  assert.ok(heldHistory.value.runs[0].holds.some((hold) => hold.reason === 'branch'))
  assert.ok(
    probes.some(
      (q) => q.projectKey === project && q.repoId === 'repo' && q.branch === source.branch
    )
  )
  assert.equal(
    (await invoke('show', context, { target, id: guarded.value.issue.id })).value.activity.some(
      (a) => a.body === 'Remember to check both tabs'
    ),
    false
  )
  const exportDebate = manifest.contributes.consultExports.command
  const debate = {
    version: 1,
    projectKey: project,
    title: 'Cache policy',
    context: 'Cache review',
    summary: 'Keep a short cache',
    openPoints: 'Check TTL'
  }
  const origin = {
    ...context,
    invocation: { kind: 'consult', subject: 'a'.repeat(64), projectKeys: [project] }
  }
  await assert.rejects(invoke(exportDebate, context, debate), /scope_denied/)
  await assert.rejects(
    invoke(exportDebate, origin, { ...debate, projectKey: 'project:p2' }),
    /scope_denied/
  )
  const debateReceipt = await invoke(exportDebate, origin, debate)
  assert.match(debateReceipt.reference, /^QRK-D[0-9]+$/)
  await assert.rejects(
    invoke(exportDebate, origin, { ...debate, title: 'Different' }),
    /revision_conflict/
  )
  plugin.dispose()
  await assert.rejects(invoke('show', context, ref), /scope_denied/)
  const { default: reloaded } = await import(`${url.href}?generation=next`)
  const next = await preparePlugin(reloaded, commands, ['pullRequest.observed'])
  assert.deepEqual(await next(exportDebate, origin, debate), debateReceipt)
  const savedDebate = (
    await next('decision.show', context, { target, id: debateReceipt.reference })
  ).value
  assert.equal(savedDebate.decision.decision, debate.summary)
  assert.equal(savedDebate.decision.consequences, debate.openPoints)
  assert.equal(savedDebate.activity.length, 1)
  assert.deepEqual(await next('export.outcome', consumer, { operationId: 'commit-1' }), started)
  assert.deepEqual(await next('start.approve', providers, live), startedPipeline)
  assert.deepEqual(calls.slice(beforeStart), ['runs.start', ...Array(5).fill('operations.get')])
  const detail = await next('show', context, ref)
  assert.equal(detail.value.activity.at(-1).body, 'Investigating')
  assert.equal(detail.value.issue.status, 'in_progress')
  const observe = (key, state, body) =>
    next.emit('pullRequest.observed', context, {
      projectKey: key,
      worktreeId: 't1',
      body,
      pr: {
        number: 87,
        url: 'https://example.org/tools/pull/87',
        state,
        title: 'Make closing work',
        checksStatus: 'success',
        headRefName: 'tidy'
      }
    })
  await observe('project:other', 'merged', 'Fixes QRK-1')
  assert.equal((await next('show', context, ref)).value.issue.status, 'in_progress')
  await observe(project, 'open', 'See QRK-1')
  const linked = await next('show', context, ref)
  assert.ok(
    linked.value.issue.linkedWork.some(
      (w) => w.kind === 'pr' && w.number === 87 && w.via === 'body'
    )
  )
  await observe(project, 'merged', null)
  assert.equal((await next('show', context, ref)).value.issue.status, 'in_progress')
  await observe(project, 'merged', 'Fixes QRK-1')
  assert.equal((await next('show', context, ref)).value.issue.status, 'done')
  assert.equal(
    (await next('show', context, { target: { project: 'project:other' }, id: 'QRK-1' })).code,
    'not_found'
  )

  const voiceWriter = { ...context, invocation: { ...avatar, subject: 'a'.repeat(64) } }
  const write = (name, input, key = project) =>
    next(manifest.contributes.tools, voiceWriter, { method: 'call', projectKey: key, name, input })
  const shared = await next(manifest.contributes.tools, voiceWriter, {
    method: 'list',
    projectKey: project
  })
  assert.deepEqual(
    shared.tools.map((tool) => tool.name),
    manifest.contributes.avatarActions
  )
  assert.equal((await write('show', { id: 'QRK-1' })).value.issue.id, 'QRK-1')
  await assert.rejects(write('claim', {}), /scope_denied/)
  await assert.rejects(
    write('comment', { id: 'QRK-1', body: 'Spoof' }, 'project:other'),
    /scope_denied/
  )
  const suggestion = { kind: 'task', title: 'Schedule a review of the keybindings' }
  assert.equal(
    (await write('create', { ...suggestion, notDuplicate: true })).code,
    'invalid_argument'
  )
  const createdByVoice = await write('create', suggestion)
  assert.equal(createdByVoice.ok, true, JSON.stringify(createdByVoice))
  const voiceIssue = createdByVoice.value.issue
  assert.deepEqual(Object.keys(voiceIssue).sort(), ['id', 'projectKey', 'revision', 'uid'])
  const duplicateByVoice = await write('create', suggestion)
  assert.equal(duplicateByVoice.value.kind, 'duplicates')
  assert.deepEqual(duplicateByVoice.value.matches[0].issue, voiceIssue)
  const voiceEdit = { id: voiceIssue.id, priority: 'high' }
  assert.equal((await write('update', voiceEdit)).code, 'invalid_argument')
  const changeByVoice = () => write('update', { ...voiceEdit, ifRevision: voiceIssue.revision })
  assert.equal((await changeByVoice()).ok, true)
  assert.equal((await changeByVoice()).code, 'conflict')
  assert.equal(
    (await write('comment', { id: voiceIssue.id, body: 'Check the laptop layout' })).ok,
    true
  )
  const voiceDetail = (await next('show', context, { target, id: voiceIssue.id })).value
  assert.equal(voiceDetail.issue.filedBy.tool, 'avatar')
  assert.equal(voiceDetail.issue.filedBy.session.agentSessionId, voiceWriter.invocation.subject)
  assert.equal(voiceDetail.issue.priority, 'high')
  assert.equal(voiceDetail.activity.at(-1).actor.tool, 'avatar')

  const bot = {
    ...context,
    invocation: { kind: 'bot', subject: 'b'.repeat(64), projectKeys: [project] }
  }
  const botCall = (name, input) =>
    next(manifest.contributes.tools, bot, { method: 'call', projectKey: project, name, input })
  const botCatalog = await next(manifest.contributes.tools, bot, {
    method: 'list',
    projectKey: project
  })
  assert.deepEqual(
    botCatalog.tools.map((tool) => tool.name),
    manifest.contributes.botActions
  )
  await assert.rejects(botCall('update', voiceEdit), /scope_denied/)
  await assert.rejects(botCall('claim', {}), /scope_denied/)
  assert.equal(
    (await botCall('create', { ...suggestion, notDuplicate: true })).code,
    'invalid_argument'
  )
  const botFiled = await botCall('create', {
    kind: 'task',
    title: 'Document a screen reader shortcut'
  })
  assert.equal(botFiled.ok, true, JSON.stringify(botFiled))
  const id = botFiled.value.issue.id
  assert.equal((await botCall('list', { text: 'screen reader' })).ok, true)
  assert.equal((await botCall('comment', { id, body: 'Read the instructions aloud' })).ok, true)
  const botDetail = (await botCall('show', { id })).value
  assert.equal(botDetail.issue.filedBy.tool, 'bot')
  assert.equal(botDetail.issue.filedBy.session.agentSessionId, bot.invocation.subject)
  assert.equal(botDetail.activity.at(-1).actor.tool, 'bot')
})
