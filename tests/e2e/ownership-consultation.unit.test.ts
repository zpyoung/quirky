import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  FOLDER,
  ownershipHost,
  PROJECT,
  type OwnershipHost,
  type Review,
  type Tree
} from './helpers/ownership-plugin-host'

const RECONCILE = 'plugins/issues/src/workflows/workflow-launch-reconcile.ts'
const PANEL = 'plugins/issues/src/ui/panel.ts'
const RECEIPT_CONTRACT = 'plugins/pipelines/src/contracts/pipelines-exports-v1.ts'
const NOTES = { id: 'notes', label: 'Notes', roots: ['plugins/notes/'], contracts: [] }
const PLUGIN_DOMAINS = ['issues', 'pipelines', 'workstreams'].map((id) => ({
  id,
  label: id,
  roots: [`plugins/${id}/`],
  contracts: [`plugins/${id}/src/contracts/`]
}))

/** The plan for resuming an Issues workflow whose launch reply was lost. */
const RESTART_PLAN = [
  {
    id: 'resume-intent',
    behavior: 'launch-intent',
    paths: [RECONCILE],
    contracts: [],
    newMechanism: null
  },
  {
    id: 'find-earlier-launch',
    behavior: 'lost-launch-recovery',
    paths: ['plugins/issues/src/workflows/workflow-providers.ts'],
    contracts: [{ plugin: 'quirky.pipelines', operation: 'operations.get', version: 1 }],
    newMechanism: null
  },
  {
    id: 'check-workspace',
    behavior: 'workspace-lease',
    paths: ['plugins/issues/src/workflows/workflow-providers.ts'],
    contracts: [{ plugin: 'quirky.workstreams', operation: 'scope.acquire', version: 1 }],
    newMechanism: null
  }
]

let host: OwnershipHost
let tree: Tree
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 24, 9) })
})
afterEach(() => {
  host.close()
  vi.useRealTimers()
})

const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000)
const domain = (review: Review, id: string) => {
  const found = review.domains.find((entry) => entry.domain === id)
  if (!found) {
    throw new Error(`No review for ${id}`)
  }
  return found
}
const lead = () => host.agent('lead-session', `worktree:${tree.id}`)
const ownerOf = (id: string) => host.agent(`${id}-owner-session`, `worktree:${tree.id}`)
const check = (at = tree) => host.review('ownership_check', { workspaceId: `worktree:${at.id}` })
const answer = (review: Review, id: string, input: Record<string, unknown>) =>
  host.call(
    'ownership_answer',
    { consultationId: domain(review, id).consultation?.id, ...input },
    ownerOf(id)
  )

/** Sets everything up the way a person would after the manual pilot. */
async function consulting() {
  host = await ownershipHost()
  tree = await host.worktree('restart')
  await host.adoptMap(tree, { domains: [...PLUGIN_DOMAINS, NOTES] })
  await host.finishPilot(tree)
  for (const { id } of [...PLUGIN_DOMAINS, NOTES]) {
    await host.act({ action: 'domain.owner', domain: id, agent: 'claude' })
  }
  expect(await host.act({ action: 'consultation.set', automatic: true })).toMatchObject({
    ok: true
  })
  return host.workstream(tree)
}

