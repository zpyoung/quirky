import { expect, it, onTestFinished, vi } from 'vitest'
import { LOOP_SESSION, LOOP_WORKSPACE } from '../fixtures/interrupted-loop-workspace'
import {
  mappedWorkspace,
  ONE_FILE,
  PROMPT_ONCE,
  says,
  SEND_PROMPT,
  UNDO_FILE,
  UNDO_LINES,
  UNDO_TEST
} from '../fixtures/mapped-workspace'
import { NOTES_FILE } from '../fixtures/undo-turn-workspace'

const once = (...environments: string[]) => ({
  ...PROMPT_ONCE,
  expects: { rule: 'once', environments }
})
const ruled = once('ci')

async function setup() {
  const workspace = mappedWorkspace({ scope: 'prompt-once' })
  await workspace.index()
  return {
    ...workspace,
    suggest: async (obligation: object) =>
      workspace.changedLink(await workspace.propose(SEND_PROMPT, obligation)),
    async version(mappingId: string) {
      return (await workspace.linksOf('SC-1')).find((one) => one.mappingId === mappingId)!
    }
  }
}

it('keeps a rule as a part of the version that a person confirms', async () => {
  const { suggest, propose, confirm, version } = await setup()
  const first = await suggest(once('staging', 'ci', 'ci'))
  expect(first.expects).toEqual({ rule: 'once', environments: ['ci', 'staging'] })
  expect(await propose(SEND_PROMPT, once('ci', 'staging'))).toMatchObject({
    created: false,
    link: { mappingId: first.mappingId }
  })
  const steps = 'traces/steps.json'
  const others = [
    await suggest(PROMPT_ONCE),
    await suggest(ruled),
    await suggest({ ...ruled, expects: { ...ruled.expects, steps } })
  ]
  expect(others.map(({ expects }) => expects)).toEqual([
    null,
    { rule: 'once', environments: ['ci'] },
    { rule: 'once', environments: ['ci'], steps }
  ])
  expect(new Set([first, ...others].map(({ linkId }) => linkId)).size).toBe(1)
  expect(new Set([first, ...others].map(({ mappingId }) => mappingId)).size).toBe(4)

  expect(await confirm(others[2]!)).toMatchObject({
    link: { status: 'confirmed', expects: { steps } }
  })
  expect(await version(first.mappingId)).toMatchObject({ status: 'proposed', revision: 1 })
})

it('gives a link without a rule the ID that it had before there were rules', async () => {
  const { index, propose, changedLink } = mappedWorkspace()
  await index()
  const { mappingId } = changedLink(await propose(UNDO_LINES, ONE_FILE))
  // Stored by the plugin before the second version of the file. Another ID would forget decisions.
  expect(mappingId).toBe('9f53070c2376e3fa34649ebebd869b94')
})

it('takes a rule only for one function and one scenario', async () => {
  const { index, propose, stepTo, call, proposal } = mappedWorkspace()
  await index()
  const { expects } = ruled
  const later = { kind: 'range', path: 'src/main/undo/later-edit.ts', symbol: 'keepLaterEdit' }
  for (const [target, obligation, reason] of [
    [UNDO_LINES, { requirementId: 'R1', scenarioId: null }, 'rule_needs_scenario'],
    [await stepTo(UNDO_FILE, 'keepLaterEdit'), ONE_FILE, 'rule_needs_one_function'],
    [UNDO_TEST, ONE_FILE, 'rule_needs_one_function'],
    [{ kind: 'missing', near: UNDO_FILE }, ONE_FILE, 'rule_needs_one_function'],
    [[UNDO_LINES, later], ONE_FILE, 'rule_needs_one_function'],
    // Another function does the same, so nobody can say yet which of them is meant.
    [
      { kind: 'range', path: NOTES_FILE, symbol: 'restoreDraft' },
      ONE_FILE,
      'rule_needs_one_function'
    ]
  ] as const) {
    expect(await propose([target].flat(), { ...obligation, expects })).toMatchObject({
      status: 'refused',
      reason
    })
    expect(await propose([target].flat(), obligation)).toMatchObject({ status: 'ok' })
  }
  expect(await propose(UNDO_LINES, { ...ONE_FILE, expects })).toMatchObject({ status: 'ok' })

  for (const change of [{ rule: 'never' }, { environments: [] }, { environments: ['two words'] }]) {
    const input = proposal(UNDO_LINES, { ...ONE_FILE, expects: { ...expects, ...change } })
    expect(await call('propose_mapping', input)).toMatchObject({ code: 'invalid_argument' })
  }
})

