import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildChatServer, openChatServer } from './chat-server.mjs'
import { packPiBolt } from './harness-bridge-host.mjs'

const SESSION = 'session-resources'
const FIRST = 'resource-lifecycle-first-prompt'
const SECOND = 'resource-lifecycle-second-prompt'
const AFTER_COMPACT = 'resource-lifecycle-after-compact'
const AFTER_FORK = 'resource-lifecycle-after-fork'
const SUMMARY = 'resource-lifecycle-summary'

/**
 * Runs the packed extension's pinned-context module on the real program across a real
 * compaction and a real fork, with a stand-in model (no billable request). No Project
 * Resources plugin is loaded here, so the manifest is unavailable and the module must
 * degrade to pins-only without wedging the chat: every boundary still serves the next
 * request, and the forked chat carries the copied history. Resource delivery itself is
 * proven by the managed stand-in spec, never by this probe. In CI this runs for every
 * matrix version (1.5.0, 1.6.0, 1.7.2) on linux-x64, and on darwin-arm64 by dispatch,
 * always against the unbilled stand-in model under PI_OFFLINE.
 */
async function runResourceLifecycleChecks(command, only, print = console.log) {
  const title = 'pinned context survives a real Pi compaction and fork'
  if (only && !title.includes(only)) {
    return 0
  }
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-resource-lifecycle-'))
  try {
    const bundle = await buildChatServer(folder)
    const host = createRequire(import.meta.url)(bundle)
    const plugin = await packPiBolt(host, '2026.1.0', folder)
    const chat = await openChatServer(host, {
      bundle,
      command,
      plugin,
      modules: ['pinned-context'],
      // A compaction summary request offers no tools, unlike ordinary chat requests.
      reply: ({ body }) => (body.tools ? { text: 'probe reply' } : { text: SUMMARY })
    })
    try {
      await chat.start()
      await chat.create(SESSION, FIRST)
      await chat.settled(SESSION, 1)
      await chat.post(SESSION, SECOND)
      await chat.settled(SESSION, 2)
      await chat.mutate('agentSession.conversationCommand', SESSION, { command: 'compact' })
      await chat.post(SESSION, AFTER_COMPACT)
      await chat.settled(SESSION, 3)
      const afterCompact = JSON.stringify(chat.requests.at(-1)?.body ?? {})
      assert.ok(afterCompact.includes(AFTER_COMPACT), 'the chat serves after compaction')
      // Pi may refuse a tiny session or summarize it; either way the next request is whole:
      // the new prompt present, and never a half-sent request in its place.
      const summarized = !afterCompact.includes(FIRST) && afterCompact.includes(SUMMARY)
      assert.ok(
        summarized || afterCompact.includes(FIRST),
        'the request after compaction is whole either way'
      )
      const forked = await chat.mutate('agentSession.fork', SESSION, {})
      assert.equal(forked.ok, true, 'the real program forks the chat')
      await chat.post(forked.sessionId, AFTER_FORK)
      await chat.settled(forked.sessionId, 1)
      const afterFork = JSON.stringify(chat.requests.at(-1)?.body ?? {})
      assert.ok(afterFork.includes(AFTER_FORK), 'the forked chat serves its first request')
      assert.ok(
        afterFork.includes(FIRST) || afterFork.includes(SUMMARY),
        'the forked chat carries the copied history'
      )
      print(`✓ ${title}`)
      return 0
    } catch (error) {
      print(`✗ ${title}\n    ${error.stack}\n    ${chat.log.join('\n    ')}`)
      return 1
    } finally {
      await chat.close()
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, only] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-resource-lifecycle-checks.mjs pi-bolt-program-path')
    process.exit(2)
  }
  process.exitCode = await runResourceLifecycleChecks(path.resolve(command), only)
}
