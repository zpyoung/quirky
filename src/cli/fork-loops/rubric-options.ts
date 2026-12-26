import { LoopRubricSchema, type LoopRubric } from '../../shared/fork-loops/loop-rubric'
import { readJsonFileOption } from './json-file-option'

/** `no-rubric` is a switch, so a command that accepts these also lists it in `booleanFlags`. */
export const LOOP_RUBRIC_FLAGS: string[] = ['rubric-file', 'no-rubric', 'rubric-assessor']

/** The rubric to set, null to remove the loop's rubric, or undefined when neither was asked for. */
export function readRubricOption(
  flags: Map<string, string | boolean>,
  cwd: string
): Promise<LoopRubric | null | undefined> {
  return readJsonFileOption(flags, cwd, {
    fileFlag: 'rubric-file',
    clearFlag: 'no-rubric',
    noun: 'a usable rubric',
    schema: LoopRubricSchema
  })
}
