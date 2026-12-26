// Which build and modules each Pi session of a chat ran with, kept with the chat. A trace names them
// too, but it is off by default and expires.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { HarnessBridgeRecords } from './harness-bridge-records'
import type { HarnessExtensionPlan } from './harness-extension-plan'

const MODULE = 'quirky.harness'
const START = 'start'

const harnessStartSchema = z.object({
  attempt: z.string(),
  configuration: z.object({
    id: z.string(),
    harness: z.string(),
    version: z.string().nullable(),
    engineVersion: z.string().nullable(),
    platform: z.string().nullable(),
    modules: z.array(z.string())
  })
})
export type HarnessStart = z.infer<typeof harnessStartSchema>

const digestOf = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** The same attempt started again the same way adds nothing. */
export function rememberHarnessStart(
  records: Pick<HarnessBridgeRecords, 'remember'>,
  sessionId: string,
  attempt: string,
  plan: Pick<HarnessExtensionPlan, 'build' | 'standings'>,
  isLoaded: boolean
): void {
  const { build } = plan
  const runs = {
    harness: 'pi-bolt',
    version: build?.version ?? null,
    engineVersion: build?.piVersion ?? null,
    platform: build?.platform ?? null,
    modules: isLoaded
      ? plan.standings().flatMap(({ id, runs: state }) => (state === 'off' ? [] : [id]))
      : []
  }
  const start: HarnessStart = {
    attempt,
    configuration: { id: digestOf(runs).slice(0, 24), ...runs }
  }
  records.remember(sessionId, MODULE, START, digestOf(start).slice(0, 24), start)
}

/** Oldest first. */
export function harnessStarts(
  records: Pick<HarnessBridgeRecords, 'eventPayloads'>,
  sessionId: string
): HarnessStart[] {
  return records.eventPayloads(sessionId, MODULE, START).flatMap((payload) => {
    const read = harnessStartSchema.safeParse(payload)
    return read.success ? [read.data] : []
  })
}
