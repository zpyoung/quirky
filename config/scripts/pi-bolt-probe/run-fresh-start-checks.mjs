import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildChatServer, openChatServer } from './chat-server.mjs'
import { freshStartCases } from './fresh-start-cases.mjs'
import { freshStartDelegationCases } from './fresh-start-delegation-cases.mjs'
import { packPiBolt } from './harness-bridge-host.mjs'

/** Each case has a server, a workspace and a model of its own, so a few can run side by side. */
const AT_ONCE = 3

/** Runs every case on the real program with a stand-in model. */
async function runFreshStartChecks(command, only, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-fresh-start-'))
  let failures = 0
  try {
    const bundle = await buildChatServer(folder)
    const host = createRequire(import.meta.url)(bundle)
    const plugin = await packPiBolt(host, '2026.1.0', folder)
    const cases = [...freshStartCases, ...freshStartDelegationCases].filter(
      ({ title }) => !only || title.includes(only)
    )
    const runNext = async () => {
      for (let next = cases.shift(); next; next = cases.shift()) {
        const { title, run, ...options } = next
        const chat = await openChatServer(host, {
          bundle,
          command,
          plugin,
          modules: ['check-plan'],
          ...options
        })
        try {
          await chat.start()
          await run(chat)
          print(`✓ ${title}`)
        } catch (error) {
          failures += 1
          print(`✗ ${title}\n    ${error.stack}\n    ${chat.log.join('\n    ')}`)
        } finally {
          await chat.close()
        }
      }
    }
    await Promise.all(Array.from({ length: AT_ONCE }, runNext))
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, only] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-fresh-start-checks.mjs <pi-bolt program> [part of a title]')
    process.exit(2)
  }
  process.exitCode = await runFreshStartChecks(path.resolve(command), only)
}
