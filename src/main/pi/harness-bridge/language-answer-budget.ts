// Fits the answers about code into one message, and says what was left out of them.

import {
  LANGUAGE_TOOLS_LIMITS,
  type LanguageToolsAnswer,
  type LanguageToolsDiagnostic,
  type LanguageToolsFile
} from '../../../shared/harness-bridge/language-tools-contract'
import { LANGUAGE_NAVIGATION_LIMITS } from '../../../shared/plugins/language-navigation'
import { bounded } from '../../language-navigation/bounded-items'

type Answered = Extract<LanguageToolsFile | LanguageToolsAnswer, { status: 'ok' }>
type Fit = Pick<Answered, 'omitted' | 'partial'>
type Navigated = Extract<LanguageToolsAnswer, { status: 'ok' }>

const cutBy = ({ omitted, partial }: Fit, count: number): Fit => ({
  omitted: omitted + count,
  partial: count > 0 ? [...new Set([...partial, 'result_limit' as const])] : partial
})
const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value))
/** More than any answer leaves out, so the room kept for the count is enough. */
const MOST_CUT = 1_000_000_000

export function fittedLocations(answer: Navigated): Navigated {
  const { locations: limit, answerBytes } = LANGUAGE_TOOLS_LIMITS
  const around = bytesOf({ ...answer, ...cutBy(answer, MOST_CUT), locations: [] })
  const { kept, omitted } = bounded(answer.locations, limit, answerBytes - around)
  return { ...answer, ...cutBy(answer, omitted), locations: kept }
}

/** The files share one budget, and the new problems of all of them come before any older one. */
export function fittedFiles(files: readonly LanguageToolsFile[]): LanguageToolsFile[] {
  const around = files.map((file) =>
    file.status === 'ok'
      ? { ...file, ...cutBy(file, MOST_CUT), introduced: [], existing: [] }
      : file
  )
  let left = LANGUAGE_TOOLS_LIMITS.answerBytes - bytesOf({ files: around, unchecked: MOST_CUT })
  const fitted = (problems: readonly LanguageToolsDiagnostic[]) => {
    const fit = bounded(problems, LANGUAGE_NAVIGATION_LIMITS.maxItems, left)
    left -= fit.bytes
    return fit
  }
  const introduced = files.map((file) => fitted(file.status === 'ok' ? file.introduced : []))
  const existing = files.map((file) => fitted(file.status === 'ok' ? file.existing : []))
  return files.map((file, index) => {
    const [fresh, older] = [introduced[index], existing[index]]
    return file.status === 'ok' && fresh && older
      ? {
          ...file,
          ...cutBy(file, fresh.omitted + older.omitted),
          introduced: fresh.kept,
          existing: older.kept
        }
      : file
  })
}
