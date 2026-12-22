// A failure no retry gets past (damage, a newer Quirky's chat) shows no composer under it.

import { expect, it } from 'vitest'
import { structuredSessionHost } from './mobile-structured-session.test-fixture'
import { CAPABLE } from './use-mobile-structured-agent-session-queued.test-fixture'

/** The stream's error frame for a refused read, as the RPC client hands it over. */
function refusedRead(reason: string) {
  const error = {
    code: 'runtime_error',
    message: 'agent_session_journal_unreadable',
    data: { refusal: { code: 'agent_session_journal_unreadable', details: { reason } } }
  }
  return { type: 'error', message: error.message, error }
}

async function readFailedWith(reason: string) {
  const host = structuredSessionHost()
  const hook = await host.mount({ agent: 'claude', hostSupport: CAPABLE })
  host.emit(refusedRead(reason))
  return hook.current.session
}

it.each([
  ['journalCorrupt', 'Unable to load this chat.'],
  [
    'journalWrittenByNewerQuirky',
    'This chat was saved by a newer Quirky. Update Quirky to open it.'
  ]
])('reads %s as a failure no retry gets past, in its words', async (reason, words) => {
  expect(await readFailedWith(reason)).toMatchObject({
    status: 'error',
    error: words,
    readFailedFinally: true
  })
})

it('reads a failure that can clear as one the chat keeps trying past', async () => {
  expect(await readFailedWith('journalUnavailable')).toMatchObject({
    status: 'error',
    readFailedFinally: false
  })
})