it('names all three owners before the work starts, keeps their constraints and asks nobody else', async () => {
  await consulting()
  const plan = await host.review(
    'ownership_plan',
    { title: 'Resume after a restart', changes: RESTART_PLAN },
    lead()
  )
  expect(new Set(plan.domains.map((entry) => entry.domain))).toEqual(
    new Set(['issues', 'pipelines', 'workstreams'])
  )
  expect(
    plan.domains.map((entry) => entry.items.find(({ mechanism }) => mechanism)?.mechanism)
  ).toEqual(
    expect.arrayContaining([
      'issues.reviewed-launch',
      'pipelines.launch-receipt',
      'workstreams.workspace-lease'
    ])
  )
  expect(new Set(host.launches.map(({ title }) => title))).toEqual(
    new Set(['issues owner', 'pipelines owner', 'workstreams owner'])
  )

  const agreed = {
    issues: 'Save the dispatched attempt first.',
    pipelines: 'Ask for the receipt under the same operation ID.',
    workstreams: 'Do not release a lease you did not acquire.'
  }
  for (const [id, constraint] of Object.entries(agreed)) {
    expect(
      await answer(plan, id, { outcome: 'constrain', constraints: [constraint] })
    ).toMatchObject({ ok: true, value: { state: 'settled' } })
  }

  await host.restart()
  const resumed = await host.review(
    'ownership_plan',
    { title: 'Resume after a restart', changes: RESTART_PLAN },
    lead()
  )
  for (const [id, constraint] of Object.entries(agreed)) {
    expect(domain(resumed, id)).toMatchObject({
      constraints: expect.arrayContaining([constraint]),
      coverage: { covered: true }
    })
  }
  expect(host.launches).toHaveLength(3)
})

const panelSchema = z.object({
  settings: z.object({
    automaticConsultation: z.boolean(),
    domains: z.array(z.object({ id: z.string(), enforced: z.boolean() }))
  }),
  maps: z.array(z.object({ state: z.string(), revision: z.number() })),
  rules: z.array(z.object({ id: z.string(), state: z.string(), stale: z.boolean() })),
  changes: z.array(
    z.object({
      id: z.string(),
      held: z.boolean(),
      authorizations: z.array(
        z.object({ domain: z.string(), kind: z.string(), reference: z.string() })
      ),
      exceptions: z.array(
        z.object({
          domain: z.string(),
          actor: z.string(),
          reason: z.string(),
          paths: z.number()
        })
      )
    })
  )
})
const panel = async () => panelSchema.parse(await host.panel())
const authorizations = async (review: Review) =>
  (await panel()).changes.find(({ id }) => id === review.changeId)?.authorizations

it('lets an accepted rule cover a routine edit without waking anyone, but not a shared contract', async () => {
  await consulting()
  await host.value('ownership_rule_propose', {
    domain: 'issues',
    text: 'Panel wording and layout need no review.',
    paths: ['plugins/issues/src/ui/']
  })
  host.put(tree.path, PANEL, 'new layout\n')
  const [rule] = (await panel()).rules
  await host.act({ action: 'rule.accept', ruleId: rule?.id })

  const routine = await check()
  expect(domain(routine, 'issues').coverage).toMatchObject({
    covered: true,
    by: [{ kind: 'rule', reference: rule?.id }]
  })
  expect(host.launches).toEqual([])
  expect(await authorizations(routine)).toEqual([
    expect.objectContaining({ domain: 'issues', kind: 'rule', reference: rule?.id })
  ])

  host.put(tree.path, RECEIPT_CONTRACT, 'changed contract\n')
  const wider = await check()
  expect(domain(wider, 'pipelines').coverage.covered).toBe(false)
  expect(new Set(domain(wider, 'issues').items.map((item) => item.class))).toEqual(
    new Set(['contract', 'internal'])
  )
  expect(new Set(host.launches.map(({ title }) => title))).toEqual(
    new Set(['issues owner', 'pipelines owner'])
  )
})

