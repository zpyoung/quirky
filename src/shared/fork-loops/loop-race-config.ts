import { z } from 'zod'
import type { TuiAgent } from '../tui-agent'
import { isTuiAgent } from '../tui-agent-config'

export const RACE_WORKERS_MIN = 2
export const RACE_WORKERS_MAX = 4
const RACES_MAX = 10

export const RaceApproachSchema = z
  .object({
    agent: z.custom<TuiAgent>(isTuiAgent, { message: 'Unknown agent' }),
    model: z.string().min(1).nullable(),
    effort: z.string().min(1).nullable(),
    /** One line a person wrote for this worker; null lets it choose. */
    hint: z.string().max(400).nullable()
  })
  .strict()
export type RaceApproach = z.infer<typeof RaceApproachSchema>

/** How a loop may race approaches. Absent means it never does. */
export const LoopRaceConfigSchema = z
  .object({
    version: z.literal(1),
    /** One entry per worker, in lane order. The same entry may appear twice. */
    approaches: z.array(RaceApproachSchema).min(RACE_WORKERS_MIN).max(RACE_WORKERS_MAX),
    /** 1 is independent work. With more, each wave starts from the best verified result so far. */
    waves: z.number().int().min(1).max(RACE_WORKERS_MAX),
    /** Setup, launch and turn together. Below a minute, stopping the turn would take all of it. */
    workerMinutes: z.number().min(1),
    /** Needed while the loop has a cost cap. */
    workerCostUsd: z.number().positive().nullable(),
    /** The whole race, checks included. */
    wallMinutes: z.number().min(1),
    onStall: z.boolean(),
    maxRaces: z.number().int().min(1).max(RACES_MAX),
    /** A person said that this work changes files and nothing else. */
    filesOnly: z.literal(true)
  })
  .strict()
  .refine(({ approaches, waves }) => approaches.length % waves === 0, {
    message: 'Every wave needs the same number of workers',
    path: ['waves']
  })
export type LoopRaceConfig = z.infer<typeof LoopRaceConfigSchema>

export const RACE_NEEDS_ADAPTIVE =
  'Only an adaptive loop can race approaches, because the host has to judge the results'
