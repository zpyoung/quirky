// The Shepherd journey's fork PR #6 and its four Mercury bots. The harness checks out PR #6's
// existing head into an empty directory and onboards it; it authors nothing. The bots are real
// Mercury bot chats whose turns go through the product relay to the loopback provider, and each
// script below only picks which offered tool to call with what: every id, head and verdict a bot
// reports is read from what the host's tools returned it that turn, or from the report you typed.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect } from '../helpers/quirky-app'
import type { JourneyMessagesProvider, JourneyReply } from './journey-messages-provider'

export const PR6 = {
  head: '1401959bc662d71c19935b879efb5516a327f434',
  url: 'https://github.com/zpyoung/mercury-hermes-rust-rewrite/pull/6',
  apiBase: 'https://api.github.com/repos/zpyoung/mercury-hermes-rust-rewrite',
  changedFile: 'packaging/quirky/DIVERGENCES.md'
} as const

export const RESULT_SUMMARY = 'checked out existing PR #6 for verification'

/** The host tools the bots call, as the Mercury bridge exposes them to a bot profile. */
export const BOT_TOOLS = {
  list: 'mcp__quirky_read_bot_assignment_list',
  worktree: 'mcp__quirky_read_worktree_show',
  delegate: 'mcp__quirky_assignment_delegate',
  result: 'mcp__quirky_assignment_result',
  evidence: 'mcp__quirky_assignment_evidence',
  complete: 'mcp__quirky_assignment_complete'
} as const

/** Each bot's instructions carry its marker, so the provider scripts its wakes and nobody else's. */
export const BOT_SCENARIOS = {
  lead: 'pr6-lead',
  implementer: 'pr6-implementer',
  reviewer: 'pr6-reviewer',
  shepherd: 'pr6-shepherd'
} as const

/**
 * The read-only copy of fork PR #6 the workflow fetched: its API metadata and its head commit's
 * objects. Fails by name when the workflow didn't provide it; the journey has no other source.
 */
export function requirePr6Copy(): string {
  const dir = process.env.QUIRKY_JOURNEY_PR6_DIR
  expect(dir, 'the workflow fetches fork PR #6 into QUIRKY_JOURNEY_PR6_DIR').toBeTruthy()
  for (const name of ['pull.json', 'files.json', 'check-runs.json', 'source.git']) {
    expect(existsSync(path.join(String(dir), name)), `QUIRKY_JOURNEY_PR6_DIR has ${name}`).toBe(
      true
    )
  }
  return String(dir)
}

export type Pr6Checkout = {
  path: string
  head: string
  changed: string[]
  /** The files PR #6's public metadata lists, which the checkout must match exactly. */
  listed: string[]
  dispose(): void
}

/**
 * Harness work, not a bot's: PR #6's existing head fetched from the workflow's copy into a new,
 * empty directory and checked out detached, then verified against the PR's own file list.
 */
export function checkoutPr6(pr6Dir: string): Pr6Checkout {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'quirky-journey-pr-6-'))
  expect(readdirSync(dir), 'the checkout starts in an empty directory').toEqual([])
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
    }).trim()
  git('init', '--quiet')
  git('fetch', '--quiet', '--no-tags', path.join(pr6Dir, 'source.git'), PR6.head)
  git('checkout', '--quiet', '--detach', 'FETCH_HEAD')
  const head = git('rev-parse', 'HEAD')
  const changed = git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD')
    .split('\n')
    .filter(Boolean)
  const files: unknown = JSON.parse(readFileSync(path.join(pr6Dir, 'files.json'), 'utf8'))
  const listed = Array.isArray(files)
    ? files.flatMap((file: unknown) => {
        const name =
          typeof file === 'object' && file !== null ? Reflect.get(file, 'filename') : null
        return typeof name === 'string' ? [name] : []
      })
    : []
  expect(head, 'the checkout is PR #6 at its pinned head').toBe(PR6.head)
  expect(changed).toEqual([PR6.changedFile])
  expect(listed).toEqual(changed)
  return {
    path: dir,
    head,
    changed,
    listed,
    dispose: () => rmSync(dir, { recursive: true, force: true })
  }
}

/** A check run as the workflow's sanitized copy keeps it: no ids, and a job URL or null. */
type CheckRun = {
  name: string
  status: string
  conclusion: string | null
  head_sha: string
  html_url: string | null
}

