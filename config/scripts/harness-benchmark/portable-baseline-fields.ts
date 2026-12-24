import { sanitizeCrashReportString } from '../../../src/shared/crash-report-redaction.ts'

export type FieldAllowlist = { readonly [field: string]: true | FieldAllowlist }

const BUDGET = { timeoutMs: true, maxCostMicros: true, maxFollowUps: true } as const

const VERDICT = {
  verified: true,
  acceptancePassed: true,
  acceptanceExpected: true,
  regressionPassed: true,
  regressionExpected: true,
  unexpectedChanges: true,
  changedFiles: true
} as const

/** Everything a baseline may hold about the corpus and the run. */
export const PORTABLE_RUN_FIELDS = {
  corpus: {
    corpusId: true,
    corpusVersion: true,
    corpusDigest: true,
    tasks: {
      taskId: true,
      kind: true,
      revision: true,
      snapshotDigest: true,
      taskDigest: true,
      allowedTools: true,
      budget: BUDGET,
      mayChange: true,
      expectedTests: { public: true, acceptance: true, regression: true },
      dataAccess: { workspace: true, outsideWorkspace: true, network: true, secrets: true }
    }
  },
  run: { runId: true, seed: true, repetitions: true, live: true, maxCostMicros: true },
  armIds: true
} as const satisfies FieldAllowlist

/** An adapter's new setting stays out until somebody has decided here that it may be shared. */
export const PORTABLE_CONFIGURATION_FIELDS = {
  evidence: true,
  harness: true,
  adapterVersion: true,
  harnessVersion: true,
  engineVersion: true,
  binarySha256: true,
  platform: true,
  extensionSet: true,
  model: true,
  effort: true,
  tools: true,
  settings: {
    contextFiles: true,
    skills: true,
    promptTemplates: true,
    projectFiles: true,
    scriptedReplies: true,
    permissionMode: true,
    restricted: true,
    userSettings: true,
    ownSandbox: true,
    webSearch: true,
    delegation: true,
    costLimit: true
  },
  confinement: true,
  costAssumptions: {
    source: true,
    microsPerMillionInput: true,
    microsPerMillionCachedInput: true,
    microsPerMillionOutput: true
  }
} as const satisfies FieldAllowlist

export const PORTABLE_RECORD_FIELDS = {
  recordId: true,
  recordDigest: true,
  armId: true,
  configurationDigest: true,
  taskId: true,
  snapshotDigest: true,
  repetition: true,
  status: true,
  reason: true,
  firstPass: VERDICT,
  final: VERDICT,
  interventions: { followUps: true, humanRequests: true },
  effectiveBudget: BUDGET,
  modelsServed: true,
  usage: { input: true, output: true, cacheRead: true, cacheWrite: true },
  cost: { currency: true, micros: true, quality: true },
  observation: { startedAt: true, elapsedMs: true }
} as const satisfies FieldAllowlist

/** The fields of `value` that the allowlist does not name. Lists are looked through. */
export function fieldsOutsideAllowlist(
  value: unknown,
  allowed: true | FieldAllowlist,
  path = ''
): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry: unknown) => fieldsOutsideAllowlist(entry, allowed, path))
  }
  if (value === null) {
    return []
  }
  if (typeof value !== 'object') {
    return allowed === true ? [] : [path]
  }
  if (allowed === true) {
    return [path]
  }
  return Object.entries<unknown>({ ...value }).flatMap(([name, entry]) => {
    const field = path ? `${path}.${name}` : name
    const allowedEntry = Object.hasOwn(allowed, name) ? allowed[name] : undefined
    return allowedEntry === undefined ? [field] : fieldsOutsideAllowlist(entry, allowedEntry, field)
  })
}

// The records' names cannot start with a slash, so a copied path has lost its first one
const PERSONAL_FOLDER = /(?:^|[/:@])(?:Users|home|root|private|tmp|Volumes|var\/folders)\//i
const EMAIL_ADDRESS = /[\w.+-]@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/i

/** Whether text looks like a secret, an email address or a path on somebody's machine. */
const isPersonalOrSecret = (text: string): boolean =>
  PERSONAL_FOLDER.test(text) ||
  EMAIL_ADDRESS.test(text) ||
  sanitizeCrashReportString(text, Infinity) !== text

/** Every text in `value`, wherever it is. */
function textsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  return value !== null && typeof value === 'object'
    ? Object.values<unknown>({ ...value }).flatMap(textsIn)
    : []
}

export const holdsPersonalOrSecretText = (value: unknown): boolean =>
  textsIn(value).some(isPersonalOrSecret)