it('needs a new answer for new content, and never takes silence for one', async () => {
  const workstreamId = await consulting()
  await host.act({ action: 'domain.enforce', domain: 'issues', enforced: true })
  host.put(tree.path, PANEL, 'first version\n')
  const first = await check()
  expect(await host.gate(first.changeId)).toBe('ownership_held')
  await answer(first, 'issues', { outcome: 'approve' })
  expect(await host.gate(first.changeId)).toBe('passed')

  await host.git(tree.path, 'commit', '-qam', 'Commit the reviewed content')
  expect(await host.gate(first.changeId)).toBe('passed')
  host.put(tree.path, 'plugins/notes/src/notes.ts', 'an unrelated edit\n')
  expect(await host.gate(first.changeId)).toBe('passed')

  host.put(tree.path, PANEL, 'second version\n')
  const second = await check()
  expect(domain(second, 'issues').coverage.reasons).toContain('waiting_for_owner')
  expect(domain(second, 'issues').consultation?.id).not.toBe(
    domain(first, 'issues').consultation?.id
  )
  expect(await host.gate(first.changeId)).toBe('ownership_held')

  later(31)
  await host.tick()
  const asked = domain(await check(), 'issues').consultation
  expect(asked).toMatchObject({ state: 'waiting-person', answerBy: 'owner', overdue: false })
  expect((asked?.deadlineAt ?? 0) - Date.now()).toBe(24 * 60 * 60_000)
  later(25 * 60)
  await host.tick()
  expect(domain(await check(), 'issues').coverage.reasons).toContain('overdue')
  expect(await host.gate(first.changeId)).toBe('ownership_held')
  expect(await answer(second, 'issues', { outcome: 'approve' })).toMatchObject({
    ok: false,
    code: 'not_waiting'
  })

  const decision = z
    .object({ consultations: z.array(z.object({ decisionId: z.string() })) })
    .parse(await host.value('ownership_consult', { changeId: first.changeId, domain: 'issues' }))
    .consultations.at(0)
  await host.answerAsPerson(workstreamId, decision?.decisionId ?? '', {
    text: 'Let me look at this first.'
  })
  await host.tick()
  expect(await host.gate(first.changeId)).toBe('ownership_held')
})

it('gives a behavior one writer, and sends a second one in another worktree to a person', async () => {
  await consulting()
  const plan = [{ ...RESTART_PLAN[0] }]
  const first = await host.review('ownership_plan', { title: 'First', changes: plan }, lead())
  await answer(first, 'issues', { outcome: 'constrain', constraints: ['Keep one launcher.'] })

  later(1)
  const other = await host.worktree('second')
  await host.workstream(other)
  const rival = host.agent('rival-session', 'worktree:second')
  const second = await host.review('ownership_plan', { title: 'Second', changes: plan }, rival)
  expect(domain(second, 'issues')).toMatchObject({
    conflicts: [first.changeId],
    coverage: { covered: false },
    consultation: { state: 'waiting-person', answerBy: 'owner' }
  })
  expect(second.overlaps).toEqual([expect.objectContaining({ changeId: first.changeId })])

  await host.restart()
  const briefing = await host.value(
    'ownership_resume',
    { domain: 'issues' },
    host.agent('fresh-owner-session', 'worktree:restart')
  )
  expect(briefing).toMatchObject({
    decisions: expect.arrayContaining([
      expect.objectContaining({ outcome: 'constrain', constraints: ['Keep one launcher.'] })
    ]),
    conflicts: [
      {
        mechanism: 'issues.reviewed-launch',
        changes: [
          { changeId: first.changeId, workspaceId: 'worktree:restart' },
          { changeId: second.changeId, workspaceId: 'worktree:second' }
        ]
      }
    ]
  })
  // The first writer keeps its agreement.
  const again = await host.review('ownership_plan', { title: 'First', changes: plan }, lead())
  expect(domain(again, 'issues').coverage.covered).toBe(true)
})

it('refuses an approval from whoever wrote the change', async () => {
  await consulting()
  host.put(tree.path, PANEL, 'broken\n')
  const plan = await host.review(
    'ownership_plan',
    {
      title: 'Fix the panel',
      changes: [{ id: 'fix', behavior: null, paths: [PANEL], contracts: [], newMechanism: null }]
    },
    lead()
  )
  const consultationId = domain(plan, 'issues').consultation?.id
  expect(
    await host.call('ownership_answer', { consultationId, outcome: 'approve' }, lead())
  ).toMatchObject({ code: 'self_review' })
  expect(await host.call('ownership_answer', { consultationId, outcome: 'approve' })).toMatchObject(
    { code: 'identity_required' }
  )
  await answer(plan, 'issues', { outcome: 'take', note: 'I will fix the layout.' })

  host.put(tree.path, PANEL, 'fixed by the owner\n')
  const fixed = await check()
  expect(domain(fixed, 'issues').consultation).toMatchObject({
    state: 'waiting-person',
    answerBy: 'owner'
  })
  expect(host.launches).toHaveLength(1)

  // Leading a change with a session that has spoken for the domain counts as writing it.
  const other = await host.worktree('led-by-owner')
  await host.workstream(other)
  const led = await host.review(
    'ownership_plan',
    {
      title: 'Another panel fix',
      changes: [{ id: 'fix', behavior: null, paths: [PANEL], contracts: [], newMechanism: null }]
    },
    host.agent('issues-owner-session', 'worktree:led-by-owner')
  )
  expect(domain(led, 'issues').consultation?.answerBy).toBe('owner')
})

