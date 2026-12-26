// What a chat remembers of its ownership questions when Quirky starts again. The decisions themselves
// stay with the plugin and are read there.

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { OWNERSHIP_CONTRACT } from '../../../shared/harness-bridge/ownership-contract'
import type { HarnessBridgeRecords } from '../../pi/harness-bridge/harness-bridge-records'

const STATE = 'state'
/** Questions of one chat in a day. Each can start a paid session. */
export const QUESTIONS_PER_DAY = 12
const DAY_MS = 86_400_000

const plannedChange = z.object({
  id: z.string(),
  behavior: z.string().nullable(),
  paths: z.array(z.string()),
  contracts: z.array(z.never()),
  newMechanism: z.object({ rationale: z.string() }).nullable()
})
export type PlannedChange = z.infer<typeof plannedChange>

const stateSchema = z.object({
  changeId: z.string().nullable(),
  /** The workspace when the chat began, once somebody looked. Its files have no name when they
   *  couldn't be read before the agent acted. */
  start: z.object({ files: z.string().nullable() }).nullable(),
  title: z.string().nullable(),
  planned: z.array(plannedChange),
  asked: z.array(z.object({ domain: z.string(), basis: z.string(), at: z.number() })),
  /** Domains whose files only specialists may change. */
  exclusive: z.array(
    z.object({
      domain: z.string(),
      label: z.string(),
      roots: z.array(z.string()),
      startTree: z.string(),
      changeId: z.string().nullable()
    })
  ),
  /** Domains a decision was required of when the plugin last answered. */
  required: z.array(z.object({ domain: z.string(), label: z.string() })),
  /** Whether any other domain may require one; null until the plugin said. */
  enforces: z.boolean().nullable()
})
type State = z.infer<typeof stateSchema>
export type ExclusiveDomain = State['exclusive'][number]

const EMPTY: State = {
  changeId: null,
  start: null,
  title: null,
  planned: [],
  asked: [],
  exclusive: [],
  required: [],
  enforces: null
}

export class OwnershipState {
  private known: State

  constructor(
    private readonly sessionId: string,
    private readonly records: Pick<HarnessBridgeRecords, 'remember' | 'eventPayloads'>
  ) {
    const last = records.eventPayloads(sessionId, OWNERSHIP_CONTRACT.id, STATE).at(-1)
    this.known = stateSchema.safeParse(last).data ?? EMPTY
  }

  get now(): Readonly<State> {
    return this.known
  }

  set(change: Partial<State>): void {
    const next = { ...this.known, ...change }
    if (JSON.stringify(next) !== JSON.stringify(this.known)) {
      this.known = next
      this.records.remember(this.sessionId, OWNERSHIP_CONTRACT.id, STATE, randomUUID(), next)
    }
  }

  questionsLeft(now: number): number {
    const today = this.known.asked.filter(({ at }) => now - at < DAY_MS).length
    return Math.max(0, QUESTIONS_PER_DAY - today)
  }

  timesAsked(domain: string, basis?: string): number {
    return this.known.asked.filter(
      (entry) => entry.domain === domain && (basis === undefined || entry.basis === basis)
    ).length
  }
}
