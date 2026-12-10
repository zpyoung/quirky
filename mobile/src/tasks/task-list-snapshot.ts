import { z } from 'zod'
import { salvagingArray } from '../../../src/shared/zod-salvage'

export const taskListSnapshotSchema = salvagingArray(
  z.object({
    key: z.string(),
    title: z.string(),
    subtitle: z.string(),
    status: z.string()
  })
)

export type TaskListSnapshotRow = z.infer<typeof taskListSnapshotSchema>[number]
