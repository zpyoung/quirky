import { resolve } from 'node:path'
import type { z } from 'zod'
import { readNodeFileWithinLimit } from '../../shared/node-bounded-file-reader'
import { getRequiredStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'

// far above the 32 KiB a rubric may hold, to leave room for indentation
const FILE_MAX_BYTES = 256 * 1024
const PROBLEMS_SHOWN = 5

type JsonFileOption<T> = {
  fileFlag: string
  /** Removes the setting. A switch, so a command that accepts it also lists it in `booleanFlags`. */
  clearFlag: string
  /** What the file holds, with its article. */
  noun: string
  schema: z.ZodType<T>
}

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

async function readFile<T>(
  path: string,
  { fileFlag, noun, schema }: JsonFileOption<T>
): Promise<T> {
  let value: unknown
  try {
    const { buffer } = await readNodeFileWithinLimit(path, FILE_MAX_BYTES, {
      regularFileOnly: true
    })
    value = JSON.parse(buffer.toString('utf8'))
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'it is not valid JSON' : String(error)
    throw invalid(`Could not read the --${fileFlag} at ${path}: ${reason}`)
  }
  const parsed = schema.safeParse(value)
  if (parsed.success) {
    return parsed.data
  }
  const problems = parsed.error.issues
    .slice(0, PROBLEMS_SHOWN)
    .map((issue) => `${issue.path.join('.') || 'the file'}: ${issue.message}`)
  throw invalid(`The --${fileFlag} at ${path} is not ${noun}. ${problems.join('; ')}`)
}

/** The setting the file holds, null to remove it, or undefined when neither was asked for. */
export async function readJsonFileOption<T>(
  flags: Map<string, string | boolean>,
  cwd: string,
  option: JsonFileOption<T>
): Promise<T | null | undefined> {
  const { fileFlag, clearFlag } = option
  const removes = flags.get(clearFlag)
  if (removes !== undefined && removes !== true) {
    throw invalid(`--${clearFlag} is a switch and takes no value`)
  }
  if (!flags.has(fileFlag)) {
    return removes ? null : undefined
  }
  if (removes) {
    throw invalid(`Choose either --${fileFlag} or --${clearFlag}, not both`)
  }
  return readFile(resolve(cwd, getRequiredStringFlag(flags, fileFlag)), option)
}
