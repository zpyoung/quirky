import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { resolvePullRequestDiffBase } from './git-pull-request-diff-base.mjs'

// The classifier awaits this module while loading, so importing its copy would deadlock.
const PR_WORKFLOW = '.github/workflows/pr.yml'
const GATE = 'verify'
// Labels only: neither reaches a called workflow.
const LABEL_KEYS = new Set(['name', 'run-name', 'jobs'])

/** The step ids or output names `value` reads from `prefix`, or null when it reads them all. */
function references(value, prefix, suffix = '') {
  const text = JSON.stringify(value ?? null)
  const found = new Set()
  const anyUse = new RegExp(`(?<![\\w-])${prefix}(?![\\w-])`, 'g')
  const named = new RegExp(`(?<![\\w-])${prefix}\\.([\\w-]+)${suffix}`, 'y')
  for (const match of text.matchAll(anyUse)) {
    named.lastIndex = match.index
    const name = named.exec(text)?.[1]
    if (!name) {
      return null
    }
    found.add(name)
  }
  return found
}

/** A job without its steps, plus only the steps that produce the outputs its dependent reads. */
function dependencyInputs(job, dependent, id) {
  const { steps = [], outputs = {}, ...settings } = job
  const names = references(dependent, `needs\\.${id}\\.outputs`)
  const consumed = names
    ? Object.fromEntries([...names].map((name) => [name, outputs[name] ?? null]))
    : outputs
  const reached = new Set()
  const pending = [consumed]
  while (pending.length > 0) {
    const ids = references(pending.pop(), 'steps')
    if (!ids) {
      return { settings, outputs, steps }
    }
    for (const step of steps.filter((candidate) => ids.has(candidate.id))) {
      if (!reached.has(step)) {
        reached.add(step)
        pending.push(step)
      }
    }
  }
  return { settings, consumed, steps: steps.filter((step) => reached.has(step)) }
}

/**
 * Everything in the PR workflow that decides whether and how `jobId` calls its reusable workflow:
 * its own definition, workflow-wide settings, each job it waits for, and the aggregate gate.
 */
export function callerInputs(workflow, jobId) {
  const caller = workflow.jobs[jobId]
  if (typeof caller?.uses !== 'string' || !workflow.jobs[GATE]) {
    throw new Error(`${PR_WORKFLOW} does not call a gated reusable workflow from ${jobId}`)
  }
  const needs = {}
  const pending = [caller]
  while (pending.length > 0) {
    const dependent = pending.pop()
    for (const id of [dependent.needs ?? []].flat()) {
      const job = workflow.jobs[id]
      if (!job) {
        throw new Error(`${jobId} needs an unknown job: ${id}`)
      }
      needs[id] ??= []
      needs[id].push(dependencyInputs(job, dependent, id))
      pending.push(job)
    }
  }
  return {
    settings: Object.fromEntries(Object.entries(workflow).filter(([key]) => !LABEL_KEYS.has(key))),
    caller,
    needs,
    gate: workflow.jobs[GATE]
  }
}

/** Reusable-workflow callers whose inputs are identical in both versions of the PR workflow. */
export function unchangedCallers(baseWorkflow, headWorkflow) {
  return Object.keys(headWorkflow.jobs).filter((id) => {
    if (typeof headWorkflow.jobs[id].uses !== 'string' || !baseWorkflow.jobs[id]) {
      return false
    }
    try {
      return isDeepStrictEqual(callerInputs(baseWorkflow, id), callerInputs(headWorkflow, id))
    } catch {
      return false
    }
  })
}

/**
 * Runs the comparison for the checked-out merge in Bun, whose YAML parser needs no install.
 * Returns no callers, so every job runs, when either version can't be read, parsed or compared.
 */
export function readUnchangedCallers(root, requestedBase) {
  if (!requestedBase) {
    return new Set()
  }
  try {
    const output = execFileSync('bun', [import.meta.filename, requestedBase], {
      cwd: root,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    })
    const callers = JSON.parse(output)
    return new Set(Array.isArray(callers) ? callers : [])
  } catch (error) {
    console.error(`Could not compare ${PR_WORKFLOW} with its base; running every job: ${error}`)
    return new Set()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = resolvePullRequestDiffBase(process.cwd(), process.argv[2])
  const before = execFileSync('git', ['show', `${base}:${PR_WORKFLOW}`], { encoding: 'utf8' })
  const { parse } = globalThis.Bun.YAML
  const callers = unchangedCallers(parse(before), parse(readFileSync(PR_WORKFLOW, 'utf8')))
  console.log(JSON.stringify(callers))
}
