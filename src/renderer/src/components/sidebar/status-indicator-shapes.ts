import type { WorktreeStatus } from '@/lib/worktree-status'

export type StatusShape =
  | 'spinning-ring'
  | 'pulsing-activity'
  | 'filled-dot'
  | 'broken-ring'
  | 'gapped-ring'
  | 'checked-ring'
  | 'solid-dot'
  | 'hollow-ring'
  | 'unconfirmed-dot'

export const STATUS_SHAPES: Record<WorktreeStatus, StatusShape> = {
  working: 'spinning-ring',
  monitoring: 'pulsing-activity',
  permission: 'filled-dot',
  failed: 'broken-ring',
  interrupted: 'gapped-ring',
  done: 'checked-ring',
  active: 'solid-dot',
  inactive: 'hollow-ring',
  unconfirmed: 'unconfirmed-dot'
}