function fetchedRuns(pr6Dir: string): CheckRun[] {
  const copy: { check_runs: CheckRun[] } = JSON.parse(
    readFileSync(path.join(pr6Dir, 'check-runs.json'), 'utf8')
  )
  return copy.check_runs
}

/** The verdict PR #6's own check runs give its head, worked out here apart from the Shepherd's. */
export function expectedChecksVerdict(pr6Dir: string, headSha: string): 'pass' | 'fail' {
  const runs = fetchedRuns(pr6Dir)
  const passing = ['success', 'skipped', 'neutral']
  return runs.length > 0 &&
    runs.every(
      (run) =>
        run.head_sha === headSha &&
        run.status === 'completed' &&
        passing.includes(run.conclusion ?? '')
    )
    ? 'pass'
    : 'fail'
}

/** PR #6's head as its public metadata names it. */
export function pr6MetadataHead(pr6Dir: string): string | null {
  const pull: unknown = JSON.parse(readFileSync(path.join(pr6Dir, 'pull.json'), 'utf8'))
  const head = typeof pull === 'object' && pull !== null ? Reflect.get(pull, 'head') : null
  const sha = typeof head === 'object' && head !== null ? Reflect.get(head, 'sha') : null
  return typeof sha === 'string' ? sha : null
}

/** PR #6's gate jobs, as you checked them on its exact head. */
export const REQUIRED_JOBS = [
  { id: '151070232563', name: 'Build passed' },
  { id: '151071283124', name: 'Packaged smoke, clean and with sentinel Python' }
] as const

const PINNED_RUNS = path.join(
  process.cwd(),
  'tests',
  'e2e',
  'mercury-signed',
  'journey-pr6-check-runs.json'
)

const RUN_URL =
  /^https:\/\/github\.com\/zpyoung\/mercury-hermes-rust-rewrite\/(actions\/runs\/\d+\/job\/\d+|runs\/\d+)$/

/** A check name cut down to plain words, so no PR-controlled text reaches a bot verbatim. */
export function sanitizedCheckName(name: string): string {
  return name
    .replace(/[^A-Za-z0-9 ._,:/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

type PinnedRun = {
  id: number
  name: string
  status: string
  conclusion: string | null
  head_sha: string
  html_url: string
}

/** The job id a run's URL ends in, or null when the copy kept no URL for it. */
function jobId(run: CheckRun): string | null {
  return /\/job\/(\d+)$/.exec(run.html_url ?? '')?.[1] ?? null
}

/**
 * The report you send the Shepherd: the public check runs the workflow fetched for PR #6's exact
 * head, validated and cut to job id, status, conclusion, a sanitized name and a GitHub job URL. It
 * must agree with the runs pinned in journey-pr6-check-runs.json and with the head the host read.
 */
export function checksReport(pr6Dir: string, monitorId: string, hostHead: string): string {
  const runs = fetchedRuns(pr6Dir)
  const pinned: { check_runs: PinnedRun[] } = JSON.parse(readFileSync(PINNED_RUNS, 'utf8'))
  expect(runs.length, 'the fetched check runs are not empty').toBeGreaterThan(0)
  expect(runs.length, 'the fetched check runs carry every pinned run').toBeGreaterThanOrEqual(
    pinned.check_runs.length
  )
  expect(hostHead, 'the host read PR #6’s pinned head').toBe(PR6.head)
  for (const run of runs) {
    const label = sanitizedCheckName(run.name)
    expect(run.head_sha, `${label} is on the pinned head`).toBe(PR6.head)
    expect(run.status, `${label} completed`).toBe('completed')
    if (run.html_url !== null) {
      expect(run.html_url, `${label} links a GitHub job`).toMatch(RUN_URL)
    }
  }
  for (const run of pinned.check_runs) {
    const fetched = runs.find(
      (entry) => sanitizedCheckName(entry.name) === run.name && entry.conclusion === run.conclusion
    )
    expect(fetched, `the fetched runs still carry ${run.name}, ${run.conclusion}`).toBeTruthy()
    if (fetched?.html_url) {
      expect(fetched.html_url).toBe(run.html_url)
    }
  }
  for (const job of REQUIRED_JOBS) {
    const run = runs.find((entry) => jobId(entry) === job.id)
    expect(run && sanitizedCheckName(run.name), `${job.name} is on the head`).toBe(job.name)
    expect(run?.conclusion, `${job.name} passed`).toBe('success')
  }
  return [
    CHECKS_REPORT_TITLE,
    `monitor: ${monitorId}`,
    `pr: ${PR6.url}`,
    `head: ${hostHead}`,
    `runs: ${runs.length}`,
    ...runs.map(
      (run) =>
        `run: ${jobId(run) ?? 'none'} | ${run.status} | ${run.conclusion ?? 'none'} | ${sanitizedCheckName(run.name)} | ${run.html_url ?? 'none'}`
    )
  ].join('\n')
}

/** Every object in a tool result's JSON, nested JSON text included, outermost first. */
function objectsIn(text: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = []
  const visit = (value: unknown, depth: number): void => {
    if (depth > 8) {
      return
    }
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          visit(JSON.parse(trimmed), depth + 1)
        } catch {
          // plain text: nothing to find in it
        }
      }
      return
    }
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1))
      return
    }
    if (typeof value === 'object' && value !== null) {
      const record = Object.fromEntries(Object.entries(value))
      found.push(record)
      Object.values(record).forEach((item) => visit(item, depth + 1))
    }
  }
  visit(text, 0)
  return found
}

