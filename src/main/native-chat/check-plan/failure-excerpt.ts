// The part of a check's output that says what failed and where. Runners print that above a summary
// or an error dump and below what passed, so neither end of the output shows it.

import { isAbsolute, normalize, relative } from 'node:path'
import { stripAnsiEscapeSequences } from '../../../shared/ansi-escape-sequences'
import { tailOf } from '../agent-session-timeline/test-result-derivation'

/** The start and the end of a longer output are read, which bounds what a huge one costs. */
const SCANNED_CHARS = 512 * 1024
const SCANNED_LINE_CHARS = 1000
const SHOWN_LINE_CHARS = 160
const SHOWN_CHARS = 1200
const LINES_SHOWN = 10
/** How far below the line that names a failure a runner prints where it is. */
const LINES_BELOW = 20
/** How far above the error itself it names the test. */
const HEADING_LINES = 3

/** `path/file.ext:line:column`, `path/file.ext(line,column)` or Python's `"path/file.ext", line 5`. */
const LOCATION =
  /(?:^|[\s("'[])(?:file:\/\/)?([\w@.+$~/-]*[\w@+$~-]\.[A-Za-z]\w{0,7})(?::(\d{1,7}(?::\d{1,5})?)(?![\w.])|\((\d{1,7}),(\d{1,5})\)|", line (\d{1,7})\b)/g

/** Most certain first: a failed test or assertion, then any error, which a passing test logs too. */
const FAILURE_LINES = [
  /^\s*(?:[✖✗✘×●]|not ok\b|E {2,}\S)|(?<!\b(?:0|no)\s)\b(?:FAIL(?:ED|URE)?|[Ff]ailed|[Ff]ailing|Assertion\w*|assertion|panicked)\b/,
  /(?<!\b(?:0|no)\s)\b(?:\w*(?:Error|Exception)|error|ERROR)\b/
]

type FailureExcerpt = { text: string; location: string | null }

type Located = { index: number; name: string; inWorkspace: boolean }

function scannedLines(output: string): string[] {
  const half = SCANNED_CHARS / 2
  const scanned =
    output.length > SCANNED_CHARS ? `${output.slice(0, half)}\n${output.slice(-half)}` : output
  return stripAnsiEscapeSequences(scanned)
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => line.trimEnd().slice(0, SCANNED_LINE_CHARS))
}

function locationsIn(lines: readonly string[], directory: string | null): Located[] {
  return lines.flatMap((line, index) =>
    [...line.matchAll(LOCATION)].flatMap(([, path = '', place, row, column, pythonRow]) => {
      const local = isAbsolute(path)
        ? directory === null
          ? null
          : relative(directory, path)
        : normalize(path)
      const inWorkspace = local !== null && !local.startsWith('..')
      const at = place ?? pythonRow ?? `${row}:${column}`
      return /(?:^|\/)node_modules\//.test(path)
        ? []
        : [{ index, name: `${inWorkspace ? local : path}:${at}`, inWorkspace }]
    })
  )
}

/** Both lists are in the order of the output, so one pass over them is enough. */
function firstBelow(
  locations: readonly Located[],
  failures: readonly number[]
): Located | undefined {
  let passed = 0
  return locations.find(({ index }) => {
    while ((failures[passed] ?? Infinity) <= index) {
      passed += 1
    }
    return index - (failures[passed - 1] ?? -Infinity) <= LINES_BELOW
  })
}

/** The first location below a line that names a failure, or else the first in the workspace. */
function failurePlace(
  lines: readonly string[],
  directory: string | null
): { index: number; name: string | null; failures: readonly number[] } | null {
  const found = locationsIn(lines, directory)
  const own = found.filter(({ inWorkspace }) => inWorkspace)
  const levels = FAILURE_LINES.map((pattern) =>
    lines.flatMap((line, index) => (pattern.test(line) ? [index] : []))
  )
  for (const candidates of [own, found]) {
    for (const failures of levels) {
      const below = firstBelow(candidates, failures)
      if (below) {
        return { ...below, failures }
      }
    }
  }
  const [any] = own
  if (any) {
    return { ...any, failures: [] }
  }
  const first = Math.min(...levels.map(([line = Infinity]) => line))
  // A linter names the file above its first error, and only the line beside the error.
  return Number.isFinite(first) ? { index: Math.max(0, first - 1), name: null, failures: [] } : null
}

function shownLines(
  lines: readonly string[],
  { index, failures }: { index: number; failures: readonly number[] }
): string[] {
  const last = failures.findLast((failure) => failure <= index) ?? index
  const start = failures.find((failure) => last - HEADING_LINES <= failure) ?? index
  const end = start + LINES_SHOWN
  const shown = lines.slice(start, end)
  return index < end ? shown : [...shown, '…', ...lines.slice(Math.max(end, index - 1), index + 2)]
}

/** What `output` says failed; null when it is empty. `directory` is the workspace it ran in. */
export function failureExcerpt(output: string, directory: string | null): FailureExcerpt | null {
  const lines = scannedLines(output)
  const place = failurePlace(lines, directory)
  if (!place) {
    const text = tailOf(output)
    return text === undefined ? null : { text, location: null }
  }
  const text = shownLines(lines, place)
    .map((line) =>
      line.length > SHOWN_LINE_CHARS ? `${line.slice(0, SHOWN_LINE_CHARS - 1)}…` : line
    )
    .join('\n')
  return {
    text: text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS - 1)}…` : text,
    location: place.name
  }
}
