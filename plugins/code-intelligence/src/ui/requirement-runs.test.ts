// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { driftCaseWorkspace, ONCE, ruledWorkspace } from '../fixtures/drift-case-workspace'
import { DRIFT_CASES } from '../fixtures/drift-cases'
import {
  button,
  calls,
  feedback,
  find,
  items,
  loadPanel,
  openPanelOver,
  panel,
  settled
} from '../fixtures/explorer-panel'
import { PROMPT_ONCE, SEND_PROMPT } from '../fixtures/mapped-workspace'
import {
  click,
  detailOf,
  hints,
  openRow,
  proofOf,
  rowOf,
  rows,
  runsOf,
  section,
  show
} from '../fixtures/requirement-rows'

const caseOf = (id: number) => DRIFT_CASES.find((one) => one.id === id)!
/** The recorded run in which one operation was tried again and another one completed twice. */
const RECORDED = { ...caseOf(1), recorded: 'duplicated' as const }
const RUN = 'loop-recovered-and-duplicated'

const shown = (line: string, words: string) =>
  vi.waitFor(() => expect(runsOf('SC-1')[line]).toContain(words))
const linkWith = (words: string) =>
  [...document.querySelectorAll('#requirements .detail > ul > li')].find(({ textContent }) =>
    textContent.includes(words)
  )!

async function openRequirements(workspace: Parameters<typeof openPanelOver>[0]) {
  await openPanelOver(workspace)
  await click('Requirements')
}

beforeEach(() => {
  panel.invoke.mockReset()
})

it('leads to a scenario that a run disagrees with, and says what that run shows', async () => {
  const workspace = await driftCaseWorkspace(RECORDED)
  workspace.approval.state.reviews = 'met'
  await openRequirements(workspace)
  expect(rows()).toEqual([])
  await vi.waitFor(() =>
    expect(hints()).toContain('Scenarios that recorded runs disagree with: 1 Show SC-1')
  )
  await click('Show SC-1')
  expect(document.activeElement).toBe(rowOf('SC-1'))

  expect(proofOf('SC-1')['Verified']).toMatch(/^Verified when checked/)
  const headings = [...document.querySelectorAll('#requirements h3')]
  expect(headings.map(({ textContent }) => textContent)).toEqual([
    'Proof for requirement R1',
    'Recorded runs',
    'Links'
  ])
  const facts = runsOf('SC-1')
  expect(Object.keys(facts)).toEqual([
    'Rule',
    'Observed otherwise',
    'Tried again',
    'To reproduce it',
    'Limits'
  ])
  expect(facts['Rule']).toBe(
    'Each operation completes at most once in sendAgentPrompt. Runs of: ci.'
  )
  for (const words of [
    `completed 2 times in run ${RUN} · loop-recovery (ci).`,
    "The spans don't show whether each one had the effect.",
    'The run says it used commit aaaaaaa.',
    'Span 5: Reported no error · Span 6: Reported no error, Started after Span 5',
    "This is one occurrence. It isn't a verdict."
  ]) {
    expect(facts['Observed otherwise']).toContain(words)
  }
  expect(facts['Tried again']).toContain('Failed attempts: 1.')
  expect(facts['To reproduce it']).toContain('Then ask for an independent review of R1.')
  expect(facts['Limits']).toContain('Runs that gave an answer: 1 of 1.')
  expect(facts['Limits']).toContain('No earlier version was compared.')
})

it('shows nothing of a run that was erased, the next time the panel looks', async () => {
  const workspace = await driftCaseWorkspace(RECORDED)
  await openRequirements(workspace)
  await show('all')
  await openRow('SC-1')
  await shown('Observed otherwise', RUN)
  await workspace.tool('erase_observations', { approvalId: workspace.approvalId })
  panel.recheck()
  await shown('Not known', 'No recorded run of this workspace can be compared.')
  expect(section().textContent).not.toContain(RUN)
  expect(hints()).not.toContain('disagree')
})

it('keeps the proof and the links when the runs could not be compared', async () => {
  const workspace = await driftCaseWorkspace(caseOf(20))
  const caller = await openPanelOver(workspace)
  const answers = panel.invoke.getMockImplementation()!
  panel.invoke.mockImplementation(async (command, input) =>
    command === 'explorer.drift'
      ? { status: 'unavailable', reason: 'limit_reached' }
      : answers(command, input)
  )
  await click('Requirements')
  await show('all')
  await openRow('SC-1')
  await vi.waitFor(() => expect(detailOf('SC-1')).toContain("Recorded runs couldn't be compared."))
  expect(proofOf('SC-1')).toHaveProperty('Verified')
  expect(linkWith('sendAgentPrompt')).toBeDefined()

  panel.invoke.mockImplementation((command, input) => caller.ask(command, input))
  panel.recheck()
  await shown('Nothing seen', "Runs that show no disagreement: 1. That doesn't verify")
})

