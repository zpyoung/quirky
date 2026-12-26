import { z } from 'zod'
import { LoopRevisionsSchema } from './loop-owner-decision'
import { RacePurposeSchema, type LoopRaceView } from './loop-race'
import { RACE_WORKERS_MAX } from './loop-race-config'

/** Served only by hosts with `LOOPS_RACES_RUNTIME_CAPABILITY`. */
export const LOOP_RACE_CHANNELS = {
  races: 'loops:races',
  startRace: 'loops:startRace',
  answerRace: 'loops:answerRace'
} as const

export const LOOP_RACE_REPORT_LIMIT = 20

export const LoopRacesParamsSchema = z
  .object({
    loopId: z.string().min(1),
    limit: z.number().int().min(1).max(LOOP_RACE_REPORT_LIMIT).optional()
  })
  .strict()

/** Everything else about the race comes from the loop's settings. */
export const LoopStartRaceParamsSchema = z
  .object({
    loopId: z.string().min(1),
    purpose: RacePurposeSchema,
    /** The race whose start and shares this one repeats. */
    compareWith: z.string().min(1).optional(),
    waves: z.number().int().min(1).max(RACE_WORKERS_MAX).optional(),
    /** The snapshot's `revisions` as the person saw them. */
    expectedRevision: LoopRevisionsSchema
  })
  .strict()
  .refine(({ compareWith, waves }) => waves === undefined || compareWith !== undefined, {
    message: 'Only a race that repeats another one can change the number of waves',
    path: ['waves']
  })
export type LoopStartRaceParams = z.infer<typeof LoopStartRaceParamsSchema>

const LoopRaceAnswerSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('apply'),
      checkpoint: z.number().int().min(1),
      /** From `loops:previewRestore` for that checkpoint. */
      token: z.string().min(1),
      paths: z.array(z.string().min(1)).min(1).max(5000)
    })
    .strict(),
  z.object({ kind: z.literal('keep-current') }).strict(),
  z.object({ kind: z.literal('cancel') }).strict(),
  /** Checks what an interrupted race had saved; no worker starts. */
  z.object({ kind: z.literal('check-saved') }).strict()
])

export const LoopAnswerRaceParamsSchema = z
  .object({
    loopId: z.string().min(1),
    raceId: z.string().min(1),
    /** The race's `revision` as the person saw it. */
    revision: z.number().int().nonnegative(),
    answer: LoopRaceAnswerSchema
  })
  .strict()
export type LoopAnswerRaceParams = z.infer<typeof LoopAnswerRaceParamsSchema>

export type LoopRaceApi = {
  /** Newest first. */
  races: (loopId: string, opts?: { limit?: number }) => Promise<LoopRaceView[]>
  startRace: (params: LoopStartRaceParams) => Promise<LoopRaceView>
  answerRace: (params: LoopAnswerRaceParams) => Promise<LoopRaceView>
}
