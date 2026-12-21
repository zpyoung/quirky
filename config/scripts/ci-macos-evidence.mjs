import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const SCHEMA = 1
const MAX_AGE_MS = 24 * 60 * 60 * 1000
const COMMAND_LIMITS = { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 }

const SHA = /^[0-9a-f]{40}$/
const DIGEST = /^[0-9a-f]{64}$/
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/
const TREE_RECORD = /^(\d{6}) (?:blob|commit) [0-9a-f]{40}\t(.+)$/s
const DOC_PATH = /^docs\/.*\.md$/s

const TOOLS = {
  macosVersion: ['sw_vers', ['-productVersion'], /^\d+(\.\d+)+$/],
  macosBuild: ['sw_vers', ['-buildVersion'], /^\d+[A-Z]\d+[a-z]?$/],
  xcode: ['xcodebuild', ['-version'], /^Xcode \d+(\.\d+)*\nBuild version \w+$/],
  swift: ['swift', ['--version'], /Swift version \d+\.\d+/],
  node: ['node', ['--version'], /^v\d+\.\d+\.\d+\S*$/],
  pnpm: ['pnpm', ['--version'], /^\d+\.\d+\.\d+\S*$/]
}
const RUNNER_VARIABLES = {
  imageOs: ['ImageOS', /^[\w.-]+$/],
  imageVersion: ['ImageVersion', /^[\w.-]+$/],
  arch: ['RUNNER_ARCH', /^(ARM64|X64)$/]
}
const IDENTITY_KEYS = [...Object.keys(TOOLS), ...Object.keys(RUNNER_VARIABLES)]

const isText = (value) => typeof value === 'string' && value !== ''
const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0

function check(condition) {
  if (!condition) {
    throw new Error('Rejected evidence input')
  }
}

/**
 * Digests the runner identity and every tracked entry of a `git ls-tree -r -z HEAD` listing, except
 * regular Markdown files under `docs/`. Equal digests mean equal inputs, whatever the commit.
 * Throws on a malformed or empty listing or an incomplete identity.
 */
export function evidenceDigest(tree, identity) {
  // latin1 maps bytes one to one, so non-UTF-8 paths stay distinct
  const records = tree.toString('latin1').split('\0')
  check(records.pop() === '' && records.length > 0)
  const values = IDENTITY_KEYS.map((key) => identity?.[key])
  check(values.every(isText))
  const hash = createHash('sha256').update(JSON.stringify([SCHEMA, ...values]))
  for (const record of records) {
    const match = TREE_RECORD.exec(record)
    check(match)
    const [, mode, path] = match
    if (mode !== '100644' || !DOC_PATH.test(path)) {
      hash.update(`\0${record}`, 'latin1')
    }
  }
  return hash.digest('hex')
}

function runIn(cwd) {
  const options = { ...COMMAND_LIMITS, cwd, encoding: 'buffer' }
  return async (command, args) => (await promisify(execFile)(command, args, options)).stdout
}

async function readIdentity(run, env) {
  const tools = await Promise.all(
    Object.entries(TOOLS).map(async ([key, [command, args, pattern]]) => [
      key,
      (await run(command, args)).toString('utf8').trim(),
      pattern
    ])
  )
  const runner = Object.entries(RUNNER_VARIABLES).map(([key, [name, pattern]]) => [
    key,
    env[name] ?? '',
    pattern
  ])
  const entries = [...tools, ...runner]
  check(entries.every(([, value, pattern]) => pattern.test(value)))
  return Object.fromEntries(entries.map(([key, value]) => [key, value]))
}

function describeRun({ context, job, jobName, env }) {
  check(context.eventName === 'pull_request' && context.repo.owner && context.repo.repo)
  const pull = context.payload.pull_request
  const described = {
    repository: `${context.repo.owner}/${context.repo.repo}`,
    pr: pull?.number,
    workflow: context.workflow,
    job,
    jobName,
    runId: context.runId,
    attempt: Number(env.GITHUB_RUN_ATTEMPT),
    headSha: pull?.head?.sha,
    testedSha: context.sha
  }
  check([described.pr, described.runId, described.attempt].every(isPositiveInteger))
  check([described.workflow, job, jobName].every(isText))
  check(SHA.test(described.headSha) && SHA.test(described.testedSha))
  return described
}

