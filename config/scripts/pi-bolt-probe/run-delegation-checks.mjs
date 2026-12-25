// Lets the real program delegate to specialists on the host that owns its chat, with a stand-in
// model that plays them all.

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { onDelegatingHost, playPlan } from './delegating-chat.mjs'
import {
  DELEGATION_FILES,
  delegationCases,
  leaveWorkRunning,
  workIsSettledOnce
} from './delegation-cases.mjs'
import { delegationLimitCases } from './delegation-limit-cases.mjs'
import { lifecycleCases } from './delegation-lifecycle-cases.mjs'
import { buildExtension, loadHost, openHost, shippedExtension } from './harness-bridge-host.mjs'

const ON = { modules: ['delegation'], allowUntested: true }
const DYING_HOST = '--dying-host'
const RESTARTED = {
  title: 'a host that died leaves no program behind, and the next one tells the lead once',
  async run(openChat, command) {
    // A killed host cleans nothing up, so everything it makes goes where this can.
    const folder = mkdtempSync(path.join(tmpdir(), 'quirky-dead-host-'))
    try {
      const left = await workOfADeadHost(command, folder)
      const chat = await openChat({ files: {}, repository: false, earlierRoot: left.root })
      await inChat(chat, () => workIsSettledOnce(chat, left))
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }
}

async function inChat(chat, run) {
  try {
    await run()
  } catch (error) {
    console.error(chat.log.join('\n'))
    throw error
  } finally {
    await chat.close()
  }
}

/** A host in a process of its own, killed with work running. */
async function workOfADeadHost(command, folder) {
  const child = spawn(process.execPath, [import.meta.filename, command, DYING_HOST], {
    env: { ...process.env, TMPDIR: folder },
    stdio: ['ignore', 'pipe', 'inherit']
  })
  const died = new Promise((resolve) => child.once('exit', resolve))
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (line.startsWith('{')) {
        return JSON.parse(line)
      }
    }
    throw new Error('the host ended before it had work running')
  } finally {
    child.kill('SIGKILL')
    await died
  }
}

const opener =
  (host, extension, command) =>
  async ({ budget, ...options } = {}) => {
    const chat = await openHost(host, {
      command,
      extension,
      reply: playPlan,
      files: DELEGATION_FILES,
      repository: true,
      openWith: onDelegatingHost({ budget }),
      ...options
    })
    await chat.decide('extension', ON)
    return chat
  }

async function withHost(command, run) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-delegation-checks-'))
  try {
    const host = await loadHost(folder)
    return await run(opener(host, await shippedExtension(host), command), host)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

export function runDelegationChecks(command, only, print = console.log) {
  return withHost(command, async (openChat, host) => {
    const cases = [
      ...[
        ...delegationCases,
        ...delegationLimitCases,
        ...lifecycleCases(host.LIFECYCLE_STORIES)
      ].map((one) => ({
        title: one.title,
        async run() {
          const chat = await openChat({
            ...one.options,
            ...(one.entry ? { extension: await buildExtension(one.entry) } : {})
          })
          await inChat(chat, () => one.run(chat, host))
        }
      })),
      RESTARTED
    ].filter(({ title }) => !only || title.includes(only))
    let failures = 0
    for (const { title, run } of cases) {
      try {
        await run(openChat, command)
        print(`✓ ${title}`)
      } catch (error) {
        failures += 1
        print(`✗ ${title}\n    ${error.stack}`)
      }
    }
    return cases.length > 0 && failures === 0 ? 0 : 1
  })
}

async function dieWithWorkRunning(command) {
  await withHost(command, async (openChat) => {
    console.log(JSON.stringify(await leaveWorkRunning(await openChat())))
    await new Promise(() => setInterval(() => {}, 1_000))
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, only] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-delegation-checks.mjs <pi-bolt program> [part of a title]')
    process.exit(2)
  }
  if (only === DYING_HOST) {
    await dieWithWorkRunning(path.resolve(command))
  } else {
    process.exitCode = await runDelegationChecks(path.resolve(command), only)
  }
}
