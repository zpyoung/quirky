import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  PI_BOLT_HARNESS_MODULES,
  piBoltModuleAvailability
} from '../../../src/shared/pi-bolt-harness-compatibility.ts'
import { localChecks } from './local-checks.mjs'
import { runChecks } from './probe-run.mjs'

const RUNS_AT_ONCE = 2

/** The ways a build can lose one hook, and the status each has to be recorded with. */
const FAULTS = [
  { setting: 'absentHooks', words: 'is missing', status: 'unsupported' },
  { setting: 'fatalHooks', words: 'ends pi-bolt when it fails', status: 'does-not-work' }
]

/** The modules that use `hook` in a check that ran, and every module that requires one of those. */
function modulesNeeding(hook, checks) {
  const ran = new Set(checks.map(({ id }) => id))
  const needing = new Set()
  for (const { id, hooks, requires, checks: own } of PI_BOLT_HARNESS_MODULES) {
    const usesIt = hooks.includes(hook) && own.some((check) => ran.has(check))
    if (usesIt || requires.some((required) => needing.has(required))) {
      needing.add(id)
    }
  }
  return [...needing]
}

/** How far losing `hook` reached beyond, or fell short of, the modules that need it. */
export function isolationProblems({ hook, status, ordinary, faulty }) {
  const changed = faulty.filter(
    (check) => check.status !== ordinary.find(({ id }) => id === check.id)?.status
  )
  const changedIds = new Set(changed.map(({ id }) => id))
  const hit = piBoltModuleAvailability(faulty)
    .filter(({ blockedBy = [] }) => blockedBy.some(({ check }) => changedIds.has(check)))
    .map(({ id }) => id)
  const needing = modulesNeeding(hook, faulty)
  return [
    ...changed
      .filter((check) => check.status !== status)
      .map((check) => `${check.id} is recorded as ${check.status} instead of ${status}`),
    ...hit.filter((id) => !needing.includes(id)).map((id) => `${id} is lost but does not need it`),
    ...needing.filter((id) => !hit.includes(id)).map((id) => `${id} needs it but is not lost`)
  ]
}

/** Takes away one hook at a time, in every way of `FAULTS`, and prints which modules that costs. */
async function runHookIsolation(command, print = console.log) {
  const ordinary = await runChecks(localChecks, { command })
  const hooks = new Set(PI_BOLT_HARNESS_MODULES.flatMap((module) => module.hooks))
  const cases = [...hooks].flatMap((hook) => FAULTS.map((fault) => ({ hook, ...fault })))
  let failures = 0
  const worker = async () => {
    for (let next = cases.shift(); next; next = cases.shift()) {
      const { hook, setting, words, status } = next
      const faulty = await runChecks(localChecks, { command, buildFaults: { [setting]: [hook] } })
      const problems = isolationProblems({ hook, status, ordinary, faulty })
      failures += problems.length > 0 ? 1 : 0
      print(
        [
          `${problems.length === 0 ? '✓' : '✗'} ${hook} ${words}: ${modulesNeeding(hook, faulty).join(', ')}`,
          ...problems
        ].join('\n    ')
      )
    }
  }
  await Promise.all(Array.from({ length: RUNS_AT_ONCE }, worker))
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-hook-isolation.mjs <pi-bolt program>')
    process.exit(2)
  }
  process.exitCode = await runHookIsolation(path.resolve(command))
}
