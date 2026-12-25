import { readFile } from 'node:fs/promises'
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import type {} from '../../../src/preload/api-types'
import type { WatcherEnrollment } from '../../../src/shared/fork-heimdall/watcher-types'
import { openEnforcedObjective } from './objective-enrollment'
import type { pluginToolCaller } from './plugin-tool-call'
import { expect } from './quirky-app'

const SPEC = 'plugins/code-intelligence/src/fixtures/undo-turn/scenarios.md'

const traced = z.object({
  approvalRevision: z.number(),
  generation: z.object({ id: z.string() }),
  obligations: z.array(z.object({ requirementId: z.string(), scenarioId: z.string().nullable() }))
})

/** Has Heimdall ask for the scenarios of Undo Turn, and approves them as their owner. */
export async function approveUndoTurn(page: Page, worktreeId: string): Promise<WatcherEnrollment> {
  const enrollment = await openEnforcedObjective(
    page,
    worktreeId,
    'Let me undo what an agent changed in one turn.',
    await readFile(SPEC, 'utf8')
  )
  await page
    .getByRole('region', { name: 'Open escalations' })
    .getByRole('button', { name: 'Approve: Approve requirements' })
    .click({ timeout: 30_000 })
  await expect(page.getByRole('region', { name: 'Requirements', exact: true })).toContainText(
    'Approved revision 1',
    { timeout: 30_000 }
  )
  await page.evaluate(() => window.__store!.getState().closeHeimdallPage())
  return enrollment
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
    async suggest(scenarioId: string, path: string, symbol: string) {
      const answer = await callTool('propose_mapping', {
        workspaceId,
        generationId: generation.id,
        objectiveId,
        requirementId: requirementOf(scenarioId),
        scenarioId,
        approvalRevision,
        targets: [{ kind: 'range', path, symbol }],
        rationale: 'It brings the earlier contents back.',
        confidence: 'medium'
      })
      expect(answer).toMatchObject({ status: 'ok', created: true })
    }
  }
}
