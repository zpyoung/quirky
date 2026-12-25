import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readReceipts } from './worker-process.mjs'

// What a chat, its saved session and the outside world have to agree on, however it got there.

const ANSWER = /^Practice reply: .* after (\d+) user messages\.$/
export const texts = (chat, who) =>
  chat.rows.filter(([role]) => role === who).map(([, text]) => text)
export const has = (chat, text) => chat.rows.some(([, row]) => row.includes(text))
export const said = (chat, count) =>
  texts(chat, 'assistant').some((text) => ANSWER.exec(text)?.[1] === String(count))
export const repeated = (values) => values.filter((value, index) => values.indexOf(value) !== index)
export const editsIn = (folder) => {
  const path = join(folder, 'edited-file.txt')
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('\t')[0])
    : []
}
export const statesOf = (chat) => chat.submissions.map(({ state }) => state)
export const isSettled = (chat) =>
  chat.status !== 'working' &&
  statesOf(chat).every((state) => ['accepted', 'rejected'].includes(state))

/** Workers that saved something after a later one had begun to: each may write in one stretch. */
function writersThatOverlapped(calls) {
  const stretches = calls
    .filter(({ kind }) => kind === 'commit')
    .map(({ pid }) => pid)
    .filter((pid, index, all) => pid !== all[index - 1])
  return repeated(stretches)
}

/** Every request a worker made to the model, also the ones whose answer was never saved. */
const modelRequests = (calls) => calls.filter(({ kind }) => kind === 'provider.call').length

/** The last host quits, and what is left on disk is read by a new one, which sends once more. */
export async function lastLook({ profile, check }, host, isDone, what) {
  await host.quit()
  const last = await profile.startHost()
  await last.connect()
  await last.send('plan:', 'last-look')
  const chat = await last.until(isDone, what)
  await last.quit()
  const receipts = (await readReceipts(await profile.folder())).map(({ requestId }) => requestId)
  const accepted = chat.submissions.filter(({ state }) => state === 'accepted').map(({ id }) => id)
  check('the host and the worker saved the same messages', receipts, accepted)
  check('no answer is shown twice', repeated(texts(chat, 'assistant')), [])
  check(
    'no worker saved after the next one had begun',
    writersThatOverlapped(await profile.calls()),
    []
  )
  const { pid } = await profile.workerProcess()
  check('no worker outlives the last host', profile.isRunning(pid), false)
  return chat
}

/**
 * What a case with one right outcome ends with. `requeued` are the messages that no worker ever
 * got: Quirky keeps each as a queued card and sends it under a new id after the next message.
 */
export async function endsOnce(
  context,
  host,
  { sent, edits, states = sent.map(() => 'accepted'), requeued = [], requests }
) {
  const { profile, check } = context
  const answered = states.filter((state) => state === 'accepted').length + 1 + requeued.length
  const chat = await lastLook(context, host, (now) => said(now, answered), 'the last answer')
  check('every message is in the chat once, in order', texts(chat, 'user'), [
    ...sent,
    'plan:',
    ...requeued
  ])
  check('every message has an answer to whether it was delivered', statesOf(chat), [
    ...states,
    'accepted',
    ...requeued.map(() => 'accepted')
  ])
  check('every edit was made once', editsIn(await profile.folder()), edits)
  if (requests !== undefined) {
    check('the model was asked this often', modelRequests(await profile.calls()), requests)
  }
  return chat
}
