import { isDeepStrictEqual } from 'node:util'
import { createRequire } from 'node:module'

import { PR_WORKFLOW } from './pr-code-change-scope.mjs'

function inputsOf(job, dependent, id) {
  const { outputs = {}, ...settings } = job
  const expressions = { ...dependent, needs: undefined }
  const consumed = {}
  const remainder = JSON.stringify(expressions).replace(
    /\bneeds\.([\w-]+)\.outputs\.([\w-]+)/g,
    (reference, dependency, output) => {
      if (dependency !== id || !Object.hasOwn(outputs, output)) {
        return reference
      }
      consumed[output] = outputs[output]
      return ''
    }
  )
  // Bracket access, whole-context expressions and status reads require the whole job.
  // Keep every step: an earlier step can affect an output through GITHUB_ENV or the checkout.
  return /\bneeds\b/i.test(remainder) ? job : { ...settings, outputs: consumed }
}

function callerInputs(workflow, id) {
  const { jobs, ...settings } = workflow
  delete settings['run-name']
  const caller = jobs[id]
  if (typeof caller?.uses !== 'string' || ![jobs.verify?.needs].flat().includes(id)) {
    throw new Error('Missing gated reusable workflow caller')
  }
  const dependencies = new Map()
  const visiting = new Set()
  function visit(name) {
    if (visiting.has(name) || !Object.hasOwn(jobs, name)) {
      throw new Error('Invalid prerequisite graph')
    }
    if (dependencies.has(name)) {
      return
    }
    visiting.add(name)
    const job = jobs[name]
    const parents = [job.needs ?? []].flat()
    for (const parent of parents) {
      visit(parent)
    }
    dependencies.set(
      name,
      parents.map((parent) => inputsOf(jobs[parent], job, parent))
    )
    visiting.delete(name)
  }
  visit(id)
  return { settings, caller, dependencies, gate: jobs.verify }
}

export function callerUnchanged(before, after, id) {
  try {
    return isDeepStrictEqual(callerInputs(before, id), callerInputs(after, id))
  } catch {
    return false
  }
}

export function unchangedPrCaller(diff, id) {
  if (!diff.files.includes(PR_WORKFLOW)) {
    return false
  }
  try {
    const revisions = diff.versions(PR_WORKFLOW)
    const parse = globalThis.Bun?.YAML.parse ?? createRequire(import.meta.url)('yaml').parse
    return revisions.length === 2 && callerUnchanged(parse(revisions[0]), parse(revisions[1]), id)
  } catch {
    // Missing revision or unreadable YAML is not evidence of equivalence.
    return false
  }
}
