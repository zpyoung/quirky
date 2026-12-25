import { createHash } from 'node:crypto'
import { expect } from 'vitest'
import { z } from 'zod'
import {
  failureResult,
  type AffectedStep,
  type FailureCitation,
  type FailureResult
} from '../failure/failure-contract'
import type { FlowBudgetOptions } from '../flow/flow-budget'
import { covered } from './compared-sources'
import { indexedWorkspace } from './indexed-workspace'

type Files = Record<string, string>
type Question = { start: unknown; target: unknown; fault: string } & Record<string, unknown>

const answered = z.object({ ok: z.literal(true), value: failureResult })

/** Fails unless every citation opens its file, unchanged, at the cited text. */
function expectCitations(files: Files, { flows, frames, retries, risks, steps }: FailureResult) {
  const citations: FailureCitation[] = [
    ...flows.map(({ failed }) => failed.citation),
    ...frames.flatMap(({ call, recoveries }) => [
      call.citation,
      ...recoveries.flatMap((one) => one.citations)
    ]),
    ...[...retries, ...risks].flatMap((one) => one.citations),
    ...steps.flatMap(({ citation, basis, compensates }) => [
      citation,
      ...basis,
      ...(compensates ? [compensates.citation] : [])
    ])
  ]
  for (const { path, contentDigest, range } of citations) {
    const text = files[path]!
    expect(contentDigest).toBe(createHash('sha256').update(text).digest('hex'))
    expect(covered(text, range).trim()).not.toBe('')
  }
}

/** One indexed workspace, and what a failure does in it. */
export async function analyzedFailure(
  files: Files,
  question: Question,
  budget?: FlowBudgetOptions
) {
  const workspace = indexedWorkspace(files, budget)
  const generationId = await workspace.refresh()
  const ask = async (more: Record<string, unknown> = {}): Promise<FailureResult> =>
    answered.parse(
      await workspace.call('analyze_failure', { index: { generationId }, ...question, ...more })
    ).value
  const result = await ask()
  expectCitations(files, result)
  return { workspace, generationId, ask, result }
}

/** The steps of each function a failure passes through, as `category name`, without nested effects. */
export function outline({ frames, steps }: FailureResult): Record<string, string[]> {
  return Object.fromEntries(
    frames.map((frame) => [
      frame.function.symbol,
      steps
        .filter((step) => step.frame === frame.id && step.through.length === 0)
        .map(({ category, name }) => `${category} ${name}`)
    ])
  )
}

export function stepNamed({ steps }: FailureResult, name: string): AffectedStep {
  const found = steps.filter((step) => step.name === name)
  expect(found, name).toHaveLength(1)
  return found[0]!
}

/** What decides a step, as the text its citations cover. */
export function basisOf(files: Files, { basis }: AffectedStep): string[][] {
  return basis.map(({ role, path, range }) => [role, covered(files[path]!, range)])
}
