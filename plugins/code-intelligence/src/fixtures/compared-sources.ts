import { createHash } from 'node:crypto'
import { expect } from 'vitest'
import { z } from 'zod'
import {
  behaviorResult,
  type BehaviorChange,
  type BehaviorResult,
  type SideName
} from '../behavior/behavior-contract'
import { indexedWorkspace } from './indexed-workspace'

type Files = Record<string, string>

export const answered = z.object({ ok: z.literal(true), value: behaviorResult })
export const BASE_COMMIT = 'c'.repeat(40)

/** The text a range covers, read from the file itself and not through the plugin. */
export function covered(
  text: string,
  [line, column, lastLine, lastColumn]: readonly number[]
): string {
  const starts = [0]
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) {
    starts.push(at + 1)
  }
  return text.slice(starts[line! - 1]! + column!, starts[lastLine! - 1]! + lastColumn!)
}

/** Fails unless every citation opens the file of its own side, unchanged, at the quoted text. */
export function expectCitations(sources: Record<SideName, Files>, changes: BehaviorChange[]): void {
  for (const change of changes) {
    for (const side of ['before', 'after'] as const) {
      const outcomes = change.outcomes.flatMap((one) => one[side] ?? [])
      const citations = change[side]?.citations ?? []
      for (const { path, range } of [...outcomes, ...citations]) {
        expect(sources[side], `${change.kind} on ${side}`).toHaveProperty([path])
        expect(range[2]).toBeLessThanOrEqual(sources[side][path]!.split('\n').length)
      }
      for (const one of citations) {
        const text = sources[side][one.path]!
        expect(one.side).toBe(side)
        expect(one.contentDigest).toBe(createHash('sha256').update(text).digest('hex'))
        // Quotes stop at a size, so a long page can have some citations without one.
        if (one.quote !== undefined) {
          expect(covered(text, one.range).startsWith(one.quote.replace(/…$/, ''))).toBe(true)
        }
      }
    }
  }
}

/** Two commits of one Git workspace, both indexed, and what a comparison says about them. */
export async function comparedCommits(before: Files, after: Files) {
  const workspace = indexedWorkspace(after, undefined, { base: before })
  const ids = {
    before: await workspace.refresh({ tree: 'base', base: BASE_COMMIT }),
    after: await workspace.refresh()
  }
  const compare = async (input: Record<string, unknown> = {}): Promise<BehaviorResult> =>
    answered.parse(
      await workspace.call('compare_behavior', {
        before: { generationId: ids.before },
        after: { generationId: ids.after },
        quotes: true,
        ...input
      })
    ).value
  const result = await compare()
  expectCitations({ before, after }, result.changes)
  return { workspace, ids, compare, result }
}

/** What one side of a change cites, as text. */
export function cited(change: BehaviorChange | undefined, side: SideName) {
  return (change?.[side]?.citations ?? []).map(({ role, path, quote }) => [role, path, quote])
}
