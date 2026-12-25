import type {
  TrajectoryCoverage,
  TrajectoryEvent,
  TrajectoryPosition,
  TrajectoryReceipt
} from './trajectory.js'

/** Receipt and sequence rules every store of this contract shares. Not part of the public SDK. */
export function receipt(
  status: TrajectoryReceipt['status'],
  id: string | null,
  reason?: TrajectoryReceipt['reason']
): TrajectoryReceipt

export function eventPosition(event: TrajectoryEvent): TrajectoryPosition

export function settleDelivery(
  current: TrajectoryEvent | null,
  event: TrajectoryEvent
): TrajectoryReceipt

export function createSequenceLedger(limit: number): {
  see(position: TrajectoryPosition): void
  untracked(): number
  missing(): TrajectoryCoverage['missing']
}