it('carries a delegated, challenged or escalated question to its end', async () => {
  const workstreamId = await consulting()
  host.put(tree.path, PANEL, 'delegate me\n')
  const review = await check()
  expect(
    await answer(review, 'issues', { outcome: 'delegate', delegateTo: 'issues', note: 'Loop' })
  ).toMatchObject({ code: 'delegation_loop' })
  await answer(review, 'issues', {
    outcome: 'delegate',
    delegateTo: 'pipelines',
    note: 'Pipelines renders this.'
  })
  const passedOn = await check()
  expect(domain(passedOn, 'issues').consultation).toMatchObject({ state: 'waiting-owner' })
  await host.call(
    'ownership_answer',
    { consultationId: domain(passedOn, 'issues').consultation?.id, outcome: 'approve' },
    ownerOf('pipelines')
  )
  expect(domain(await check(), 'issues').coverage.covered).toBe(true)

  host.put(tree.path, PANEL, 'challenge me\n')
  await answer(await check(), 'issues', { outcome: 'challenge', note: 'This hides the error.' })
  const challenged = await check()
  expect(domain(challenged, 'issues').coverage.reasons).toContain('answered:challenge')
  expect(host.inbox.shown).toHaveLength(0)
  await host.value('ownership_consult', { changeId: challenged.changeId })
  expect(domain(await check(), 'issues').consultation?.state).toBe('waiting-person')

  host.put(tree.path, PANEL, 'escalate me\n')
  const escalated = await check()
  await answer(escalated, 'issues', { outcome: 'escalate', note: 'This is a product choice.' })
  const { consultations } = z
    .object({ consultations: z.array(z.object({ decisionId: z.string() })) })
    .parse(await host.value('ownership_consult', { changeId: escalated.changeId }))
  await host.answerAsPerson(workstreamId, consultations[0]?.decisionId ?? '', {
    optionId: 'approve',
    text: 'Keep the old label.'
  })
  await host.tick()
  expect(domain(await check(), 'issues')).toMatchObject({
    coverage: { covered: true },
    constraints: expect.arrayContaining(['Keep the old label.'])
  })
})

it('returns to advice when enforcement and consultation are turned off, and keeps every decision', async () => {
  await consulting()
  await host.act({ action: 'domain.enforce', domain: 'issues', enforced: true })
  host.put(tree.path, PANEL, 'agreed\n')
  const agreed = await check()
  await answer(agreed, 'issues', { outcome: 'approve' })
  host.put(tree.path, PANEL, 'agreed, then changed\n')
  await check()
  expect(await host.gate(agreed.changeId)).toBe('ownership_held')

  await host.act({ action: 'domain.enforce', domain: 'issues', enforced: false })
  await host.act({ action: 'consultation.set', automatic: false })
  const woken = host.launches.length
  expect(await host.gate(agreed.changeId)).toBe('passed')
  host.put(tree.path, PANEL, 'agreed\n')
  const advisory = await check()
  expect(domain(advisory, 'issues').coverage).toMatchObject({
    covered: true,
    by: [{ kind: 'decision' }]
  })
  host.put(tree.path, PANEL, 'a third version\n')
  const uncovered = await check()
  expect(uncovered).toMatchObject({ held: false, wouldHold: [{ domain: 'issues' }] })
  expect(host.launches).toHaveLength(woken)
  expect((await panel()).maps).toEqual([expect.objectContaining({ state: 'adopted', revision: 1 })])

  const { consultations } = z
    .object({ consultations: z.array(z.object({ answerBy: z.string(), state: z.string() })) })
    .parse(await host.value('ownership_consult', { changeId: agreed.changeId }))
  expect(consultations).toEqual([{ answerBy: 'owner', state: 'waiting-person' }])
})

