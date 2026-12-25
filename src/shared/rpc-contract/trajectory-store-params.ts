import { z } from 'zod'

const AbsolutePath = z.string().min(2).max(1024).startsWith('/')

export const TrajectoryStoreConfigureParams = z.discriminatedUnion('engine', [
  z.strictObject({ engine: z.literal('none') }),
  z.strictObject({ engine: z.literal('memory') }),
  z.strictObject({
    engine: z.literal('trajectdb'),
    /** Without one, Quirky only connects to an instance that is already running. */
    program: AbsolutePath.nullable(),
    port: z.number().int().min(1024).max(65_535),
    /** `null` uses the folder Quirky owns. */
    dataFolder: AbsolutePath.nullable()
  })
])

export type TrajectoryStoreConfiguration = z.output<typeof TrajectoryStoreConfigureParams>
