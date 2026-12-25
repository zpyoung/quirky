import {
  HarnessBridgeError,
  type HarnessModuleMessages,
  type HarnessToolResult
} from '@quirky/plugin-sdk/harness-bridge'

type Requests = HarnessModuleMessages['language-tools']['requests']
type Question = Requests['ask']['params']
type Answer = Requests['ask']['result']
type Found = Extract<Answer, { status: 'ok' }>
type Refusal = Extract<Answer, { status: 'unavailable' }>['reason']
type Location = Found['locations'][number]
type CheckedFile = Requests['check']['result']['files'][number]
type Diagnostic = Extract<CheckedFile, { status: 'ok' }>['introduced'][number]
type Range = Diagnostic['range']

/** Enough of a version to name it again. */
const VERSION_LENGTH = 12
const TEXT_SEARCH = 'Use grep, find and read for this instead.'

const REFUSED: Record<Refusal, string> = {
  unsupported_language: `Code navigation only knows TypeScript and JavaScript. ${TEXT_SEARCH}`,
  server_missing: `This Quirky has no language server, so code navigation can’t answer in this chat. ${TEXT_SEARCH}`,
  server_failed: `The language server stopped before it answered. Asking again may work. Until it does: ${TEXT_SEARCH}`,
  busy: `The language server is busy with other work. ${TEXT_SEARCH}`,
  timed_out: `The language server took too long. ${TEXT_SEARCH}`,
  peer_unsupported: `This workspace is on another computer that this Quirky can’t read, so code navigation can’t answer in this chat. ${TEXT_SEARCH}`,
  workspace_unavailable: `Quirky can’t read this workspace now, so code navigation can’t answer. ${TEXT_SEARCH}`,
  outside_workspace: `That file is outside this chat’s workspace, and code navigation only covers the workspace. ${TEXT_SEARCH}`,
  file_unavailable:
    'There is no such file for code navigation: it doesn’t exist, is generated or ignored, or may hold secrets.',
  workspace_too_large: `That file is there, but this workspace has more files than Quirky looks through for code navigation. ${TEXT_SEARCH}`,
  position_unavailable:
    'Nothing was found at that place. Read the file again, then give the line and the exact name on it.',
  version_unavailable:
    'The file no longer has that version, and only its current one can be asked about. Read the file again.',
  keeps_changing: `The file kept changing while the language server worked. Ask again once it is still. ${TEXT_SEARCH}`
}
/** What the agent can put right itself. The others are limits, not failures. */
const MISTAKES: readonly Refusal[] = [
  'file_unavailable',
  'position_unavailable',
  'version_unavailable'
]

const PARTIAL: Record<Found['partial'][number], string> = {
  unresolved_imports: 'some imports couldn’t be resolved',
  configuration_errors: 'the project file has errors',
  outside_configuration: 'the file isn’t part of that project file or one it refers to',
  overlay_omitted: 'some earlier text was left out',
  unreadable_source: 'some files couldn’t be read',
  file_limit: 'the workspace has more files than are read',
  result_limit: 'there are more results than are shown'
}

const result = (text: string, details: unknown, isError = false): HarnessToolResult => ({
  text,
  details,
  isError
})