it('keeps consultation and enforcement off until a person has reviewed five checked changes', async () => {
  host = await ownershipHost()
  tree = await host.worktree('restart')
  await host.adoptMap(tree)
  expect(await host.act({ action: 'consultation.set', automatic: true })).toMatchObject({
    code: 'pilot_incomplete'
  })
  expect(
    await host.act({ action: 'domain.enforce', domain: 'issues', enforced: true })
  ).toMatchObject({ code: 'pilot_incomplete' })
  await host.finishPilot(tree)
  expect(
    await host.act({ action: 'domain.enforce', domain: 'pipelines', enforced: true })
  ).toMatchObject({ code: 'pilot_incomplete' })
  expect(
    await host.act({ action: 'domain.enforce', domain: 'issues', enforced: true })
  ).toMatchObject({ ok: true })
})

it('keeps a question it could not file, and files it once Workstreams can take it', async () => {
  host = await ownershipHost()
  tree = await host.worktree('restart')
  await host.adoptMap(tree)
  await host.finishPilot(tree)
  await host.act({ action: 'domain.enforce', domain: 'issues', enforced: true })
  host.put(tree.path, PANEL, 'needs an answer\n')
  const { changeId } = await check()
  const consult = () => host.value('ownership_consult', { changeId })
  const blocked = (reason: string) => ({
    consultations: [expect.objectContaining({ state: 'filing', blocked: reason })]
  })

  const workstreams = host.plugins.get('quirky.workstreams')
  if (!workstreams) {
    throw new Error('Expected Workstreams')
  }
  host.plugins.delete('quirky.workstreams')
  expect(await consult()).toEqual(blocked('not_enabled'))
  const { contributes } = workstreams.manifest
  host.plugins.set('quirky.workstreams', {
    ...workstreams,
    manifest: {
      ...workstreams.manifest,
      contributes: {
        ...contributes,
        provides: contributes.provides?.map((route) => ({ ...route, version: 1 }))
      }
    }
  })
  expect(await consult()).toEqual(blocked('incompatible'))
  host.plugins.set('quirky.workstreams', workstreams)
  expect(await consult()).toEqual(blocked('not_in_workstream'))
  expect(await host.gate(changeId)).toBe('ownership_held')

  await host.workstream(tree)
  await host.tick()
  expect(await consult()).toEqual({
    consultations: [expect.objectContaining({ state: 'waiting-person', blocked: null })]
  })
  expect(host.inbox.shown).toHaveLength(1)
})

const consultAbout = async (changeId: string) =>
  z
    .object({ consultations: z.array(z.object({ decisionId: z.string() })) })
    .parse(await host.value('ownership_consult', { changeId })).consultations[0]?.decisionId ?? ''

it('keeps checking when Workstreams loses its grant, and catches up once it returns', async () => {
  await consulting()
  const workstreams = host.plugins.get('quirky.workstreams')
  if (!workstreams) {
    throw new Error('Expected Workstreams')
  }
  host.plugins.set('quirky.workstreams', { ...workstreams, projectScopes: [FOLDER] })
  host.put(tree.path, PANEL, 'asked without a grant\n')
  expect(domain(await check(), 'issues').coverage.reasons).toContain('not_asked:not_enabled')

  host.plugins.set('quirky.workstreams', workstreams)
  await host.tick()
  expect(domain(await check(), 'issues').consultation).toMatchObject({ state: 'waiting-owner' })
  host.plugins.delete('quirky.workstreams')
  await host.tick()
  host.plugins.set('quirky.workstreams', workstreams)
  await host.tick()
  expect(domain(await check(), 'issues').coverage.reasons).toEqual([
    'waiting_for_owner',
    'internal'
  ])
})

