import type {
  TrajectoryEvent,
  TrajectoryGraph,
  TrajectoryRead,
  TrajectoryReceipt
} from './trajectory.js'

export const TRAJECTORY_SCENARIOS: {
  name: string
  deliveries: TrajectoryEvent[]
  /** Receipt statuses when delivered in this order. */
  receipts: TrajectoryReceipt['status'][]
  /** The same in any delivery order. */
  graph: TrajectoryGraph
}[]

/** Values are untyped: most are deliberately unreadable. */
export const TRAJECTORY_READ_CASES: {
  name: string
  value: unknown
  status: TrajectoryRead['status']
  reason: string | null
}[]
