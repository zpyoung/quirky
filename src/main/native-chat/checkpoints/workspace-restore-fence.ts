import { WorkspaceLockMap } from './rewind-checkpoint-workspace-fence'

/**
 * The one fence every file restore on this host takes: chat rewind, turn undo and Loops. Overlapping
 * folders are taken one at a time, in the order asked. Whoever comes second has to read the files
 * again inside the fence and write only where they still hold what its plan was made from.
 */
export const workspaceRestoreFence = new WorkspaceLockMap()