const counted = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`

const versionOf = (version: string): string => version.slice(0, VERSION_LENGTH)

function rangeText({ startLine, startColumn, endLine, endColumn }: Range): string {
  const end = endLine === startLine ? `${endColumn}` : `${endLine}:${endColumn}`
  return `${startLine}:${startColumn}-${end}`
}

/** What the answer covers, so that nothing found is never read as nothing there. */
function coverage({
  configuration,
  omitted,
  partial
}: Pick<Found, 'configuration' | 'omitted' | 'partial'>): string {
  return [
    configuration
      ? `Only code that ${configuration} covers was looked at.`
      : 'There is no project file, so all script files were read with default settings.',
    ...(partial.length > 0
      ? [`This is partial: ${partial.map((reason) => PARTIAL[reason]).join('; ')}.`]
      : []),
    ...(omitted > 0 ? [`${omitted} more left out.`] : [])
  ].join(' ')
}

function locationLines(locations: readonly Location[]): string[] {
  const files = new Map<string, string[]>()
  for (const found of locations) {
    const isSource = found.origin === 'source'
    const heading = isSource
      ? `${found.path} (version ${versionOf(found.version)})`
      : found.origin === 'dependency'
        ? `In the package ${found.package}, whose files aren’t shown`
        : 'In the standard library'
    const line = isSource
      ? `  ${rangeText(found.range)}${found.name ? ` ${found.name}` : ''}${found.definition ? ' (definition)' : ''}`
      : `  ${found.name ?? 'unnamed'}`
    files.set(heading, [...(files.get(heading) ?? []), line])
  }
  return [...files].flatMap(([heading, lines]) => [heading, ...lines])
}

const NOUNS: Record<Exclude<Question['kind'], 'symbol'>, string> = {
  definition: 'definition',
  references: 'reference',
  implementations: 'implementation'
}

export function navigationResult(kind: Question['kind'], answer: Answer): HarnessToolResult {
  if (answer.status === 'unavailable') {
    return result(REFUSED[answer.reason], answer, MISTAKES.includes(answer.reason))
  }
  const { path, version, position, symbol, locations } = answer
  const at = `${path}:${position.line}:${position.column} (version ${versionOf(version)})`
  if (kind === 'symbol') {
    return result(
      symbol
        ? [symbol.signature, symbol.documentation, `At ${at}. ${coverage(answer)}`]
            .filter(Boolean)
            .join('\n\n')
        : `Nothing with a name is at ${at}.`,
      answer
    )
  }
  const noun = NOUNS[kind]
  return result(
    [
      `${locations.length === 0 ? `No ${noun}` : counted(locations.length, noun)} for ${at}. ${coverage(answer)}`,
      ...locationLines(locations),
      ...(locations.length === 0 ? ['Search the text with grep to be sure.'] : [])
    ].join('\n'),
    answer
  )
}

const diagnosticLines = (found: readonly Diagnostic[]): string[] =>
  found.map(
    ({ severity, code, message, range }) =>
      `  ${rangeText(range)} ${severity} TS${code}: ${message.replaceAll('\n', '\n    ')}`
  )

const AS_FAR_AS_KNOWN = ', as far as Quirky can tell'

function olderHeading({
  compared,
  partial
}: Pick<Extract<CheckedFile, { status: 'ok' }>, 'compared' | 'partial'>): string {
  switch (compared) {
    case 'fully':
      return 'Not from your edit or write calls'
    case 'partly':
      return `Not from your edit or write calls${AS_FAR_AS_KNOWN}. A shell command or an edit it didn’t see may have caused some`
    case 'none':
      return partial.includes('outside_configuration')
        ? 'Found with settings that may not be meant for this file, so some may not be real'
        : 'Found, with no earlier text to compare with'
  }
}

function fileLines(file: CheckedFile): string[] {
  if (file.status === 'unavailable') {
    return [`${file.path}: not checked. ${REFUSED[file.reason]}`]
  }
  const { introduced, existing, compared } = file
  const isClean = introduced.length + existing.length + file.omitted === 0
  return [
    `${file.path} (version ${versionOf(file.version)}): ${isClean ? 'no problems. ' : ''}${coverage(file)}`,
    ...(introduced.length > 0
      ? [
          `New since your edits${compared === 'partly' ? AS_FAR_AS_KNOWN : ''}:`,
          ...diagnosticLines(introduced)
        ]
      : []),
    ...(existing.length > 0 ? [`${olderHeading(file)}:`, ...diagnosticLines(existing)] : [])
  ]
}

export function checkResult(check: Requests['check']['result']): HarnessToolResult {
  const { files, unchecked } = check
  if (files.length === 0) {
    return result(
      'No TypeScript or JavaScript file here still has an edit you made in this chat. Name the files to check in paths.',
      check
    )
  }
  return result(
    [
      ...files.flatMap(fileLines),
      ...(unchecked > 0
        ? [`${counted(unchecked, 'more edited file')} not checked: name them in paths.`]
        : []),
      'Files that aren’t named here were not checked, though an edit can break them too.'
    ].join('\n'),
    check
  )
}

/** One line for the person; null when there is nothing to warn about. */
export function newErrorsLine({ files }: Requests['check']['result']): string | null {
  const errors = files.flatMap((file) =>
    file.status === 'ok'
      ? file.introduced
          .filter(({ severity }) => severity === 'error')
          .map(({ range }) => `${file.path}:${range.startLine}`)
      : []
  )
  return errors.length > 0
    ? `${counted(errors.length, 'new error')} since the agent’s edits · ${errors[0]}`
    : null
}

/** Quirky itself gave no answer. */
export function unreachableResult(error: unknown): HarnessToolResult {
  const code = error instanceof HarnessBridgeError ? error.code : 'failed'
  return result(
    code === 'module-off'
      ? `Code navigation was turned off in this chat. ${TEXT_SEARCH}`
      : `Quirky could not be asked (${code}). ${TEXT_SEARCH}`,
    { status: 'unreachable', code }
  )
}
