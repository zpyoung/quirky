import { resolve } from 'node:path'
import { LoopRubricSchema, type LoopRubric } from '../../shared/fork-loops/loop-rubric'
import { readNodeFileWithinLimit } from '../../shared/node-bounded-file-reader'
import { getRequiredStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'

/** `no-rubric` is a switch, so a command that accepts these also lists it in `booleanFlags`. */
export const LOOP_RUBRIC_FLAGS: string[] = ['rubric-file', 'no-rubric']
// far above the 32 KiB a rubric may hold, to leave room for indentation
const RUBRIC_FILE_MAX_BYTES = 256 * 1024
const PROBLEMS_SHOWN = 5

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

async function readRubricFile(path: string): Promise<LoopRubric> {
  let value: unknown
  try {
    const { buffer } = await readNodeFileWithinLimit(path, RUBRIC_FILE_MAX_BYTES, {
      regularFileOnly: true
    })
    value = JSON.parse(buffer.toString('utf8'))
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'it is not valid JSON' : String(error)
    throw invalid(`Could not read the --rubric-file at ${path}: ${reason}`)
  }
  const parsed = LoopRubricSchema.safeParse(value)
  if (parsed.success) {
    return parsed.data
  }
  const problems = parsed.error.issues
    .slice(0, PROBLEMS_SHOWN)
    .map((issue) => `${issue.path.join('.') || 'the file'}: ${issue.message}`)
  throw invalid(`The --rubric-file at ${path} is not a usable rubric. ${problems.join('; ')}`)
}

/** The rubric to set, null to remove the loop's rubric, or undefined when neither was asked for. */
export async function readRubricOption(
  flags: Map<string, string | boolean>,
  cwd: string
): Promise<LoopRubric | null | undefined> {
  const removes = flags.get('no-rubric')
  if (removes !== undefined && removes !== true) {
    throw invalid('--no-rubric is a switch and takes no value')
  }
  if (!flags.has('rubric-file')) {
    return removes ? null : undefined
  }
  if (removes) {
    throw invalid('Choose either --rubric-file or --no-rubric, not both')
  }
  return readRubricFile(resolve(cwd, getRequiredStringFlag(flags, 'rubric-file')))
}
