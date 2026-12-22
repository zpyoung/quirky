import { join } from 'node:path'
import { getAppEnvironment } from '../shared/app-environment'

const HISTORY_DIR_NAME = 'terminal-history'
// Why: rename live history out of the way first so a quit mid-rm still leaves a durable tombstone GC can finish.
export const PENDING_DELETE_DIR_NAME = '.pending-delete'

export { hashWorktreeId } from './terminal-history-id'

export function getHistoryRoot(): string {
  return join(getAppEnvironment().getPath('userData'), HISTORY_DIR_NAME)
}
