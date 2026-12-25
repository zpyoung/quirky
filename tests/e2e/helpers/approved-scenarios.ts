import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import type {} from '../../../src/preload/api-types'
import type {
  RequirementRequest,
  RequirementRequestResult
} from '../../../src/shared/fork-heimdall-objective/requirement-contract'
import type { WatcherEnrollment } from '../../../src/shared/fork-heimdall/watcher-types'
import { quirkyCliResult } from './compiled-quirky-cli'
import { openEnforcedObjective } from './objective-enrollment'
import type { pluginToolCaller } from './plugin-tool-call'
import { expect } from './quirky-app'

const FIXTURES = 'plugins/code-intelligence/src/fixtures'

const traced = z.object({
  approvalRevision: z.number(),
  generation: z.object({ id: z.string() }),
  obligations: z.array(z.object({ requirementId: z.string(), scenarioId: z.string().nullable() }))
})

/** What a link can also say about recorded runs of its function. */
type RunRule = { rule: 'once'; environments: string[]; steps?: string }

/** Approves what the open objective proposes, as its owner. */
async function approveOpenProposal(page: Page, revision: number): Promise<void> {
  await page
    .getByRole('region', { name: 'Open escalations' })
    .getByRole('button', { name: 'Approve: Approve requirements' })
    .click({ timeout: 60_000 })
  await expect(page.getByRole('region', { name: 'Requirements', exact: true })).toContainText(
    `Approved revision ${revision}`,
    { timeout: 30_000 }
  )
  await page.evaluate(() => window.__store!.getState().closeHeimdallPage())
}

/** Has Heimdall ask for the scenarios of Undo Turn, and approves them. */
export async function approveUndoTurn(page: Page, worktreeId: string): Promise<WatcherEnrollment> {
  const enrollment = await openEnforcedObjective(
    page,
    worktreeId,
    'Let me undo what an agent changed in one turn.',
    await readFile(`${FIXTURES}/undo-turn/scenarios.md`, 'utf8')
  )
  await approveOpenProposal(page, 1)
  return enrollment
}

/** Has Heimdall ask for the one scenario of a Loop's prompt, and approves it. */
export async function approvePromptOnce(
  page: Page,
  worktreeId: string
): Promise<WatcherEnrollment> {
  const brief = await readFile(`${FIXTURES}/prompt-once/scenarios.md`, 'utf8')
  const enrollment = await openEnforcedObjective(page, worktreeId, brief)
  await approveOpenProposal(page, 1)
  return enrollment
}

/** Proposes another text for an approved requirement through the CLI, and approves it. */
export async function approveCorrection(
  page: Page,
  userDataDir: string,
  { watcherId }: WatcherEnrollment,
  { baseRevision, id, text }: { baseRevision: number; id: string; text: string }
): Promise<void> {
  const request: RequirementRequest = {
    kind: 'edit',
    version: 1,
    baseRevision,
    reason: 'The owner wants something else now.',
    edits: [{ op: 'correct', id, text }]
  }
  const file = join(userDataDir, 'requirement-correction.json')
  await writeFile(file, JSON.stringify(request))
  const proposed = await quirkyCliResult<RequirementRequestResult>(userDataDir, [
    'heimdall',
    'propose-requirements',
    watcherId,
    '--file',
    file
  ])
  expect(proposed).toMatchObject({ status: 'proposed' })
  // An idle watcher only looks every five minutes, and this has it look now.
  await quirkyCliResult(userDataDir, ['heimdall', 'resume', watcherId])
  await page.evaluate((id) => {
    const { openHeimdallPage, selectHeimdallWatcher } = window.__store!.getState()
    openHeimdallPage()
    selectHeimdallWatcher({ watcherId: id, connectionId: null, pairingRevision: null })
  }, watcherId)
  await approveOpenProposal(page, baseRevision + 1)
}

/** The approved scenarios as an agent reads them, to suggest which code carries them out. */
export async function scenariosForAgent(
  callTool: ReturnType<typeof pluginToolCaller>,
  workspaceId: string,
  objectiveId: string
) {
  const { approvalRevision, generation, obligations } = traced.parse(
    await callTool('trace_requirements', { workspaceId, of: { objectiveId } })
  )
  const requirementOf = (scenarioId: string): string => {
    const found = obligations.find((one) => one.scenarioId === scenarioId)
    if (!found) {
      throw new Error(`${scenarioId} was not approved`)
    }
    return found.requirementId
  }
  return {
    requirementIds: [...new Set(obligations.map(({ requirementId }) => requirementId))],
    requirementOf,
    async suggest(scenarioId: string, path: string, symbol: string, expects?: RunRule) {
      const answer = await callTool('propose_mapping', {
        workspaceId,
        generationId: generation.id,
        objectiveId,
        requirementId: requirementOf(scenarioId),
        scenarioId,
        approvalRevision,
        targets: [{ kind: 'range', path, symbol }],
        rationale: 'This function does what the scenario asks for.',
        confidence: 'medium',
        ...(expects ? { expects } : {})
      })
      expect(answer).toMatchObject({ status: 'ok', created: true })
    }
  }
}
