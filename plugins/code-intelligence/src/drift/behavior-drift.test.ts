import { expect, it } from 'vitest'
import { z } from 'zod'
import { sha256 } from '../content-digest'
import { BASE_COMMIT } from '../fixtures/compared-sources'
import { driftCaseWorkspace, ONCE, ruledWorkspace } from '../fixtures/drift-case-workspace'
import { DRIFT_CASES, exportOfCase, type DriftCase } from '../fixtures/drift-cases'
import { DUPLICATED_RUN, loopBinding } from '../fixtures/interrupted-loop'
import { LOOP_SESSION, LOOP_WORKSPACE } from '../fixtures/interrupted-loop-workspace'
import { PROMPT_ONCE, SEND_PROMPT } from '../fixtures/mapped-workspace'
import { gapsAnswer, inShort } from '../fixtures/reviewed-workspace'
import { observedName } from '../observation/run-binding'
import type { DriftAnswer, DriftInput } from './drift-contract'
import { withPairedWorkspaceIds } from '../paired-workspace-ids'
import { provideDrift } from './drift-provider'

type Workspace = Awaited<ReturnType<typeof ruledWorkspace>>

const caseOf = (id: number): DriftCase => DRIFT_CASES.find((one) => one.id === id)!
const TWICE = caseOf(3)
const digest = z.string().regex(/^[a-f0-9]{32}$/)
const answered = z.custom<DriftAnswer>(
  (value) => z.looseObject({ status: z.literal('ok') }).safeParse(value).success
)

const ask = ({ tool, host }: Workspace, input: Partial<DriftInput> = {}) =>
  tool('find_behavior_drift', { workspaceId: host.workspaceId, ...input })
const drift = async (workspace: Workspace, input: Partial<DriftInput> = {}) =>
  answered.parse(await ask(workspace, input))
const gapsOf = async ({ tool, host }: Workspace) =>
  gapsAnswer.parse(
    await tool('find_verification_gaps', { workspaceId: host.workspaceId, show: 'all' })
  )
const idsOf = ({ findings }: DriftAnswer) => findings.map(({ id }) => id)
const reasonsOf = ({ scenarios }: DriftAnswer) =>
  scenarios.flatMap(({ insufficient }) => insufficient.map(({ reason }) => reason))

it('flags only the operation that completed twice, and leaves every verdict as it was', async () => {
  const workspace = await ruledWorkspace()
  const { host, approval, refresh, record, open, linksOf } = workspace
  const { workspaceId, projectKey } = host
  const generationId = await refresh({ tree: 'head' })
  const before = await gapsOf(workspace)
  const binding = loopBinding(workspaceId, DUPLICATED_RUN.run)
  const approvalId = await record(binding, DUPLICATED_RUN.text)
  expect(await gapsOf(workspace)).toEqual(before)

  const answer = await drift(workspace)
  const { observations } = await open()
  const run = observations.run(projectKey, approvalId, undefined, 10)
  const spans = typeof run === 'string' ? [] : run.spans
  const [link] = await linksOf('SC-1')
  const name = (operation: string) => observedName(projectKey, 'operation', operation)
  const twice = spans.filter(({ operation }) => operation === name('loop-1:2'))
  expect(twice.map(({ sequence }) => sequence)).toEqual([5, 6])
  expect(answer).toMatchObject({
    observed: 'runs',
    counts: { counterexamples: 1, retries: 1, missingChecks: 1, insufficient: 0 },
    findings: [
      {
        kind: 'observed_counterexample',
        requirementId: 'R1',
        scenarioId: 'SC-1',
        expected: { mustNot: ["It doesn't get the same prompt a second time."] },
        observed: {
          run: { approvalId, run: binding.run, build: binding.build, about: 'this_index' },
          operation: name('loop-1:2'),
          completions: 2,
          spans: twice.map(({ id }) => ({ span: id, outcome: 'reported_ok' }))
        },
        citations: [
          {
            path: LOOP_SESSION,
            range: link!.alternatives[0]!.now!['range'],
            contentDigest: sha256(LOOP_WORKSPACE[LOOP_SESSION]),
            generationId
          }
        ],
        coverage: { spans: { held: 6, expected: 6 }, complete: true, conflicts: 0 }
      }
    ],
    scenarios: [{ retries: [{ operation: name('loop-1:1'), effectOfFailure: 'uncertain' }] }]
  })
  expect(answer.text).toContain("This is one occurrence. It isn't a verdict.")
  expect(answer.text).toContain('No test is linked to this scenario.')

  approval.state.reviews = 'missing'
  const reviewed = await drift(workspace)
  expect(idsOf(reviewed)).toEqual(idsOf(answer))
  expect(reviewed.scenarios).toMatchObject([
    { missingCheck: false, proof: { verified: false, contradicted: 'missing' } }
  ])
})

