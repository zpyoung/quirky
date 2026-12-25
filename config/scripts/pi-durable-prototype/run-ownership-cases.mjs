import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { openChatHosts } from './chat-host.mjs'
import { OWNERSHIP_CASES } from './ownership-cases.mjs'

const { values: options } = parseArgs({
  options: {
    out: { type: 'string' },
    only: { type: 'string', default: '' },
    skip: { type: 'string' },
    parallel: { type: 'string', default: '3' }
  }
})

async function runCase(hosts, { name, run }) {
  const checks = []
  const check = (what, found, expected) =>
    checks.push({ what, found, expected, held: isDeepStrictEqual(found, expected) })
  const notes = []
  const note = (text) => notes.push(text)
  const started = Date.now()
  const profile = await hosts.newProfile()
  let error
  try {
    await run({ profile, check, note })
  } catch (cause) {
    error = String(cause?.stack ?? cause)
  } finally {
    await profile.stopEverything()
  }
  const failures = checks.filter(({ held }) => !held)
  const passed = !error && checks.length > 0 && failures.length === 0
  const ms = Date.now() - started
  return { name, passed, ms, notes, checks, failures, ...(error ? { error } : {}) }
}

const cases = OWNERSHIP_CASES.filter(
  ({ name }) =>
    name.includes(options.only) && (options.skip === undefined || !name.includes(options.skip))
)
const hosts = await openChatHosts()
const results = []
try {
  let next = 0
  await Promise.all(
    Array.from({ length: Number(options.parallel) }, async () => {
      while (next < cases.length) {
        const index = next++
        const result = await runCase(hosts, cases[index])
        results[index] = result
        console.log(
          `${result.passed ? 'ok  ' : 'FAIL'} ${result.name} (${result.checks.length} checks, ${result.ms} ms)`
        )
        for (const text of result.notes) {
          console.log(`     ${text}`)
        }
        for (const { what, found, expected } of result.failures) {
          console.log(
            `     ${what}: found ${JSON.stringify(found)}, not ${JSON.stringify(expected)}`
          )
        }
        if (result.error) {
          console.log(result.error)
        }
      }
    })
  )
} finally {
  await hosts.close()
}
const report = {
  runtime: `Node ${process.versions.node}`,
  platform: process.platform,
  interruption: 'SIGKILL or SIGSTOP of real host and worker processes. Power loss was not tested.',
  passed: cases.length > 0 && results.every(({ passed }) => passed),
  results
}
if (options.out) {
  await mkdir(dirname(options.out), { recursive: true })
  await writeFile(options.out, `${JSON.stringify(report, null, 2)}\n`)
}
process.exitCode = report.passed ? 0 : 1