function isEarlierRun(prior, runId, now) {
  const age = now - Date.parse(prior.completedAt)
  return (
    [prior.artifactId, prior.runId, prior.attempt].every(isPositiveInteger) &&
    prior.runId < runId &&
    SHA.test(prior.headSha) &&
    ISO_TIME.test(prior.completedAt) &&
    age >= 0 &&
    age <= MAX_AGE_MS
  )
}

function isProofFrom(previous, prior, current) {
  return (
    previous?.schema === SCHEMA &&
    previous.executed === true &&
    ['repository', 'pr', 'workflow', 'job', 'jobName'].every(
      (key) => previous[key] === current[key]
    ) &&
    previous.runId === prior.runId &&
    previous.attempt === prior.attempt &&
    previous.headSha === prior.headSha &&
    SHA.test(previous.testedSha) &&
    DIGEST.test(previous.digest) &&
    IDENTITY_KEYS.every((key) => isText(previous.identity?.[key]))
  )
}

/**
 * Records this job's inputs in `dir/evidence.json` and reports, for diagnostics only, whether they
 * match the previous successful run. The caller always runs the tests and keeps the file only if
 * they pass. Never throws: anything uncertain yields `candidate: false` with a reason.
 */
export async function measure({
  context,
  core,
  job,
  jobName,
  dir,
  prior,
  priorPath,
  env = process.env,
  now = Date.now(),
  run = runIn(env.GITHUB_WORKSPACE)
}) {
  const evidence = {
    schema: SCHEMA,
    createdAt: new Date(now).toISOString(),
    executed: true,
    candidate: false,
    reason: ''
  }
  try {
    evidence.reason = 'unsupported run context'
    Object.assign(evidence, describeRun({ context, job, jobName, env }))
    evidence.reason = 'unreadable runner identity'
    evidence.identity = await readIdentity(run, env)
    evidence.reason = 'checkout does not match the event commit'
    const head = await run('git', ['rev-parse', 'HEAD'])
    check(head.toString('utf8').trim() === evidence.testedSha)
    evidence.reason = 'unreadable tracked tree'
    const tree = await run('git', ['ls-tree', '-r', '-z', 'HEAD'])
    evidence.digest = evidenceDigest(tree, evidence.identity)
    evidence.reason = 'no previous run'
    if (prior) {
      evidence.reason = 'unusable previous run'
      check(isEarlierRun(prior, evidence.runId, now))
      evidence.priorRunId = prior.runId
      evidence.priorAttempt = prior.attempt
      evidence.reason = 'unreadable previous evidence'
      const previous = JSON.parse(await readFile(priorPath, 'utf8'))
      evidence.reason = 'untrusted previous evidence'
      check(isProofFrom(previous, prior, evidence))
      evidence.candidate =
        previous.digest === evidence.digest &&
        IDENTITY_KEYS.every((key) => previous.identity[key] === evidence.identity[key])
      evidence.reason = evidence.candidate ? 'inputs unchanged' : 'inputs changed'
    }
  } catch {
    // reason already names the failing step
  }
  try {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'evidence.json'), `${JSON.stringify(evidence)}\n`)
  } catch {
    evidence.candidate = false
    evidence.reason = 'evidence not written'
  }
  const lines = [
    `Shadow macOS evidence: candidate=${evidence.candidate} (${evidence.reason}). Tests always run.`
  ]
  if (evidence.digest) {
    lines.push(`- ${evidence.candidate ? 'Matched digest' : 'Digest'}: ${evidence.digest}`)
  }
  if (evidence.priorRunId) {
    lines.push(`- Previous run: ${evidence.priorRunId}, attempt ${evidence.priorAttempt}`)
  }
  try {
    await core.summary.addRaw(`${lines.join('\n')}\n`).write()
  } catch {
    // diagnostics must not fail the job
  }
  return evidence
}