it.each([
  { id: 22, reason: 'rule_outdated', settle: { scenario: undefined } },
  { id: 23, reason: 'other_environment', settle: { environment: 'ci' } },
  { id: 24, reason: 'no_run', settle: { erased: false } },
  { id: 25, reason: 'build_not_indexed', settle: { commit: 'a'.repeat(40) } },
  { id: 26, reason: 'code_ambiguous', settle: { files: caseOf(26).confirmedFiles } }
])('says $reason instead of a finding, until that is all that changed', async (one) => {
  const open = await drift(await driftCaseWorkspace(caseOf(one.id)))
  expect(reasonsOf(open)).toEqual([one.reason])
  expect(open).toMatchObject({ findings: [], counts: { counterexamples: 0, insufficient: 1 } })

  const settled = await drift(await driftCaseWorkspace({ ...caseOf(one.id), ...one.settle }))
  expect(reasonsOf(settled)).not.toContain(one.reason)
  expect(settled.findings).toHaveLength(1)
})

it('never takes a run without a second completion for a pass', async () => {
  const moved = await drift(await driftCaseWorkspace(caseOf(20)))
  expect(moved).toMatchObject({
    findings: [],
    scenarios: [{ runs: [{ result: 'none_seen' }], proof: { verified: false } }]
  })
  expect(moved.text).toContain(
    "No disagreement seen in 1 run. That doesn't verify the requirement."
  )
})

it('names the guard that is gone beside a finding, and compares only what it was given', async () => {
  const workspace = await driftCaseWorkspace(caseOf(21))
  expect((await drift(workspace)).scenarios).toMatchObject([{ changes: null }])

  const generationId = await workspace.refresh({ tree: 'base', base: BASE_COMMIT })
  const compared = await drift(workspace)
  expect(compared).toMatchObject({
    counts: { changed: 1, counterexamples: 1 },
    scenarios: [{ rule: { confirmedForEarlierCode: true } }]
  })
  expect(compared.findings[0]?.guard).toMatchObject({ confirmedForEarlierCode: true })
  expect(compared.findings[0]?.guard?.changes).toContainEqual(
    expect.objectContaining({
      kind: 'guard_removed',
      symbol: 'sendAgentPrompt',
      path: LOOP_SESSION
    })
  )
  expect(await drift(workspace, { before: { generationId } })).toMatchObject({
    findings: compared.findings
  })
  // Another version never stands in for one that is gone.
  const gone = await drift(workspace, { before: { generationId: 'f'.repeat(32) } })
  expect(gone).toMatchObject({ counts: { changed: null }, scenarios: [{ changes: null }] })
  expect(gone.limits).toContain('baseline_unavailable')
})

it('holds runs against changed words only after a person confirms the rule for them', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  const [first] = idsOf(await drift(workspace))
  workspace.approval.approve((text) => text.replace("doesn't get", 'never gets'))
  const changed = await drift(workspace)
  expect(changed.findings).toEqual([])
  expect(reasonsOf(changed)).toEqual(['rule_outdated'])

  await workspace.link(SEND_PROMPT, { ...PROMPT_ONCE, expects: ONCE })
  const again = idsOf(await drift(workspace))
  expect(again).toEqual([expect.stringMatching(/^[a-f0-9]{32}$/)])
  expect(again).not.toEqual([first])
})

