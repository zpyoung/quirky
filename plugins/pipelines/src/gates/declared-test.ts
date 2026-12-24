import { z } from 'zod'
import type { DeclaredTest } from '../engine/run-state'

const MAX_TEST_CONTENTS_BYTES = 256 * 1024

// mirrors the host's snapshot overlay path rule, which a plugin can't import.
function isPortableRelativePath(path: string): boolean {
  return (
    path.length <= 512 &&
    !path.startsWith('/') &&
    !path.startsWith('\\') &&
    !path.includes('\0') &&
    path.split(/[\\/]/).every((segment) => !['', '.', '..', '.git'].includes(segment))
  )
}

function contentsFit(contents: string): boolean {
  return new TextEncoder().encode(contents).length <= MAX_TEST_CONTENTS_BYTES
}

/** The declaration stage_advance and run.advance accept. */
export const declaredTestInput = z.strictObject({
  memberKey: z.string().min(1),
  command: z.string().trim().min(1).max(4096),
  testFilePath: z
    .string()
    .refine(isPortableRelativePath, 'must be a relative path inside the workspace'),
  contents: z.string().refine(contentsFit, 'must be at most 256 KB')
})

/** Why a declaration can't be run, or null. Older declarations carry no contents. */
export function declaredTestProblem(
  declared: DeclaredTest,
  memberKeys: readonly string[]
): string | null {
  if (!memberKeys.includes(declared.memberKey)) {
    return `${declared.memberKey} is not a workspace of this run.`
  }
  if (!declared.command.trim()) {
    return 'The test command is blank.'
  }
  if (!isPortableRelativePath(declared.testFilePath)) {
    return 'testFilePath must be a relative path inside the workspace.'
  }
  if (declared.contents !== undefined && !contentsFit(declared.contents)) {
    return 'The test file contents are larger than 256 KB.'
  }
  return null
}
