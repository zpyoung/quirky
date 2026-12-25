import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import {
  ObjectiveConflictSchedulingModeSchema,
  type ObjectiveConflictScheduling
} from '../../shared/fork-heimdall-objective/conflict-scheduling-types'
import { getErrorCode } from '../git/worktree-operation-options'

const ConflictSchedulingFileSchema = z
  .object({ mode: ObjectiveConflictSchedulingModeSchema })
  .strict()

export function objectiveConflictSchedulingPath(databasePath: string): string {
  return join(dirname(databasePath), 'conflict-scheduling.json')
}

/** Read on every snapshot, so editing or deleting the file takes effect on the next tick. */
export function readObjectiveConflictSchedulingMode(
  databasePath: string
): Pick<ObjectiveConflictScheduling, 'mode' | 'problem'> {
  if (databasePath === ':memory:') {
    return { mode: 'off', problem: null }
  }
  try {
    const file = readFileSync(objectiveConflictSchedulingPath(databasePath), 'utf8')
    return { mode: ConflictSchedulingFileSchema.parse(JSON.parse(file)).mode, problem: null }
  } catch (error) {
    return getErrorCode(error) === 'ENOENT'
      ? { mode: 'off', problem: null }
      : {
          mode: 'off',
          problem:
            'conflict-scheduling.json is unreadable; expected {"mode":"off"|"shadow"|"enforce"}'
        }
  }
}