it('takes no old pass for support, and lets a current one stand beside the finding', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  workspace.approval.state.reviews = 'edited'
  const old = await drift(workspace)
  expect(reasonsOf(old)).toEqual(['result_stale'])
  expect(old.scenarios[0]?.proof).toMatchObject({ verified: false, contradicted: null })

  workspace.approval.state.reviews = 'met'
  const current = await drift(workspace)
  expect(current.scenarios[0]?.proof).toMatchObject({ verified: true })
  expect(idsOf(current)).toEqual(idsOf(old))
})

it('gives one finding the same ID however its run arrives', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  const { tool, approvalId, importInto, record, binding, text } = workspace
  const [id, ...others] = idsOf(await drift(workspace))
  expect(digest.parse(id)).toBe(id)
  expect(others).toEqual([])

  await importInto(approvalId, text)
  expect(idsOf(await drift(workspace))).toEqual([id])

  await tool('erase_observations', { approvalId })
  expect((await drift(workspace)).findings).toEqual([])
  const { spans, ...program } = TWICE.programs[0]!
  const reversed = { ...TWICE, programs: [{ ...program, spans: spans.toReversed() }] }
  await record(binding, exportOfCase(reversed, binding))
  expect(idsOf(await drift(workspace))).toEqual([id])
})

it('says that a span arrived with two contents, whichever came first', async () => {
  const [program] = TWICE.programs
  const [first, second] = program!.spans
  const linked = { ...second!, links: [1] }
  for (const [kept, late] of [
    [second!, linked],
    [linked, second!]
  ] as const) {
    const exported = (span: typeof kept) => ({
      ...TWICE,
      programs: [{ ...program!, spans: [first!, span] }]
    })
    const workspace = await driftCaseWorkspace(exported(kept))
    const { approvalId, binding, tool } = workspace
    const export_ = { text: exportOfCase(exported(late), binding) }
    await tool('import_observations', { approvalId, export: export_ })
    const answer = await drift(workspace)
    expect(answer.findings).toMatchObject([{ coverage: { conflicts: 1 } }])
    expect(answer.text).toContain('arrived with two contents. The first one counts.')
  }
})

it.each(['erase', 'import'] as const)('hands out nothing of a run after an %s', async (event) => {
  const workspace = await driftCaseWorkspace(TWICE)
  const { tool, approvalId, binding } = workspace
  await workspace.onceRead(() =>
    event === 'erase'
      ? tool('erase_observations', { approvalId })
      : tool('import_observations', {
          approvalId,
          export: { text: exportOfCase(caseOf(5), binding) }
        })
  )
  expect(await ask(workspace)).toEqual({
    status: 'stale',
    reason: 'spans_changed',
    checkOutcomes: 'unavailable',
    ownership: 'unavailable'
  })
})

it.each<[string, DriftAnswer['observed'], (workspace: Workspace) => Promise<unknown>]>([
  ['was never asked for', 'none', async () => {}],
  [
    'was declined',
    'none',
    async ({ owner, tool, host }) => {
      await tool('request_observations', { binding: loopBinding(host.workspaceId, 'ci-1') })
      owner.answer('reject')
    }
  ],
  [
    'can be asked for by nobody',
    'none',
    async ({ owner, tool, host }) => {
      owner.state.available = false
      await tool('request_observations', { binding: loopBinding(host.workspaceId, 'ci-1') })
    }
  ],
  [
    'waits for an owner who is gone',
    'unavailable',
    async ({ owner, tool, host }) => {
      await tool('request_observations', { binding: loopBinding(host.workspaceId, 'ci-1') })
      owner.state.available = false
      owner.ownerApprovals.changes = async () => {
        throw new Error('owner_approvals_unavailable')
      }
    }
  ]
])('answers everything else as without a rule when a run %s', async (_run, observed, happens) => {
  const everything = async (workspace: Workspace) => {
    const { host, tool, refresh, index, approval, standing } = workspace
    const before = await refresh({ tree: 'base', base: BASE_COMMIT })
    approval.state.reviews = 'missing'
    return {
      standing: await standing(),
      gaps: inShort(await gapsOf(workspace)),
      compared: await tool('compare_behavior', {
        before: { generationId: before },
        after: { generationId: await index() }
      }),
      workspaceId: host.workspaceId
    }
  }
  const workspace = await ruledWorkspace()
  await happens(workspace)
  const answer = await drift(workspace)
  expect(answer).toMatchObject({ observed, findings: [], counts: { missingChecks: 1 } })
  expect(reasonsOf(answer)).toEqual([observed === 'none' ? 'no_run' : 'runs_unavailable'])
  expect(await everything(workspace)).toEqual(
    await everything(await ruledWorkspace({ expects: null }))
  )
})

