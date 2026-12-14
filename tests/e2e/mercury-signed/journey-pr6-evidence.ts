// Fork PR #6 as the Shepherd journey sees it: the read-only copy the signed workflow fetched, the
// checkout the harness makes of its existing head, and the checks report you send the Shepherd,
// validated against the runs pinned in journey-pr6-check-runs.json.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { expect } from '../helpers/quirky-app'
import { call } from './signed-migration-steps'

export const PR6 = {
  head: '1401959bc662d71c19935b879efb5516a327f434',
  url: 'https://github.com/zpyoung/mercury-hermes-rust-rewrite/pull/6',
  apiBase: 'https://api.github.com/repos/zpyoung/mercury-hermes-rust-rewrite',
  changedFile: 'packaging/quirky/DIVERGENCES.md'
} as const

export const RESULT_SUMMARY = 'checked out existing PR #6 for verification'

/** The first line of the checks report you send the Shepherd, and how the provider finds it. */
export const CHECKS_REPORT_TITLE = 'PR #6 checks report'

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
  // the host knows a checkout by git's resolved path, which on macOS is under /private/var
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'quirky-journey-pr-6-')))
  expect(readdirSync(dir), 'the checkout starts in an empty directory').toEqual([])
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
    }).trim()
  git('init', '--quiet')
  // the workflow's copy is shallow; without --update-shallow git rejects the commit yet exits 0
  git(
    'fetch',
    '--quiet',
    '--no-tags',
    '--update-shallow',
    path.join(pr6Dir, 'source.git'),
    PR6.head
  )
  git('checkout', '--quiet', '--detach', `${PR6.head}^{commit}`)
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

/**
 * The host's own id for the onboarded checkout, the selector a bot names it by, once the host
 * shows that id at the checkout's path and PR #6's pinned head.
 */
export async function hostCheckoutId(
  page: Page,
  repoId: string,
  checkout: Pr6Checkout
): Promise<string> {
  const Listed = z.object({ worktrees: z.array(z.object({ id: z.string() })) })
  let id = ''
  await expect
    .poll(
      async () => {
        const { worktrees } = Listed.parse(
          await call(page, 'worktree.list', { repo: `id:${repoId}` })
        )
        id = worktrees.length === 1 ? (worktrees[0]?.id ?? '') : ''
        return id
      },
      { timeout: 30_000, message: 'the host never listed the onboarded checkout alone' }
    )
    .not.toBe('')
  const Shown = z.object({ worktree: z.looseObject({ path: z.string(), head: z.string() }) })
  const { worktree } = Shown.parse(await call(page, 'worktree.show', { worktree: `id:${id}` }))
  expect({ path: worktree.path, head: worktree.head }).toEqual({
    path: checkout.path,
    head: PR6.head
  })
  return id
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
