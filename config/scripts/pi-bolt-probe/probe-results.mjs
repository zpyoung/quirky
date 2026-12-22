import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import path from 'node:path'

/** Every check a complete run reports, in run order. */
export const CHECK_IDS = [
  'versions',
  'extension-loading',
  'save-before-edit',
  'block-edit',
  'broken-extension',
  'trim-output',
  'branch-back',
  'close-and-reopen',
  'change-request',
  'claude-5-6-model',
  'context-clearing',
  'signed-compaction'
]

const OUTCOME_FIELDS = {
  works: [],
  'does-not-work': ['expected', 'actual'],
  'could-not-check': ['reason']
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g

const TOKENS = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,
  /\bBearer\s+(?=[\w.~+/=-]*\d)[\w.~+/=-]{16,}/gi,
  // long unbroken runs only, so hyphenated beta and edit names stay allowed
  /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{32,}/g,
  /(?<![\w-])(?=[\w-]*[a-z])(?=[\w-]*[A-Z])(?=[\w-]*\d)[\w-]{40,}/g
]

const ABSOLUTE_PATH = /(?<![\w<.])~?\/[^\s'"`<>(),:;]+/g

function escapeForPattern(text) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Removes paths, account details and tokens from text the probe did not write itself. */
export function redactText(text, { homeDir = homedir(), userName = userInfo().username } = {}) {
  let redacted = TOKENS.reduce((value, pattern) => value.replaceAll(pattern, '<token>'), text)
  redacted = redacted.replaceAll(EMAIL, '<email>')
  if (homeDir.length > 1) {
    redacted = redacted.replaceAll(homeDir, '~')
  }
  redacted = redacted.replaceAll(ABSOLUTE_PATH, '<path>')
  return userName
    ? redacted.replaceAll(new RegExp(escapeForPattern(userName), 'gi'), '<user>')
    : redacted
}

function unsafeKind(value, { homeDir, userName }) {
  if (homeDir.length > 1 && value.includes(homeDir)) {
    return 'the home directory'
  }
  if (userName && value.toLowerCase().includes(userName.toLowerCase())) {
    return 'the user name'
  }
  // search, unlike test, ignores where a global pattern last stopped
  if (value.search(EMAIL) !== -1) {
    return 'an email address'
  }
  return TOKENS.some((pattern) => value.search(pattern) !== -1) ? 'a token-like string' : null
}

/** Builds the saved shape, dropping any field that does not belong to a check's status. */
export function buildResults({ piBoltVersion, piVersion, checks }) {
  return {
    formatVersion: 1,
    piBoltVersion,
    piVersion,
    checks: checks
      .toSorted((a, b) => CHECK_IDS.indexOf(a.id) - CHECK_IDS.indexOf(b.id))
      .map((check) =>
        Object.fromEntries(
          ['id', 'title', 'model', 'status', ...OUTCOME_FIELDS[check.status]].map((field) => [
            field,
            check[field]
          ])
        )
      )
  }
}

export function missingCheckIds(results) {
  return CHECK_IDS.filter((id) => !results.checks.some((check) => check.id === id))
}

export function allChecksWork(results) {
  return (
    missingCheckIds(results).length === 0 &&
    results.checks.every((check) => check.status === 'works')
  )
}

function summaryLines(check) {
  if (check.status === 'works') {
    return [`✓ ${check.title}: works`]
  }
  if (check.status === 'does-not-work') {
    return [
      `✗ ${check.title}: doesn't work`,
      `    expected: ${check.expected}`,
      `    got: ${check.actual}`
    ]
  }
  return [`? ${check.title}: couldn't check`, `    reason: ${check.reason}`]
}

export function formatSummary(results) {
  const count = (status) => results.checks.filter((check) => check.status === status).length
  const missing = missingCheckIds(results)
  return [
    `Pi-Bolt ${results.piBoltVersion}, Pi ${results.piVersion}`,
    '',
    ...results.checks.flatMap(summaryLines),
    '',
    `${count('works')} work, ${count('does-not-work')} don't work, ${count('could-not-check')} couldn't be checked`,
    ...(missing.length > 0 ? [`No result for: ${missing.join(', ')}`] : [])
  ].join('\n')
}

/**
 * Writes `<directory>/<pi-bolt version>.json` and returns its path.
 * Throws without writing when any value holds a home path, account detail or token.
 */
export function saveResults(
  results,
  { directory, homeDir = homedir(), userName = userInfo().username }
) {
  const { checks, ...header } = results
  const entries = [
    ...Object.entries(header),
    ...checks.flatMap((check) =>
      Object.entries(check).map(([field, value]) => [`${check.id} ${field}`, value])
    )
  ]
  const refused = entries.flatMap(([label, value]) => {
    const kind = typeof value === 'string' ? unsafeKind(value, { homeDir, userName }) : null
    return kind ? [`${label} contains ${kind}`] : []
  })
  if (refused.length > 0) {
    throw new Error(`Results not saved: ${refused.join('; ')}`)
  }
  mkdirSync(directory, { recursive: true })
  const file = path.join(directory, `${results.piBoltVersion}.json`)
  // beside the target, because a rename is only atomic within one volume
  const temporary = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(results, null, 2)}\n`)
    renameSync(temporary, file)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
  return file
}