it('reads neither runs nor verdicts while nobody confirmed a rule', async () => {
  const workspace = await ruledWorkspace({ expects: null })
  expect(await drift(workspace)).toMatchObject({
    observed: 'not_read',
    rules: { total: 0, scenariosWithout: 1 },
    counts: { insufficient: null }
  })
  expect(workspace.approval.state.verified).toBe(0)
})

it('uses the rule that was confirmed for this worktree, not a later one of another', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  const { host, approval, open } = workspace
  const { mappings } = await open()
  const [own] = mappings!.ofObjective(host.projectKey, approval.objectiveId)
  const id = 'e'.repeat(32)
  const expects = { rule: 'once' as const, environments: ['staging'] }
  mappings!.propose({ ...own!, id, workspaceId: 'worktree:w2', expects }, [])
  const decision = { decision: 'confirmed' as const, choice: null, reason: null }
  mappings!.decide({
    projectKey: host.projectKey,
    id,
    revision: 1,
    actor: 'desktop',
    ...decision
  })
  const answer = await drift(workspace)
  expect(answer.rules.total).toBe(1)
  expect(answer.scenarios).toMatchObject([{ rule: { mappingId: own!.id, expects: ONCE } }])
  expect(answer.findings).toHaveLength(1)
})

it('uses the rule that was confirmed last, until a person rejects it', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  const { link, linksOf, reject } = workspace
  const [first] = await linksOf('SC-1')
  const staging = { ...ONCE, environments: ['staging'] }
  const latest = await link(SEND_PROMPT, { ...PROMPT_ONCE, expects: staging })
  const other = await drift(workspace)
  expect(other.scenarios).toMatchObject([
    { rule: { mappingId: latest.mappingId, expects: staging } }
  ])
  expect(reasonsOf(other)).toEqual(['other_environment'])
  expect(other.findings).toEqual([])

  await reject(latest, 'The staging runs repeat it on purpose.')
  const confirmed = (await linksOf('SC-1')).filter(({ status }) => status === 'confirmed')
  expect(confirmed.map(({ mappingId }) => mappingId)).toEqual([first!.mappingId])
  const again = await drift(workspace)
  expect(again.scenarios).toMatchObject([{ rule: { mappingId: first!.mappingId, expects: ONCE } }])
  expect(again.findings).toHaveLength(1)
})

it('claims nothing about new code from a run of the version before it', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  const generationId = await workspace.refresh({ tree: 'head' })
  const [id] = idsOf(await drift(workspace))
  await workspace.becomes({ ...LOOP_WORKSPACE, 'src/main/version.ts': 'export const next = 2\n' })

  const now = await drift(workspace)
  expect(now).toMatchObject({
    findings: [],
    counts: { counterexamples: 0, insufficient: 1 },
    scenarios: [{ runs: [{ about: 'another_version' }] }]
  })
  expect(now.text).toContain('Runs of other versions: 1.')
  expect(idsOf(await drift(workspace, { generationId }))).toEqual([id])
  expect(idsOf(await drift(workspace, { before: { generationId } }))).toEqual([id])
})

it('leaves the verifier alone when only runs are asked about', async () => {
  const workspace = await driftCaseWorkspace(TWICE)
  const answer = await drift(workspace, { runsOnly: true })
  expect(answer).toMatchObject({
    verification: null,
    counts: { counterexamples: 1, missingChecks: null, changed: null },
    scenarios: [{ proof: null, missingCheck: null, insufficient: [] }]
  })
  expect(workspace.approval.state.verified).toBe(0)
})

