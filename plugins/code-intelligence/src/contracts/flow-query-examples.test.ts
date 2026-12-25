import { expect, it } from 'vitest'
import { z } from 'zod'
import { behaviorResult } from '../behavior/behavior-contract'
import { BASE_COMMIT } from '../fixtures/compared-sources'
import { indexedWorkspace } from '../fixtures/indexed-workspace'
import { flowResult } from '../flow/flow-contract'
import { summaryResult } from '../summary/summary-contract'
import fixture from './flow-query-examples.json'

const answered = z.object({ ok: z.literal(true), value: z.json() })

it.each(fixture.examples)(
  'answers the published $tool example, whole and as a summary',
  async ({ tool, input, answer, first }) => {
    const workspace = indexedWorkspace(fixture.workspace, undefined, {
      base: { ...fixture.workspace, ...fixture.baseline }
    })
    await workspace.refresh({ tree: 'base', base: BASE_COMMIT })
    await workspace.refresh()
    const { value } = answered.parse(await workspace.call(tool, input))
    expect(value).toMatchObject(answer)
    const [item] =
      tool === 'compare_behavior'
        ? behaviorResult.parse(value).changes
        : flowResult.parse(value).steps
    expect(item).toMatchObject(first)

    const short = answered.parse(
      await workspace.call('cited_summary', { question: { ask: tool, ...input } })
    ).value
    expect(summaryResult.parse(short)).toMatchObject({ ask: tool, status: answer.status })
    expect(summaryResult.parse(short).citations[0]?.id).toBe(item?.id)
  }
)