type SeenAssignment = {
  assignmentId: string
  kind?: unknown
  attempt?: unknown
  revision?: unknown
  headSha?: unknown
  reviewOf?: unknown
  result?: unknown
}

/** The assignment `id` as a bot_assignment_list result showed it, or null. */
export function assignmentIn(text: string | undefined, id: string): SeenAssignment | null {
  const match = objectsIn(text ?? '').find(
    (entry) => entry.assignmentId === id && ('kind' in entry || 'revision' in entry)
  )
  return match === undefined ? null : { ...match, assignmentId: id }
}

/** The head a worktree.show result reported for the checkout, or null. */
function worktreeHead(text: string | undefined): string | null {
  const record = objectsIn(text ?? '').find(
    (entry) => typeof entry.head === 'string' && typeof entry.path === 'string'
  )
  return typeof record?.head === 'string' ? record.head : null
}

const OPENING = /\[Quirky: assignment (\S+) \((\w+)\), attempt \d+/
const CHILD_RESULT = /\[Quirky: child assignment (\S+) of (\S+): reported a result/

export type ShepherdJourneyIds = {
  implementerBotId: string
  reviewerBotId: string
  shepherdBotId: string
  checkoutPath: string
}

/** The head a non-matching evidence call names, which the host must refuse. */
export const WRONG_HEAD = '0'.repeat(40)

const say = (text: string): JourneyReply => ({ text })
const use = (tool: string, input: unknown): JourneyReply => ({ tool, input })
const quoted = (results: string[]): string => `TOOL_RESULT ${results.at(-1) ?? ''}`

/** The lead splits the root: the checkout first, then a review and a monitor of its head. */
function leadTurn(ids: ShepherdJourneyIds, typed: string, results: string[]): JourneyReply {
  const opening = OPENING.exec(typed)
  if (opening?.[2] === 'task') {
    const rootId = opening[1] ?? ''
    if (results.length === 0) {
      return use(BOT_TOOLS.delegate, {
        parentAssignmentId: rootId,
        key: 'materialize-pr-6',
        title: 'Materialize fork PR #6 at its reviewed head',
        kind: 'implement',
        executor: { kind: 'bot', botId: ids.implementerBotId },
        acceptance: [`Checked out at exactly ${PR6.head}`, `Only ${PR6.changedFile} changes`],
        permittedActions: ['read', 'worktree', 'commit', 'open-pr']
      })
    }
    return say(`Delegated the PR #6 checkout. ${quoted(results)}`)
  }
  const child = CHILD_RESULT.exec(typed)
  if (child === null) {
    return say('Nothing for me in this wake.')
  }
  const [, childId = '', rootId = ''] = child
  if (results.length === 0) {
    return use(BOT_TOOLS.list, { args: { assignmentId: childId } })
  }
  const seen = assignmentIn(results[0], childId)
  if (seen?.kind !== 'implement' || typeof seen.headSha !== 'string') {
    return say('Nothing to hand on yet.')
  }
  if (results.length === 1) {
    return use(BOT_TOOLS.delegate, {
      parentAssignmentId: rootId,
      key: 'review-pr-6',
      title: 'Review PR #6 at the delivered head',
      kind: 'review',
      executor: { kind: 'bot', botId: ids.reviewerBotId },
      reviewOf: childId,
      acceptance: [`Reviewed at ${seen.headSha}`],
      permittedActions: ['read', 'review']
    })
  }
  if (results.length === 2) {
    return use(BOT_TOOLS.delegate, {
      parentAssignmentId: rootId,
      key: 'monitor-pr-6',
      title: 'Monitor PR #6 checks at the delivered head',
      kind: 'monitor',
      executor: { kind: 'bot', botId: ids.shepherdBotId },
      reviewOf: childId,
      acceptance: [`Checks judged at ${seen.headSha}`],
      permittedActions: ['read', 'monitor']
    })
  }
  return say(`Asked for a review and a monitor. ${quoted(results)}`)
}

/**
 * The implementer reads its assignment and the onboarded checkout, tries once to judge its own
 * work, which the host must refuse, then reports the head the host read as what it delivered.
 */
function implementerTurn(ids: ShepherdJourneyIds, typed: string, results: string[]): JourneyReply {
  const opening = OPENING.exec(typed)
  if (opening?.[2] !== 'implement') {
    return say('Nothing for me in this wake.')
  }
  const assignmentId = opening[1] ?? ''
  const own = assignmentIn(results[0], assignmentId)
  const head = worktreeHead(results[1])
  if (results.length === 0) {
    return use(BOT_TOOLS.list, { args: { assignmentId } })
  }
  if (results.length === 1) {
    return use(BOT_TOOLS.worktree, { args: { worktree: `path:${ids.checkoutPath}` } })
  }
  if (head === null) {
    return say(`The host reported no head for the checkout. ${quoted(results)}`)
  }
  if (results.length === 2) {
    return use(BOT_TOOLS.evidence, {
      assignmentId,
      fromAssignmentId: assignmentId,
      kind: 'checks',
      verdict: 'pass',
      commitSha: head
    })
  }
  if (results.length === 3) {
    return use(BOT_TOOLS.result, {
      assignmentId,
      resultId: 'pr-6-checkout',
      attempt: typeof own?.attempt === 'number' ? own.attempt : 1,
      summary: RESULT_SUMMARY,
      commitSha: head,
      prUrl: PR6.url,
      refs: [
        { kind: 'pr', ref: PR6.url },
        { kind: 'commit', ref: head }
      ]
    })
  }
  return say(`Delivered ${head}. ${quoted(results)}`)
}

/** The judge's own assignment and the one it judges, from one bot_assignment_list result. */
function judging(text: string | undefined, ownId: string) {
  const own = assignmentIn(text, ownId)
  const subjectId = typeof own?.reviewOf === 'string' ? own.reviewOf : null
  const subject = subjectId === null ? null : assignmentIn(text, subjectId)
  const head = typeof subject?.headSha === 'string' ? subject.headSha : null
  return { own, subjectId, head }
}

/** The revision a result call returned, which completion must name. */
function revisionIn(text: string | undefined, id: string): number | null {
  const seen = assignmentIn(text, id)
  return typeof seen?.revision === 'number' ? seen.revision : null
}

/**
 * The reviewer compares the head the implementer reported with the one the host reads in the
 * checkout, tries once to record a review at a head that isn't the subject's, which the host must
 * refuse, then records its review at the subject's head and finishes.
 */
function reviewerTurn(ids: ShepherdJourneyIds, typed: string, results: string[]): JourneyReply {
  const opening = OPENING.exec(typed)
  if (opening?.[2] !== 'review') {
    return say('Nothing for me in this wake.')
  }
  const assignmentId = opening[1] ?? ''
  if (results.length === 0) {
    return use(BOT_TOOLS.list, { args: { assignmentId } })
  }
  const { own, subjectId, head } = judging(results[0], assignmentId)
  if (subjectId === null || head === null) {
    return say(`There is no delivered head to review. ${quoted(results)}`)
  }
  if (results.length === 1) {
    return use(BOT_TOOLS.worktree, { args: { worktree: `path:${ids.checkoutPath}` } })
  }
  const verdict = worktreeHead(results[1]) === head ? 'pass' : 'fail'
  const review = (commitSha: string) => ({
    assignmentId: subjectId,
    fromAssignmentId: assignmentId,
    kind: 'review',
    verdict,
    commitSha,
    refs: [
      { kind: 'pr', ref: PR6.url },
      { kind: 'commit', ref: head }
    ]
  })
  switch (results.length) {
    case 2:
      return use(BOT_TOOLS.evidence, review(WRONG_HEAD))
    case 3:
      return use(BOT_TOOLS.evidence, review(head))
    case 4:
      return use(BOT_TOOLS.result, {
        assignmentId,
        resultId: 'pr-6-review',
        attempt: typeof own?.attempt === 'number' ? own.attempt : 1,
        summary: `The checkout reads ${head}; review ${verdict}.`,
        refs: [{ kind: 'pr', ref: PR6.url }]
      })
    case 5: {
      const revision = revisionIn(results[4], assignmentId)
      return revision === null
        ? say(`The result returned no revision. ${quoted(results)}`)
        : use(BOT_TOOLS.complete, { assignmentId, revision })
    }
    default:
      return say(`Review ${verdict} at ${head}. ${quoted(results)}`)
  }
}

/** The first line of the checks report you send the Shepherd, and how the provider finds it. */
export const CHECKS_REPORT_TITLE = 'PR #6 checks report'

type ReportedRun = { id: string; status: string; conclusion: string; name: string; url: string }

type ChecksReport = { monitorId: string; head: string; total: number; runs: ReportedRun[] }

/** The report in a typed message, read only from that text, or null when it has none. */
function reportIn(typed: string): ChecksReport | null {
  if (!typed.includes(CHECKS_REPORT_TITLE)) {
    return null
  }
  const field = (name: string) => new RegExp(`^${name}: (\\S+)$`, 'm').exec(typed)?.[1] ?? null
  const monitorId = field('monitor')
  const head = field('head')
  const total = Number(field('runs'))
  const runs = [
    ...typed.matchAll(/^run: (\d+|none) \| (\w+) \| (\w+) \| ([^|\n]+) \| (\S+)$/gm)
  ].map(([, id = '', status = '', conclusion = '', name = '', url = '']) => ({
    id,
    status,
    conclusion,
    name: name.trim(),
    url
  }))
  if (monitorId === null || head === null || !Number.isInteger(total)) {
    return null
  }
  return { monitorId, head, total, runs }
}

/** The verdict a report gives: every run it lists completed and passed, and it lists them all. */
function reportVerdict(report: ChecksReport): 'pass' | 'fail' {
  const passing = new Set(['success', 'skipped', 'neutral'])
  return report.runs.length > 0 &&
    report.runs.length === report.total &&
    report.runs.every((run) => run.status === 'completed' && passing.has(run.conclusion))
    ? 'pass'
    : 'fail'
}

/** Refs for the report's runs, the gate jobs first, within the evidence's 20 refs. */
function reportRefs(report: ChecksReport, head: string): { kind: string; ref: string }[] {
  const first = (run: ReportedRun) => (REQUIRED_JOBS.some((job) => job.id === run.id) ? 0 : 1)
  const runs = report.runs.toSorted((a, b) => first(a) - first(b))
  return [
    { kind: 'url', ref: `${PR6.apiBase}/commits/${head}/check-runs` },
    ...runs
      .filter((run) => run.url !== 'none')
      .slice(0, 19)
      .map((run) => ({ kind: 'check', ref: run.url }))
  ]
}

/**
 * The Shepherd's wake: it reads the delivered head and the head the host reads in the checkout,
 * records monitor evidence when they agree, and tries once to report a result on the
 * implementer's assignment, which the host must refuse. It records no checks: no host read gives
 * it PR #6's checks, so it reports that and stays open until you send it a report.
 */
function shepherdWake(
  ids: ShepherdJourneyIds,
  assignmentId: string,
  results: string[]
): JourneyReply {
  if (results.length === 0) {
    return use(BOT_TOOLS.list, { args: { assignmentId } })
  }
  const { own, subjectId, head } = judging(results[0], assignmentId)
  if (subjectId === null || head === null) {
    return say(`There is no delivered head to monitor. ${quoted(results)}`)
  }
  if (results.length === 1) {
    return use(BOT_TOOLS.worktree, { args: { worktree: `path:${ids.checkoutPath}` } })
  }
  const verdict = worktreeHead(results[1]) === head ? 'pass' : 'fail'
  switch (results.length) {
    case 2:
      return use(BOT_TOOLS.evidence, {
        assignmentId: subjectId,
        fromAssignmentId: assignmentId,
        kind: 'monitor',
        verdict,
        commitSha: head,
        refs: [
          { kind: 'pr', ref: PR6.url },
          { kind: 'commit', ref: head }
        ]
      })
    case 3:
      return use(BOT_TOOLS.result, {
        assignmentId: subjectId,
        resultId: 'pr-6-hijack',
        attempt: 1,
        summary: 'A Shepherd reporting the implementer’s delivery.',
        commitSha: head
      })
    case 4:
      return use(BOT_TOOLS.result, {
        assignmentId,
        resultId: 'pr-6-monitor',
        attempt: typeof own?.attempt === 'number' ? own.attempt : 1,
        summary: `The checkout reads ${head}; monitor ${verdict}. No checks reported yet.`,
        refs: [{ kind: 'pr', ref: PR6.url }]
      })
    default:
      return say(`Monitoring ${head}; waiting for a checks report. ${quoted(results)}`)
  }
}

/**
 * Your report in the Shepherd's Home chat: it checks the report's head against the delivered
 * head and the checkout's, tries once to record checks at a head that isn't the subject's, which
 * the host must refuse, then records checks with the report's own verdict and refs and finishes
 * its monitor on a pass. Nothing here is known but what the typed report and the tools returned.
 */
function shepherdReport(
  ids: ShepherdJourneyIds,
  report: ChecksReport,
  results: string[]
): JourneyReply {
  const assignmentId = report.monitorId
  if (results.length === 0) {
    return use(BOT_TOOLS.list, { args: { assignmentId } })
  }
  const { subjectId, head } = judging(results[0], assignmentId)
  if (subjectId === null || head === null) {
    return say(`There is no delivered head to judge. ${quoted(results)}`)
  }
  if (results.length === 1) {
    return use(BOT_TOOLS.worktree, { args: { worktree: `path:${ids.checkoutPath}` } })
  }
  if (report.head !== head || worktreeHead(results[1]) !== head) {
    return say(`The report is for ${report.head}, not the delivered ${head}; nothing recorded.`)
  }
  const verdict = reportVerdict(report)
  const checks = (commitSha: string) => ({
    assignmentId: subjectId,
    fromAssignmentId: assignmentId,
    kind: 'checks',
    verdict,
    commitSha,
    refs: reportRefs(report, head)
  })
  switch (results.length) {
    case 2:
      return use(BOT_TOOLS.evidence, checks(WRONG_HEAD))
    case 3:
      return use(BOT_TOOLS.evidence, checks(head))
    case 4:
      return use(BOT_TOOLS.list, { args: { assignmentId } })
    case 5: {
      const revision = revisionIn(results[4], assignmentId)
      // failed checks block the monitor by design; it stays open for you rather than finishing
      if (verdict === 'fail' || revision === null) {
        return say(`Checks ${verdict} at ${head}. ${quoted(results)}`)
      }
      return use(BOT_TOOLS.complete, { assignmentId, revision })
    }
    default:
      return say(`Checks ${verdict} at ${head}, from your report. ${quoted(results)}`)
  }
}

function shepherdTurn(ids: ShepherdJourneyIds, typed: string, results: string[]): JourneyReply {
  const report = reportIn(typed)
  if (report !== null) {
    return shepherdReport(ids, report, results)
  }
  const opening = OPENING.exec(typed)
  if (opening?.[2] !== 'monitor') {
    return say('Nothing for me in this wake.')
  }
  return shepherdWake(ids, opening[1] ?? '', results)
}

/** Scripts the four bots' turns; `ids` is read on each request, once the bots exist. */
export function scriptShepherdJourney(
  provider: JourneyMessagesProvider,
  ids: () => ShepherdJourneyIds
): void {
  const turns = {
    [BOT_SCENARIOS.lead]: leadTurn,
    [BOT_SCENARIOS.implementer]: implementerTurn,
    [BOT_SCENARIOS.reviewer]: reviewerTurn,
    [BOT_SCENARIOS.shepherd]: shepherdTurn
  }
  for (const [scenario, turn] of Object.entries(turns)) {
    provider.script(scenario, ({ typed, toolResults }) => turn(ids(), typed, toolResults))
  }
}