it('counts two links that lead to one function as one rule', async () => {
  const moved = caseOf(20)
  const [program] = moved.programs
  const [first] = program!.spans
  const workspace = await driftCaseWorkspace({
    ...moved,
    programs: [{ ...program!, expected: 2, spans: [first!, { ...first!, sequence: 2 }] }]
  })
  const [{ path, symbol }] = moved.steps!
  await workspace.link({ kind: 'range', path, symbol }, { ...PROMPT_ONCE, expects: ONCE })
  expect(await workspace.linksOf('SC-1')).toHaveLength(2)
  const answer = await drift(workspace)
  expect(answer.rules.total).toBe(1)
  expect(answer.scenarios[0]?.rule.place).toEqual({ path, symbol })
  expect(answer.findings).toHaveLength(1)
  expect(answer.counts.counterexamples).toBe(1)
})

it('flags the run of a folder by the manifest of its files', async () => {
  const workspace = await ruledWorkspace({ kind: 'folder' })
  const { host, record } = workspace
  const { generation } = await drift(workspace)
  const binding = {
    ...loopBinding(host.workspaceId, 'folder-run'),
    build: { kind: 'manifest', digest: generation.source.manifestDigest }
  }
  await record(binding, exportOfCase(TWICE, binding))
  const answer = await drift(workspace)
  expect(answer.findings).toMatchObject([
    { observed: { run: { about: 'this_index', build: { kind: 'manifest' } } } }
  ])
  expect(answer.text).toContain('file manifest')
})

it('answers a provider call without a host path, and nothing once the grant ended', async () => {
  const workspaceId = 'worktree:r1::/Users/dev/work/shop'
  const workspace = await driftCaseWorkspace(TWICE, { workspaceId })
  const { host, directory, open, approval } = workspace
  const provide = () =>
    withPairedWorkspaceIds(provideDrift)(
      host.context(directory, 'paired-device'),
      { workspaceId },
      open
    )
  const answer = await provide()
  expect(answer).toMatchObject({ findings: [{ kind: 'observed_counterexample' }] })
  expect(JSON.stringify(answer)).not.toContain('/Users')

  approval.state.whileVerifying = () => {
    host.state.granted = false
  }
  await expect(provide()).rejects.toThrow('scope_denied')
})

it('stays short and quick for 16 rules, 8 runs and 2,000 spans in each', async () => {
  const [program] = TWICE.programs
  const [first] = program!.spans
  const long: DriftCase = {
    ...TWICE,
    programs: [
      {
        ...program!,
        expected: 2000,
        spans: Array.from({ length: 2000 }, (_, at) => ({
          ...first!,
          sequence: at + 1,
          operation: `loop-1:${at >> 1}`
        }))
      }
    ]
  }
  const workspace = await driftCaseWorkspace(long)
  const { approval, link, record, binding } = workspace
  for (let number = 2; number <= 8; number += 1) {
    const next = { ...binding, run: `run-${number}` }
    await record(next, exportOfCase(long, next))
  }
  const words = 'the same prompt '.repeat(40)
  const scenario = (id: string) =>
    `**${id}: Another prompt**\n   - **Given** a Loop, **when** it starts again, **then** the agent gets ${words} once.`
  const added = Array.from({ length: 15 }, (_, at) => `SC-${at + 2}`)
  approval.approve((text) => [text, ...added.map(scenario)].join('\n\n'))
  for (const scenarioId of added) {
    await link(SEND_PROMPT, { requirementId: 'R1', scenarioId, expects: ONCE })
  }

  const started = performance.now()
  const answer = await drift(workspace)
  expect(performance.now() - started).toBeLessThan(8000)
  expect(answer.limits).not.toContain('time')
  expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(40 * 1024)
  expect(answer.text.length).toBeLessThanOrEqual(4000)
  expect(answer.rules.total).toBe(16)
  expect(answer.scenarios.length + answer.omitted.scenarios).toBe(16)
  expect(answer.findings.length + answer.omitted.findings).toBe(answer.counts.counterexamples)
  expect(answer.text).toContain(`Left out of this answer: ${answer.omitted.findings} findings`)
}, 60_000)