it('keeps a long answer while the background job and another check send it too', async () => {
  await consulting()
  host.put(tree.path, PANEL, 'long answer\n')
  const review = await check()
  const constraints = Array.from({ length: 6 }, (_, index) => `${index}`.padEnd(900, '.'))
  const [answered] = await Promise.all([
    answer(review, 'issues', { outcome: 'constrain', constraints }),
    host.tick(),
    check()
  ])
  expect(answered).toMatchObject({ ok: true })
  expect(domain(await check(), 'issues')).toMatchObject({
    constraints: expect.arrayContaining(constraints),
    coverage: { covered: true }
  })
})

it('lets a newer objection to a plan replace an earlier agreement', async () => {
  await consulting()
  const path = 'plugins/issues/src/workflows/workflow-providers.ts'
  const use = {
    id: 'use',
    behavior: 'lost-launch-recovery',
    paths: [path],
    contracts: [],
    newMechanism: null
  }
  const plan = (changes: (typeof use | Record<string, unknown>)[]) =>
    host.review('ownership_plan', { title: 'Use the receipt', changes }, lead())
  await answer(await plan([use]), 'pipelines', { outcome: 'approve' })
  host.put(tree.path, path, 'use it\n')
  expect(domain(await check(), 'pipelines').coverage.covered).toBe(true)

  const wider = await plan([
    use,
    { ...use, id: 'contract', behavior: null, paths: [RECEIPT_CONTRACT] }
  ])
  expect(
    await answer(wider, 'pipelines', { outcome: 'challenge', note: 'Do not read it here.' })
  ).toMatchObject({ ok: true })
  expect(domain(await check(), 'pipelines').coverage.covered).toBe(false)
})

it('takes an early approval from a person, and withdraws open questions with the data', async () => {
  const workstreamId = await consulting()
  host.put(tree.path, PANEL, 'answered early\n')
  const early = await check()
  await host.answerAsPerson(workstreamId, await consultAbout(early.changeId), {
    optionId: 'constrain',
    text: 'Keep the old label.'
  })
  expect(domain(await check(), 'issues')).toMatchObject({
    coverage: { covered: true },
    constraints: expect.arrayContaining(['Keep the old label.'])
  })

  await host.act({ action: 'consultation.set', automatic: false })
  host.put(tree.path, PANEL, 'still open\n')
  const open = await consultAbout((await check()).changeId)
  expect(host.inbox.shown).toEqual([open])
  await host.act({ action: 'project.delete' })
  expect(() => host.inbox.answer(PROJECT, open)).toThrow('No open question')
})

it('asks again after a workstream reopens, and leaves no copy of the withdrawn questions', async () => {
  const workstreamId = await consulting()
  host.put(tree.path, PANEL, 'asked before closing\n')
  host.put(tree.path, 'plugins/notes/src/notes.ts', 'asked before closing\n')
  await answer(await check(), 'notes', { outcome: 'escalate', note: 'This is a product choice.' })
  const states = (reviewed: Review) =>
    ['issues', 'notes'].map((id) => domain(reviewed, id).consultation?.state)
  expect(states(await check())).toEqual(['waiting-owner', 'waiting-person'])

  const { preview } = z
    .object({ preview: z.object({ previewId: z.string() }) })
    .parse(await host.inWorkstreams('close.preview', { workstreamId }))
  expect(await host.inWorkstreams('close.commit', { workstreamId, ...preview })).toMatchObject({
    status: 'archived'
  })
  await host.tick()
  expect(await host.inWorkstreams('workstream.reopen', { workstreamId })).toMatchObject({
    ok: true
  })
  await host.tick()
  const open = () =>
    host
      .readWorkstreams((db) => db.getWorkstream(PROJECT, workstreamId))
      ?.decisions.filter(({ state }) => state !== 'settled')
  expect(open()).toEqual([])
  expect(states(await check())).toEqual(['waiting-owner', 'waiting-owner'])
  expect(open()).toHaveLength(2)
})
