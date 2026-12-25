import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { eventually, loadHost, loadQuirky } from './harness-bridge-host.mjs'
import { readVersions } from './probe-run.mjs'
import { agent, bash, openGate, openTracedChat, over } from './trajectory-chat.mjs'
import { signalsWith } from './trajectory-signals.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const SUITE = `export * from './src/shared/agent-trajectory/adapter-conformance'`

const PROMPT = 'Rename the billing helper before the demo'
const SECRET = 'credential-canary-5e90c1f7'
const FILE = 'billing-rename.txt'
const COMMAND = `echo ${SECRET}`
const USAGE = { input_tokens: 1200, output_tokens: 40, cache_read_input_tokens: 300 }
/** Dollars for a million tokens. Pi has no price, and so no cost, for a model without them. */
const PRICED = { cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } }

/** The suite's story counts the reading and the command. Pi also edits and starts a child with a call
 *  each, and the trace must count every call. */
const COUNTED_DIFFERENTLY = {
  success: ['calls: expected {"success":2}, got {"success":4}']
}

const started = (chat, count) =>
  eventually(
    `${count} started calls in the trace`,
    async () =>
      (await chat.events()).filter(({ type, phase }) => type === 'tool' && phase === 'started')
        .length === count
  )

/** The suite's stories, acted out by the program. Each answers with what its reader saw. */
const stories = {
  success: {
    replies: [
      { toolCalls: [{ name: 'read', input: { path: FILE } }], usage: USAGE },
      { toolCalls: [bash(COMMAND)] },
      {
        toolCalls: [
          { name: 'edit', input: { path: FILE, edits: [{ oldText: 'old', newText: 'new' }] } }
        ]
      },
      { toolCalls: [agent('child-1', 'completed')] },
      { text: SECRET }
    ],
    async act(chat) {
      await chat.start()
      chat.signal('send-again')
      await chat.send(PROMPT)
      await chat.settled(1)
      await eventually('a batch to arrive again', () =>
        chat.receipts.some(({ status }) => status === 'duplicate')
      )
    }
  },
  'repeated-failure': {
    replies: [
      ...Array.from({ length: 3 }, () => ({ toolCalls: [bash(`${COMMAND}; exit 3`)] })),
      { status: 400, message: SECRET }
    ],
    async act(chat) {
      await chat.start()
      await chat.send(PROMPT, over(chat, 1))
      await chat.settled(1)
    }
  },
  interruption: {
    replies: [{ toolCalls: [bash(COMMAND)] }, { toolCalls: [bash(`${COMMAND}; sleep 5`)] }],
    async act(chat) {
      await chat.start()
      await chat.send(PROMPT, () => started(chat, 2))
      await chat.cancel()
      await chat.settled(1)
    }
  },
  recovery: {
    replies: [
      { toolCalls: [bash(`${COMMAND}; sleep 5`)] },
      { toolCalls: [bash(COMMAND)] },
      { text: SECRET }
    ],
    async act(chat) {
      await chat.start()
      await chat.send(PROMPT, () => started(chat, 1))
      await chat.kill()
      await chat.settled(1)
      const early = [...chat.deliveries]
      await chat.start()
      await chat.send(PROMPT)
      await chat.settled(2)
      // The reader that lost its connection reads everything again, also what it had.
      return [...early, await chat.events()]
    }
  }
}

async function tellStory(host, command, name) {
  const { replies, act } = stories[name]
  const chat = await openTracedChat(host, {
    command,
    replies,
    model: PRICED,
    sessionId: `conformance-${name}`,
    files: { [FILE]: `old ${SECRET}\n` }
  })
  try {
    const reads = (await act(chat)) ?? chat.deliveries
    const { project, environment } = chat
    return { reads, privateText: [PROMPT, project, environment.HOME, FILE, COMMAND, SECRET] }
  } catch (error) {
    throw new Error([error.stack, ...chat.log].join('\n'))
  } finally {
    await chat.close()
  }
}

/** Checks the trajectories of the real program against the suite every adapter shares. */
async function runTrajectoryConformance(command, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-conformance-'))
  let failures = 0
  const check = async (title, run) => {
    try {
      await run()
      print(`✓ ${title}`)
    } catch (error) {
      failures += 1
      print(`✗ ${title}\n    ${error.stack}`)
    }
  }
  try {
    const suite = await loadQuirky(SUITE, ROOT, path.join(folder, 'suite.cjs'))
    const host = await loadHost(folder, [openGate])
    const { piBoltVersion: build } = await readVersions(command)
    const unsupported = signalsWith(build, 'unknown')
    const told = []
    for (const scenario of suite.CONFORMANCE_SCENARIOS) {
      const { name, expectations } = scenario
      await check(`tells the ${name} story on ${build}`, async () => {
        const { reads, privateText } = await tellStory(host, command, name)
        told.push(...reads.flat())
        const findings = await suite.checkAdapterConformance({
          scenario,
          reads,
          unsupported,
          privateText
        })
        for (const { finding, status, detail } of findings) {
          print(`  ${status} ${finding}${detail && `: ${detail}`}`)
        }
        const having = (status) => findings.filter((finding) => finding.status === status)
        assert.deepEqual(
          having('mismatch').map(({ finding, detail }) => `${finding}: ${detail}`),
          COUNTED_DIFFERENTLY[name] ?? []
        )
        assert.deepEqual(
          having('unknown').map(({ signal }) => signal),
          expectations.flatMap(({ signal }) => (unsupported.includes(signal) ? [signal] : []))
        )
      })
    }
    await check(`claims exactly the signals listed for ${build}`, () => {
      assert.deepEqual(suite.claimedSignals(told), signalsWith(build, 'supported', 'partial'))
    })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-trajectory-conformance.mjs <pi-bolt program>')
    process.exit(2)
  }
  process.exitCode = await runTrajectoryConformance(path.resolve(command))
}
