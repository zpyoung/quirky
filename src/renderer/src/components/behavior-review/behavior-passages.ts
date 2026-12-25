import type {
  BehaviorChange,
  BehaviorPassage
} from '../../../../shared/behavior-review/behavior-review'

/** A file as a diff shows it. */
export type ShownFile = { path: string; oldPath?: string }

/** The lines a change cites, the ones that are there now first. */
export function passagesOf({ before, after }: BehaviorChange): BehaviorPassage[] {
  return [...(after?.passages ?? []), ...(before?.passages ?? [])]
}

/** The file whose diff holds a passage; a renamed file's old lines are under its new name. */
export function fileHolding(
  files: readonly ShownFile[],
  { side, path: cited }: BehaviorPassage
): string | undefined {
  return files.find(({ path, oldPath }) => cited === ((side === 'before' && oldPath) || path))?.path
}
