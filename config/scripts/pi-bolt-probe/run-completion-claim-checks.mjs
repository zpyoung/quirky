import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { FILES } from './check-plan-cases.mjs'
import { claimingReply, completionClaimCases } from './completion-claim-cases.mjs'
import { loadHost, openHost, shippedExtension } from './harness-bridge-host.mjs'
import { personOf, startObserve } from './observed-chat.mjs'

/** The host reads GitHub through a signed-in program, so a case answers for CI instead. */
const standinCi = {
  name: 'standin-ci',
  setup(build) {
    build.onLoad({ filter: /check-plan\/ci-check-evidence\.ts$/ }, ({ path: file }) => {
      const source = readFileSync(file, 'utf8')
      const contents = source.replace(
        /export const readGitHubChecks[\s\S]*?\n}\n/,
        `export const readGitHubChecks: ReadCiChecks = async (_directory, _review, head) =>
           (await globalThis.quirkyProbeCi?.(head)) ?? null\n`
      )
      if (contents === source) {
        throw new Error('the reading of CI has moved')
      }
      return { contents, loader: 'ts' }
    })
  }
}

/** One chat of a case, with this host's Observe on when the case asks for it. */
async function openChat(host, folder, { command, extension, observe, files = FILES, ...options }) {
  const service = observe ? await startObserve(host, path.join(folder, 'observe')) : undefined
  let chat = null
  const sources = { service: () => service, record: () => chat?.record() ?? null }
  chat = await openHost(host, {
    command,
    extension,
    files,
    reply: claimingReply,
    capabilities: { plugins: null, traces: host.observedChatCollection(sources) },
    chatTurnTrace: host.chatTurnTraces(sources),
    ...options
  })
  const person = service && personOf(service, chat.record().provider)
  await person?.enable()
  await chat.decide('extension', {
    modules: ['check-plan', 'present', 'trajectory'],
    allowUntested: true
  })
  await chat.start()
  return {
    ...chat,
    person,
    observed: () => person.events(),
    async close() {
      await chat.close()
      service?.stop()
    }
  }
}

/** Runs every case on the real program with a stand-in model, one chat each. */
async function runCompletionClaimChecks(command, only, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-claims-'))
  let failures = 0
  try {
    const host = await loadHost(folder, [standinCi])
    const extension = await shippedExtension(host)
    for (const { title, run, ...options } of completionClaimCases) {
      if (only && !title.includes(only)) {
        continue
      }
      const chat = await openChat(host, folder, { command, extension, ...options })
      try {
        await run(chat, { host })
        print(`✓ ${title}`)
      } catch (error) {
        failures += 1
        print(`✗ ${title}\n    ${error.stack}\n    ${chat.log.join('\n    ')}`)
      } finally {
        await chat.close()
        delete globalThis.quirkyProbeCi
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, only] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-completion-claim-checks.mjs <pi-bolt program> [part of a title]')
    process.exit(2)
  }
  process.exitCode = await runCompletionClaimChecks(path.resolve(command), only)
}
