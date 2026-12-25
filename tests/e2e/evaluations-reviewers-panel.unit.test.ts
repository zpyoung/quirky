// @vitest-environment happy-dom
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import evaluations from '../../plugins/evaluations/src/worker'
import {
  freezeStaleCompletions,
  hostContracts,
  livePlan,
  PROJECT,
  startEvaluations
} from './helpers/evaluations-worker'
import { answered, reviewerChatHost } from './helpers/reviewer-chat-host'

const cleanups: (() => void)[] = []
const host = vi.hoisted(() => ({
  invoke: async (_command: string, _input: unknown): Promise<unknown> => null,
  key: async (): Promise<string | null> => null
}))
vi.mock('@quirky/plugin-sdk/panel', async () => ({
  ...(await import('../../src/packages/plugin-sdk/panel-translations.js')),
  invoke: (command: string, input: unknown) => host.invoke(command, input),
  onPanelShown: () => {},
  onPanelSlot: () => {},
  registerView: () => {}
}))

afterEach(() => {
  evaluations.dispose?.()
  document.body.innerHTML = ''
  vi.resetModules()
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

/** The real worker. Unless a test says otherwise, its host can't hold a reviewer to a plan. */
async function start(
  kind: string,
  profile: string,
  changes: Partial<Parameters<typeof startEvaluations>[0]> = {}
) {
  host.invoke = await startEvaluations({ kind, profile, key: () => host.key(), ...changes })
}

async function openReviewers() {
  document.body.innerHTML = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
  await import('../../plugins/evaluations/src/ui/evaluations.js')
  await vi.waitFor(() => expect(text()).toContain('No pipeline runs'))
  await click('Reviewers')
}

const text = () => document.body.textContent ?? ''
function region(name: string): string {
  const found = document.querySelector(`[aria-label="${name}"]`)
  if (!found) {
    throw new Error(`No ${name} in: ${text().slice(0, 2000)}`)
  }
  return found.textContent ?? ''
}

async function click(name: string) {
  const target = await vi.waitFor(() => {
    const found = [...document.querySelectorAll('button')].find(
      (button) => button.textContent === name
    )
    if (!found) {
      throw new Error(`No ${name} button in: ${text().slice(0, 2000)}`)
    }
    return found
  })
  target.click()
}

function folder() {
  const profile = mkdtempSync(join(tmpdir(), 'evaluations-reviewers-'))
  cleanups.push(() => rmSync(profile, { recursive: true, force: true }))
  return profile
}

it('runs the sample once it is approved, and settles it after a decision that hides the reviewer', async () => {
  const profile = folder()
  await start('desktop', profile)
  await freezeStaleCompletions(host.invoke)
  await openReviewers()
  await click('Add the sample comparison')
  await vi.waitFor(() => expect(text()).toContain('Approving starts 8 reviews'))
  expect(region('Plan')).toContain('No model produced these reports')
  await click('Approve and start')

  await vi.waitFor(() => expect(text()).toContain('Reviews ended: 8/8'), { timeout: 20_000 })
  expect(region('Results')).toContain('Exploratory only')
  expect(region('All cases')).toContain('Known defects found0/2 (0%)2/2 (100%)')
  // These would tell whose finding is about to be decided.
  for (const measure of ['Clean controls with a false alarm', 'Findings not decided']) {
    expect(region('All cases')).toContain(`${measure}Hidden until decidedHidden until decided`)
  }
  expect(region('All cases')).toContain('3/4 · Out of time: 1')

  await click('Decide about findings')
  await vi.waitFor(() => expect(text()).toContain('Left to decide: 1'))
  expect(text()).not.toMatch(/async|Bug fix reviewer/i)
  await click('Save decision')
  await vi.waitFor(() => expect(text()).toContain('Choose a decision and write a short note'))
  const [choice, note] = [
    document.querySelector<HTMLSelectElement>('#verdict'),
    document.querySelector<HTMLTextAreaElement>('#decision-note')
  ]
  if (!choice || !note) {
    throw new Error('Expected the decision fields')
  }
  choice.value = 'false-alarm'
  note.value = 'Nothing runs between two synchronous calls.'
  await click('Save decision')
  await vi.waitFor(() => expect(text()).toContain('Every finding is settled.'))
  await click('Back to the comparison')
  await vi.waitFor(() =>
    expect(region('All cases')).toContain('Clean controls with a false alarm0/1 (0%)1/2 (50%)')
  )

  evaluations.dispose?.()
  vi.resetModules()
  await start('paired-device', profile)
  await openReviewers()
  await vi.waitFor(() => expect(text()).toContain('only in the desktop app'))
  expect(text()).toContain('Finished1')
  expect(text()).not.toMatch(/stale completion|issue-1012|Async-state/)
})

it('starts no review while a stop waits, so nothing outlives the comparison', async () => {
  await start('desktop', folder())
  await freezeStaleCompletions(host.invoke)
  const ask = (command: string, input: Record<string, unknown>) =>
    host.invoke(command, { projectKey: PROJECT, ...input })
  const { reviewId } = z
    .object({ reviewId: z.string() })
    .parse(await ask('reviews.act', { action: 'add-sample' }))
  const read = async () =>
    z
      .object({
        experiment: z.object({ planDigest: z.string(), state: z.string(), done: z.number() })
      })
      .parse(await ask('reviews.read', { view: 'experiment', reviewId })).experiment
  const { planDigest } = await read()
  await ask('reviews.act', { action: 'approve', reviewId, planDigest })

  const held = Promise.withResolvers<null>()
  const waiting = Promise.withResolvers<void>()
  host.key = () => {
    host.key = async () => null
    waiting.resolve()
    return held.promise
  }
  const stop = ask('reviews.act', { action: 'stop', reviewId })
  await waiting.promise
  // The panel asks again while the stop is still at work.
  await ask('reviews.act', { action: 'continue', reviewId })
  held.resolve(null)
  expect(await stop).toEqual({ ok: true })
  expect(await read()).toMatchObject({ state: 'stopped', done: 0 })
})

/** The sample reviewer asked twice, and then a different one, on the same inputs. */
async function threeReviewers() {
  const { sampleComparison } = await import('../../plugins/evaluations/src/seeds/sample-comparison')
  const { arms, runner } = sampleComparison
  const [first, added] = arms
  if (!first || !added || runner.kind !== 'recorded') {
    throw new Error('Expected two recorded reviewers')
  }
  return {
    ...sampleComparison,
    arms: [first, { ...first, id: 'again', name: 'Second look', prompt: 'Look again.' }, added],
    runner: {
      ...runner,
      recordings: runner.recordings.flatMap((item) =>
        item.arm === first.id ? [item, { ...item, arm: 'again' }] : [item]
      )
    }
  }
}

async function addComparison(plan: unknown) {
  await vi.waitFor(() => expect(text()).toContain('No comparisons yet'))
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Add a comparison…"]')
  if (!input) {
    throw new Error('Expected the file field')
  }
  Object.defineProperty(input, 'files', {
    value: [new File([JSON.stringify(plan)], 'comparison.json')]
  })
  input.dispatchEvent(new Event('change'))
}

it('shows what a third reviewer added on matched inputs, and calls so few cases inconclusive', async () => {
  await start('desktop', folder())
  await freezeStaleCompletions(host.invoke)
  await openReviewers()
  await addComparison(await threeReviewers())
  await vi.waitFor(() => expect(text()).toContain('Approving starts 12 reviews'))
  await click('Approve and start')
  await vi.waitFor(() => expect(text()).toContain('Reviews ended: 12/12'), { timeout: 20_000 })
  const panels = '2 or 3 reviewers'
  expect(region(panels)).toContain('Some findings aren’t decided.')
  expect(region(panels)).toContain('Extra cost per extra defect$1.19 so far, not final')

  await click('Decide about findings')
  await vi.waitFor(() => expect(text()).toContain('Left to decide: 1'))
  const [choice, note] = [
    document.querySelector<HTMLSelectElement>('#verdict'),
    document.querySelector<HTMLTextAreaElement>('#decision-note')
  ]
  if (!choice || !note) {
    throw new Error('Expected the decision fields')
  }
  choice.value = 'false-alarm'
  note.value = 'Nothing runs between two synchronous calls.'
  await click('Save decision')
  await vi.waitFor(() => expect(text()).toContain('Every finding is settled.'))
  await click('Back to the comparison')
  await vi.waitFor(() => expect(region(panels)).toContain('Inconclusive.'))
  const shown = region(panels)
  expect(shown).toContain(
    'Too few cases that everyone completed: families 1, faulty cases 1, clean controls 1. Not everyone completed every round.'
  )
  expect(shown).not.toContain('Some findings aren’t decided.')
  expect(shown).toContain('Known defects found0/2 (0%)2/2 (100%)')
  expect(shown).toContain('Clean controls with a false alarm0/1 (0%)1/1 (100%)')
  expect(shown).toContain('Defects only the added reviewer found1 of 1 (95% interval: 21%–100%)')
  // All four of its reviews were paid for: $0.29, $0.335, $0.26 and $0.305.
  expect(shown).toContain('Extra cost$1.19 (Reported)Extra cost per extra defect$1.19')
  expect(shown).not.toContain('not final')
})

it('refuses to start agents, and says which settings this version of Quirky can’t hold', async () => {
  const chatHost = reviewerChatHost(folder(), () => ({ found: false }))
  await start('desktop', folder(), { chatHost })
  await openReviewers()
  await addComparison(livePlan())
  await vi.waitFor(() => expect(text()).toContain('No reviewer was started'))
  expect(region('Progress')).toContain('The tools a reviewer may use can’t be limited.')
  expect(region('Progress')).toContain('writing to your repositories or delivery systems')
  expect(region('Progress')).toContain('What a review costs can’t be measured or capped.')
  expect(text()).not.toContain('Approve and start')
  expect(chatHost.chats).toEqual([])
})

const STALE = {
  path: 'src/stage-gate.js',
  line: 13,
  severity: 'high',
  expected: 'A late result counts only for the run it was started for.',
  observed: 'Only the stage ID is compared, so a late result moves a replacement run on.',
  reproduction: null,
  evidence: [{ path: 'src/stage-gate.js', line: 13 }]
}

it('compares two real reviewers from adding the plan to scored results', async () => {
  const profile = folder()
  const chatHost = reviewerChatHost(profile, (chat) => {
    const isAsync = chat.request.prompt.includes('asynchronous')
    const isFaulty = chat.change.includes('latest.stages[latest.position] !== stage')
    const report = JSON.stringify({ version: 1, findings: isAsync && isFaulty ? [STALE] : [] })
    return answered(chat, isAsync ? `\`\`\`json\n${report}\n\`\`\`` : report)
  })
  const contracts = hostContracts({ readOnlyChats: true })
  await start('desktop', profile, { contracts, chatHost })
  await freezeStaleCompletions(host.invoke)
  await openReviewers()
  await addComparison(livePlan())
  await vi.waitFor(() => expect(text()).toContain('Approving starts 4 reviews'))
  expect(region('Progress')).toContain('one reply can go over the limit')
  expect(region('Progress')).toContain('Files outside their folder aren’t blocked')
  expect(chatHost.chats).toEqual([])
  await click('Approve and start')

  await vi.waitFor(() => expect(text()).toContain('Reviews ended: 4/4'), { timeout: 20_000 })
  expect(region('All cases')).toContain('Known defects found0/1 (0%)1/1 (100%)')
  expect(region('All cases')).toContain('Completed reviews2/22/2')
  expect(region('All cases')).toContain('Cost$0.50 (Estimated)$0.50 (Estimated)')

  const { chats } = chatHost
  expect(chats).toHaveLength(4)
  expect(new Set(chats.map(({ directory }) => directory)).size).toBe(4)
  for (const { directory, files, stops, request } of chats) {
    expect(files).toEqual(['change.diff', 'repository'])
    expect(existsSync(directory)).toBe(false)
    expect(stops).toBe(1)
    expect(request.limits).toEqual({ costMicros: 1_000_000, activeMs: 600_000 })
    expect(JSON.stringify(request)).not.toMatch(
      /issue-1012|clean-control|stage-id-is-not-identity|replacement-untouched|Async-state/
    )
  }
  const shared = chats.map(({ request }) =>
    request.prompt.slice(request.prompt.indexOf('# The change'))
  )
  expect(new Set(shared).size).toBe(1)
  const changes = chats.map(({ change }) => change)
  expect(changes.toSorted()).toEqual([...new Set(changes)].flatMap((c) => [c, c]).toSorted())
  expect(new Set(changes).size).toBe(2)
  expect(new Set(chats.map(({ request }) => request.title)).size).toBe(1)
})

it('says that a cost per defect is an estimate, and how many times are unknown', async () => {
  const profile = folder()
  const chatHost = reviewerChatHost(profile, (chat) => {
    const isCatch =
      chat.request.prompt.includes('asynchronous') &&
      chat.change.includes('latest.stages[latest.position] !== stage')
    const whole = answered(chat, JSON.stringify({ version: 1, findings: isCatch ? [STALE] : [] }))
    return { ...whole, reply: { ...whole.reply, finishedAt: null } }
  })
  await start('desktop', profile, {
    contracts: hostContracts({ readOnlyChats: true }),
    chatHost
  })
  await freezeStaleCompletions(host.invoke)
  await openReviewers()
  const { arms } = livePlan()
  const [first, added] = arms
  await addComparison(
    livePlan({ arms: [first, { ...first, id: 'again', prompt: 'Look again.' }, added] })
  )
  await vi.waitFor(() => expect(text()).toContain('Approving starts 6 reviews'))
  await click('Approve and start')
  await vi.waitFor(() => expect(text()).toContain('Reviews ended: 6/6'), { timeout: 20_000 })
  expect(region('Results')).toContain('Reviews without a known time: 6.')
  expect(region('2 or 3 reviewers')).toContain(
    'Extra cost$0.50 (Estimated)Extra cost per extra defect$0.50 (Estimated)'
  )
  expect(region('2 or 3 reviewers')).toContain('Extra cost per round$0.25 (Estimated)')
})

it('says that a stopped comparison waits for its last reviewer', async () => {
  const profile = folder()
  const chatHost = reviewerChatHost(profile, (chat) => ({
    ...answered(chat, ''),
    state: 'working',
    reply: null
  }))
  chatHost.stop = () => {
    throw new Error('The chat could not be stopped.')
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  cleanups.push(() => vi.restoreAllMocks())
  await start('desktop', profile, {
    contracts: hostContracts({ readOnlyChats: true }),
    chatHost
  })
  await freezeStaleCompletions(host.invoke)
  await openReviewers()
  await addComparison(livePlan())
  await vi.waitFor(() => expect(text()).toContain('Approving starts 4 reviews'))
  await click('Approve and start')
  await vi.waitFor(() => expect(chatHost.chats).toHaveLength(1))
  await click('Stop reviews')
  await vi.waitFor(() => expect(region('Progress')).toContain('No more reviews start.'))
  expect(text()).not.toContain('Stop reviews')
})