it('has no word about runs while nobody confirmed a rule, and hardly asks for any', async () => {
  await openRequirements(await ruledWorkspace({ expects: null }))
  await show('all')
  await openRow('SC-1')
  await vi.waitFor(() => expect(calls('explorer.drift')).not.toEqual([]))
  const asked = calls('explorer.drift').length
  panel.recheck()
  await settled()
  expect(detailOf('SC-1')).not.toContain('Recorded runs')
  expect(calls('explorer.drift')).toHaveLength(asked)
})

it('says which rule a decision starts or ends, and then holds the runs against it', async () => {
  const workspace = await driftCaseWorkspace(caseOf(3))
  workspace.approval.state.reviews = 'met'
  const staging = { ...ONCE, environments: ['staging'] }
  await workspace.propose(SEND_PROMPT, { ...PROMPT_ONCE, expects: staging })
  await openRequirements(workspace)
  // The code is linked and the requirement verified, but a rule waits for somebody.
  expect(rows()).toHaveLength(1)
  await show('all')
  await openRow('SC-1')
  await shown('Observed otherwise', 'completed 2 times')
  expect(linkWith('Checked in runs of: staging.').textContent).toContain(
    'One operation ID has to stand for one piece of work in a run'
  )

  await click('Confirm')
  await shown('Rule', 'Runs of: staging.')
  await shown('Not known', "is of ci, which this rule doesn't cover.")
  expect(runsOf('SC-1')).not.toHaveProperty('Observed otherwise')
  expect(linkWith('Checked in runs of: ci.').textContent).toContain("this rule isn't checked")

  const latest = linkWith('Checked in runs of: staging.')
  const reject = [...latest.querySelectorAll('button')].find(
    ({ textContent }) => textContent === 'Reject'
  )
  reject!.click()
  expect(detailOf('SC-1')).toMatch(
    /After this, the version confirmed on .+ counts again\. Its rule: at most once, in runs of ci\./
  )
  find('#requirements form').dispatchEvent(new Event('submit', { cancelable: true }))
  await settled()
  expect(feedback()).toBe('Link rejected.')
  await shown('Observed otherwise', 'completed 2 times')
  expect(
    await workspace.tool('find_behavior_drift', { workspaceId: workspace.host.workspaceId })
  ).toMatchObject({ scenarios: [{ rule: { expects: { environments: ['ci'] } } }], findings: [{}] })
})

async function openIndex(tree: 'head' | 'working') {
  const index = find<HTMLSelectElement>('#index')
  index.value = JSON.stringify(['worktree:w1', tree, null, null])
  index.dispatchEvent(new Event('change'))
  await settled()
}

/** Goes from the finding to its path, while the tree shows the same function. */
async function showRecordedPath() {
  await show('all')
  await openRow('SC-1')
  await click('Show path')
  await show('step')
  await openRow('SC-1')
  await shown('Observed otherwise', RUN)
  find<HTMLButtonElement>(`[aria-label="Show recorded path of run ${RUN}"]`).click()
  await vi.waitFor(() => expect(find<HTMLElement>('#observed').hidden).toBe(false))
}

it('draws the path of a run from its own index, and marks no other one with it', async () => {
  await openRequirements(await driftCaseWorkspace(RECORDED))
  const marked = () => items().filter(({ dataset }) => dataset.observed)
  await openIndex('head')
  await showRecordedPath()
  expect(marked()).toHaveLength(1)

  await openIndex('working')
  await showRecordedPath()
  expect(document.activeElement).toBe(find('#observed h2'))
  expect(find('#observed').textContent).toContain('Drawn from the index of commit aaaaaaa.')
  expect(find<HTMLInputElement>('#run-files').value).toBe(ONCE.steps)
  expect(marked()).toEqual([])

  const saved = JSON.parse(JSON.stringify(panel.capture()))
  button('Close recorded path').click()
  expect(document.activeElement?.getAttribute('aria-label')).toContain(`of run ${RUN}`)
  await loadPanel(saved)
  await vi.waitFor(() =>
    expect(find('#observed').textContent).toContain('Drawn from the index of commit aaaaaaa.')
  )
  expect(marked()).toEqual([])
})