it('says when a suggestion would end the rule that counts', async () => {
  const { suggest, link, confirm, version, trace, host, index } = await setup()
  const before = await suggest(PROMPT_ONCE)
  expect(before.notices).toEqual([])
  const rule = await link(SEND_PROMPT, ruled)
  expect(await version(before.mappingId)).toMatchObject({ notices: ['rule_left_out'] })
  expect(await trace({ linkId: before.linkId })).toMatchObject({
    versions: [
      { mappingId: before.mappingId, notices: ['rule_left_out'] },
      { mappingId: rule.mappingId, notices: [] }
    ]
  })
  expect(await trace({ path: LOOP_SESSION, symbol: 'sendAgentPrompt' })).toMatchObject({
    links: [
      { link: { mappingId: before.mappingId, notices: ['rule_left_out'] } },
      { link: { mappingId: rule.mappingId, notices: [] } }
    ]
  })

  // The rule still counts for code that changed, until a person confirms another version.
  const edited = LOOP_WORKSPACE[LOOP_SESSION].replace("'tidy'", "'tidy up'")
  host.state.disk.set(LOOP_SESSION, edited)
  await index()
  const next = await suggest(PROMPT_ONCE)
  expect(says(await version(rule.mappingId))).toBe('stale: code_changed')
  expect(next.notices).toEqual(['rule_left_out'])
  expect((await suggest(ruled)).notices).toEqual([])
  expect(await confirm(next)).toMatchObject({ link: { status: 'confirmed', notices: [] } })
})

it('counts the version that a person confirmed last, also an older one', async () => {
  const later = (minutes: number) => vi.setSystemTime(Date.UTC(2026, 11, 1, 12, minutes))
  later(0)
  onTestFinished(() => void vi.useRealTimers())
  const { suggest, link, confirm, reject, version } = await setup()
  const gap = await link({ kind: 'missing' }, PROMPT_ONCE)
  const rule = await link(SEND_PROMPT, ruled)
  later(1)
  const plain = await link(SEND_PROMPT, PROMPT_ONCE)
  const open = await suggest({ ...PROMPT_ONCE, replaces: gap.linkId })
  expect(open.notices).toEqual([])

  later(2)
  await reject(rule, 'The scenario allows a retry.')
  await confirm(await version(rule.mappingId))
  expect(await version(open.mappingId)).toMatchObject({
    status: 'proposed',
    notices: ['rule_left_out'],
    counts: false,
    successor: null
  })
  expect(await version(plain.mappingId)).toMatchObject({ counts: false, successor: null })
  expect(await version(rule.mappingId)).toMatchObject({
    counts: true,
    successor: { decidedAt: Date.UTC(2026, 11, 1, 12, 1), expects: null }
  })
})

it('brings no rejected link back with a rule, and no rejected rule with other runs', async () => {
  const link = await setup()
  await link.reject(await link.suggest(PROMPT_ONCE), 'Another function does this.')
  expect(await link.propose(SEND_PROMPT, ruled)).toMatchObject({ reason: 'rejected_before' })

  const rule = await setup()
  await rule.reject(await rule.suggest(ruled), 'A retry may send it again.')
  const steps = { ...ruled.expects, steps: 'traces/steps.json' }
  for (const again of [ruled, once('staging'), { ...ruled, expects: steps }]) {
    expect(await rule.propose(SEND_PROMPT, again)).toMatchObject({ reason: 'rejected_before' })
  }
  // The link itself was never refused, and a person can say something else later.
  expect(await rule.propose(SEND_PROMPT, PROMPT_ONCE)).toMatchObject({ created: true })
  const change = { action: 'propose', link: rule.proposal(SEND_PROMPT, once('staging')) }
  expect(await rule.panel().ask('explorer.mapping', { change })).toMatchObject({ created: true })
})
