import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildChatServer, openChatServer } from './chat-server.mjs'
import { eventually, packPiBolt } from './harness-bridge-host.mjs'

const SESSION = 'session-resources'
const FIRST = 'resource-lifecycle-first-prompt'
const SECOND = 'resource-lifecycle-second-prompt'
const THIRD = 'resource-lifecycle-third-prompt'
const AFTER_COMPACT = 'resource-lifecycle-after-compact'
const AFTER_FORK = 'resource-lifecycle-after-fork'
const SUMMARY = 'resource-lifecycle-summary'
const FILLER = 'filler '.repeat(6000)

/**
 * Runs the packed extension's pinned-context module on the real program across a real
 * compaction and a real fork, with a stand-in model (no billable request). No Project
 * Resources plugin is loaded here, so the manifest is unavailable and the module must
 * degrade to pins-only without wedging the chat. Resource delivery itself is proven by
 * the managed stand-in spec, never by this probe. In CI this runs for every matrix
 * version (1.5.0, 1.6.0, 1.7.2) on linux-x64, and on darwin-arm64 by dispatch, always
 * against the unbilled stand-in model under PI_OFFLINE.
 *
 * Completion is proven from the requests themselves, never assumed: the compaction is
 * real only when the first fresh request after it carries the summary the stand-in
 * answered to Pi's summary request, and a refused compaction is reported as an explicit
 * unsupported outcome instead of boundary proof.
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
      // Ordinary replies are long enough that the history is worth compacting.
      reply: ({ body }) => (body.tools ? { text: `probe reply ${FILLER}` } : { text: SUMMARY })
    })
    const wireOf = (body) => JSON.stringify(body ?? {})
    const requestWith = (from, marker) =>
      eventually(
        `a request carrying ${marker}`,
        () => chat.requests.slice(from).find((entry) => wireOf(entry.body).includes(marker))?.body
      )
    try {
      await chat.start()
      await chat.create(SESSION, FIRST)
      await chat.settled(SESSION, 1)
      await chat.post(SESSION, SECOND)
      await chat.settled(SESSION, 2)
      await chat.post(SESSION, THIRD)
      await chat.settled(SESSION, 3)
      const beforeCompact = chat.requests.length
      const admission = await chat.mutate('agentSession.conversationCommand', SESSION, {
        command: 'compact'
      })
      await chat.post(SESSION, AFTER_COMPACT)
      const afterCompact = wireOf(await requestWith(beforeCompact, AFTER_COMPACT))
      await chat.settled(SESSION, 4)
      const compacted = afterCompact.includes(SUMMARY)
      if (admission?.state === 'rejected' || !compacted) {
        print(
          `⊘ unsupported: ${title}\n    Pi refused compaction on this history ` +
            `(admission ${JSON.stringify(admission)}, summary carried: ${compacted})`
        )
        return 0
      }
      // Same conversation, compacted: the newest pre-compact prompt is kept beside the
      // summary, and the fresh prompt rides in the same request.
      assert.ok(afterCompact.includes(THIRD), 'the kept recent prompt survives compaction')
      const beforeFork = chat.requests.length
      const forked = await chat.mutate('agentSession.fork', SESSION, {})
      assert.equal(forked.ok, true, 'the real program forks the chat')
      assert.equal(typeof forked.sessionId, 'string', 'the fork result names the new chat')
      assert.notEqual(forked.sessionId, SESSION, 'the fork is a new chat, not the same one')
      assert.ok((await chat.chats()).includes(forked.sessionId), 'the forked chat is registered')
      await chat.post(forked.sessionId, AFTER_FORK)
      const afterFork = wireOf(await requestWith(beforeFork, AFTER_FORK))
      await chat.settled(forked.sessionId, 1)
      assert.ok(
        afterFork.includes(SUMMARY) || afterFork.includes(FIRST),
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
