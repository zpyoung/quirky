import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { eventually, SESSION } from './chat-host.mjs'
import { readReceipts, startWorker } from './worker-process.mjs'

// What has to hold when a host or its worker dies, sleeps, is replaced or finds a disk it cannot
// use. Every process here is a real one, and every kill is a SIGKILL.

const ANSWER = /^Practice reply: .* after (\d+) user messages\.$/
const texts = (chat, who) => chat.rows.filter(([role]) => role === who).map(([, text]) => text)
const has = (chat, text) => chat.rows.some(([, row]) => row.includes(text))
const said = (chat, count) =>
  texts(chat, 'assistant').some((text) => ANSWER.exec(text)?.[1] === String(count))
const repeated = (values) => values.filter((value, index) => values.indexOf(value) !== index)
const editsIn = (folder) => {
  const path = join(folder, 'edited-file.txt')
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('\t')[0])
    : []
}
const digestOf = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

/** Workers that saved something after a later one had begun to: each may write in one stretch. */
function writersThatOverlapped(calls) {
  const stretches = calls
    .filter(({ kind }) => kind === 'commit')
    .map(({ pid }) => pid)
    .filter((pid, index, all) => pid !== all[index - 1])
  return repeated(stretches)
}

/** What every case ends with: the last host quits, and what is left on disk is read by a new one. */
async function endsOnce({ profile, check }, host, { sent, edits, states }) {
  await host.quit()
  const last = await profile.startHost()
  await last.connect()
  await last.send('plan:', 'last-look')
  const chat = await last.until(
    (now) =>
      said(
        now,
        sent.filter((_, index) => (states?.[index] ?? 'accepted') !== 'rejected').length + 1
      ),
    'the last answer'
  )
  await last.quit()
  const folder = await profile.folder()
  const receipts = (await readReceipts(folder)).map(({ requestId }) => requestId)
  const accepted = chat.submissions.filter(({ state }) => state === 'accepted').map(({ id }) => id)
  check('every message is in the chat once, in order', texts(chat, 'user'), [...sent, 'plan:'])
  check(
    'every message has an answer to whether it was delivered',
    chat.submissions.map(({ state }) => state),
    [...(states ?? sent.map(() => 'accepted')), 'accepted']
  )
  check('the host and the worker saved the same messages', receipts, accepted)
  check('no answer is shown twice', repeated(texts(chat, 'assistant')), [])
  check('every edit was made once', editsIn(folder), edits)
  check(
    'no worker saved after the next one had begun',
    writersThatOverlapped(await profile.calls()),
    []
  )
  const { pid } = await profile.workerProcess()
  check('no worker outlives the last host', profile.isRunning(pid), false)
  return chat
}

const EDIT = 'plan: edit:x'
const WAIT = 'plan: wait:1 | edit:x'
/** Where each kill lands, and what the chat says about the message it was sent with. */
const BOUNDARIES = [
  {
    at: 'journal admission, before the save',
    point: 'input:before-commit',
    text: EDIT,
    state: 'rejected',
    edits: []
  },
  {
    at: 'journal admission, after the save',
    point: 'input:before-acknowledgement',
    text: EDIT,
    edits: ['x']
  },
  { at: 'provider commit', point: 'model:requested', text: EDIT, edits: ['x'] },
  {
    at: 'tool result, before the edit',
    point: 'edit:before-effect',
    text: EDIT,
    edits: [],
    asks: true
  },
  {
    at: 'tool result, before its receipt',
    point: 'edit:after-effect',
    text: EDIT,
    edits: ['x'],
    asks: true
  },
  { at: 'tool result, after its receipt', point: 'edit:after-receipt', text: EDIT, edits: ['x'] },
  {
    at: 'cancellation, before the save',
    point: 'stop:before-commit',
    text: 'plan: wait:600',
    stops: true,
    edits: []
  },
  {
    at: 'cancellation, after the save',
    point: 'stop:before-acknowledgement',
    text: 'plan: wait:600',
    stops: true,
    edits: []
  },
  { at: 'wake, before the sleep', point: 'wait:before-sleep', text: WAIT, edits: ['x'] },
  { at: 'wake, after it', point: 'wait:after-wake', text: WAIT, edits: ['x'] }
]

const kill = (who, { at, point, text, state = 'accepted', edits, asks, stops }) => ({
  name: `${who} killed: ${at}`,
  async run(context) {
    const { profile, check } = context
    let host = await profile.startHost()
    await host.openChat()
    await host.send('one')
    await host.until((chat) => said(chat, 1), 'the first answer')
    // The next message starts a new worker, which reads what it is asked to do.
    await host.ask('sweepIdle')
    profile.drillWorkers({ hold: { point } })
    await host.send(text, 'cut-short')
    if (stops) {
      const { turns } = await host.until((chat) => has(chat, 'wait running'), 'the wait')
      host.ask('stop', { session: SESSION, turnId: turns.at(-1).turnId }).catch(() => {})
    }
    const frozen = await profile.frozenAt(point)
    profile.drillWorkers()
    if (who === 'worker') {
      process.kill(frozen, 'SIGKILL')
    } else {
      await host.kill()
      check('the worker outlived its host', profile.isRunning(frozen), true)
      host = await profile.startHost()
      if (state === 'rejected') {
        await host.connect()
      }
    }
    // Nobody sends, opens or resumes anything here: what is left goes on, or stays stopped.
    const settled = await host.until(
      (chat) =>
        chat.status !== 'working' &&
        // Nothing was saved, so nothing wakes: the message stays unknown and is not sent again.
        chat.submissions.at(-1).state === (state === 'rejected' ? 'unknown' : state) &&
        (stops ||
          state === 'rejected' ||
          (asks ? has(chat, 'Was this edit applied? pending') : said(chat, 2))),
      'the chat to settle by itself'
    )
    if (stops) {
      await delay(1_500)
      check('what a person stopped stays stopped', texts(await host.read(), 'assistant').length, 1)
    }
    check(
      'a person is asked only about an edit nobody can prove',
      has(settled, 'Was this edit'),
      asks === true
    )
    await endsOnce(context, host, { sent: ['one', text], edits, states: ['accepted', state] })
    check('the first worker is gone', profile.isRunning(frozen), false)
  }
})

const EDIT_BY_MESSAGE = { 'from-a': 'a', 'from-b': 'b' }
const race = {
  name: 'two hosts send to one chat at the same moment',
  async run(context) {
    const { profile, check } = context
    const first = await profile.startHost()
    await first.openChat()
    await first.send('one')
    await first.until((chat) => said(chat, 1), 'the first answer')
    const second = await profile.startHost()
    await second.connect()
    let isWatching = true
    let mostAtOnce = 0
    const watch = (async () => {
      while (isWatching) {
        const pids = new Set((await profile.calls()).map(({ pid }) => pid))
        mostAtOnce = Math.max(mostAtOnce, [...pids].filter(profile.isRunning).length)
        await delay(10)
      }
    })()
    await Promise.all([first.send('plan: edit:a', 'from-a'), second.send('plan: edit:b', 'from-b')])
    await delay(6_000)
    isWatching = false
    await watch
    check('at most one worker ran at any moment', mostAtOnce, 1)
    await first.kill()
    await second.quit()
    const reader = await profile.startHost()
    await reader.connect()
    const settled = await reader.until(
      (chat) =>
        chat.status !== 'working' &&
        chat.submissions.every(({ state }) => ['accepted', 'rejected'].includes(state)),
      'both messages to settle'
    )
    const sent = texts(settled, 'user')
    const states = settled.submissions.map(({ state }) => state)
    const edits = settled.submissions.flatMap(({ id, state }) =>
      state === 'accepted' && EDIT_BY_MESSAGE[profile.nameOf(id)]
        ? [EDIT_BY_MESSAGE[profile.nameOf(id)]]
        : []
    )
    check('the first message is still first', sent[0], 'one')
    check('no message is shown twice', repeated(sent), [])
    await endsOnce(context, reader, { sent, edits, states })
  }
}

/** The machine slept with a worker in mid-answer, and another host took the chat over. */
const lateHost = {
  name: 'a replaced host wakes and reports what its old worker said',
  async run(context) {
    const { profile, check } = context
    const old = await profile.startHost()
    await old.openChat()
    await old.send('plan: stream')
    await old.until((chat) => has(chat, 'A long answer'), 'the answer to stream')
    const oldWorker = (await profile.workerProcess()).pid
    // The worker writes on into a pipe that nobody reads, and that is what arrives late.
    old.signal('SIGSTOP')
    await delay(500)
    const { runtimeFence } = profile.lease()
    const next = await profile.startHost()
    await next.connect()
    await next.send('plan: edit:x')
    await next.until((chat) => said(chat, 2), 'the new owner to finish')
    const taken = await next.read()
    check('the new owner has a later fence', taken.fence > runtimeFence, true)
    check('the old worker was ended first', profile.isRunning(oldWorker), false)
    const before = profile.journalRows()
    old.signal('SIGCONT')
    await delay(7_000)
    check('the replaced host wrote nothing', profile.journalRows(), before)
    check('and did not take the chat back', profile.lease().runtimeFence, taken.fence)
    await old.kill()
    await endsOnce(context, next, { sent: ['plan: stream', 'plan: edit:x'], edits: ['x'] })
  }
}

/** Even without the lock and the note of who ran last, the generation keeps a late commit out. */
const lateCommit = {
  name: 'an old worker commits after its lock was lost',
  async run(context) {
    const { profile, check } = context
    const first = await profile.startHost()
    await first.openChat()
    await first.send('plan: stream')
    await first.until((chat) => has(chat, 'A long answer'), 'the answer to stream')
    await first.kill()
    const folder = await profile.folder()
    await profile.endWorker()
    // Started outside any host, because a host ends the workers it knows of before it goes on.
    const old = startWorker(folder, { guarded: true, model: { tokensPerSecond: 200 } })
    await old.started()
    await old.request('resume')
    await delay(500)
    old.signal('SIGSTOP')
    for (const name of [
      'owner-lease.sqlite',
      'owner-lease.sqlite-journal',
      'worker-process.json'
    ]) {
      rmSync(join(folder, name), { force: true })
    }
    const next = await profile.startHost()
    await next.connect()
    await next.send('plan: edit:x')
    await next.until((chat) => said(chat, 2), 'the new owner to finish')
    check('both workers run', profile.isRunning(old.pid), true)
    const commits = async () =>
      (await profile.calls()).filter(({ kind, pid }) => kind === 'commit' && pid === old.pid).length
    const before = await commits()
    old.signal('SIGCONT')
    check('the old worker gives up', (await old.exited).code, 1)
    check('and saved nothing more', await commits(), before)
    await endsOnce(context, next, { sent: ['plan: stream', 'plan: edit:x'], edits: ['x'] })
  }
}

const expiredLease = {
  name: 'the lease ran out while its host still runs, then after it died',
  async run(context) {
    const { profile, check } = context
    const first = await profile.startHost()
    await first.openChat()
    await first.send('plan: wait:3 | edit:x')
    await first.until((chat) => has(chat, 'wait running'), 'the wait')
    const { pid } = await profile.workerProcess()
    const { runtimeFence } = profile.lease()
    profile.expireLease()
    const second = await profile.startHost()
    await second.connect()
    await first.until((chat) => said(chat, 1), 'its own worker to go on')
    check('a second host left the running worker alone', (await profile.workerProcess()).pid, pid)
    check('and the lease', profile.lease().runtimeFence, runtimeFence)
    await second.kill()
    await first.send('plan: wait:2 | edit:y')
    await first.until((chat) => has(chat, 'wait running'), 'the second wait')
    await first.kill()
    profile.expireLease()
    const third = await profile.startHost()
    await third.until((chat) => said(chat, 2), 'the next host to go on')
    await endsOnce(context, third, {
      sent: ['plan: wait:3 | edit:x', 'plan: wait:2 | edit:y'],
      edits: ['x', 'y']
    })
  }
}

const unreachable = {
  name: 'the machine that owns the chat cannot be reached',
  async run(context) {
    const { profile, check } = context
    let host = await profile.startHost()
    await host.openChat()
    await host.send('one')
    await host.until((chat) => said(chat, 1), 'the first answer')
    host.signal('SIGSTOP')
    const waiting = host.send('plan: edit:x', 'asked-twice').catch(() => 'no answer')
    check(
      'a machine that does not answer promises nothing',
      await Promise.race([waiting, delay(1_000, 'no answer')]),
      'no answer'
    )
    host.signal('SIGCONT')
    check('it takes the message once it is back', (await waiting).result.ok, true)
    await host.until((chat) => said(chat, 2), 'the answer nobody waited for')
    await host.kill()
    host = await profile.startHost()
    await host.connect()
    const again = await host.send('plan: edit:x', 'asked-twice')
    check('asking again with the same id is a repeat', again.result.replayed, true)
    await endsOnce(context, host, { sent: ['one', 'plan: edit:x'], edits: ['x'] })
  }
}

/** Reopens a chat whose saved work this worker may not touch, and reads what it says about it. */
const refusal = (name, change, words, drill = {}) => ({
  name,
  async run(context) {
    const { profile, check } = context
    const first = await profile.startHost()
    await first.openChat()
    await first.send('plan: wait:1 | edit:x')
    await first.until((chat) => has(chat, 'wait running'), 'the wait')
    await first.quit()
    const undo = await profile.database(change)
    const database = join(await profile.folder(), 'session.sqlite')
    const saved = digestOf(database)
    const calls = (await profile.calls()).length
    profile.drillWorkers(drill)
    const blocked = await profile.startHost()
    const chat = await blocked.until((now) => has(now, words), 'the chat to say why')
    check('it is not shown as working', chat.status === 'working', false)
    await blocked.send('hello?', 'while-blocked')
    const refused = await blocked.until(
      ({ submissions }) => submissions.at(-1).state === 'rejected',
      'the message to be refused'
    )
    check('the message is refused with the same reason', has(refused, words), true)
    await delay(6_000)
    check('no work was done', (await profile.calls()).length, calls)
    check(
      'the reason is given once for the wake and once for the message',
      texts(await blocked.read(), 'status').filter((text) => text.includes(words)).length <= 2,
      true
    )
    await blocked.quit()
    check('the saved session is as it was, byte for byte', digestOf(database), saved)
    profile.drillWorkers()
    if (undo) {
      await profile.database(undo)
    }
    const next = await profile.startHost()
    await next.connect()
    await next.send('plan:', 'after-the-update')
    await next.until((now) => said(now, 2), 'the work to go on')
    await endsOnce(context, next, {
      sent: ['plan: wait:1 | edit:x', 'hello?', 'plan:'],
      states: ['accepted', 'rejected', 'accepted'],
      edits: ['x']
    })
  }
})

const raiseTaskVersions = (by) => (database) =>
  database
    .prepare(
      "UPDATE tasks SET record = json_set(record, '$.version', json_extract(record, '$.version') + ?) WHERE status != 'terminal'"
    )
    .run(by)
const REFUSALS = [
  refusal(
    'a saved task is of a version this worker cannot run',
    (database) => {
      raiseTaskVersions(99)(database)
      return raiseTaskVersions(-99)
    },
    'has saved work that version'
  ),
  refusal(
    'a newer plugin saved the chat in a form this one cannot read',
    (database) => {
      database.exec('UPDATE quirky_owner SET format = format + 1')
      return (again) => again.exec('UPDATE quirky_owner SET format = format - 1')
    },
    'Update the plugin to go on'
  ),
  refusal(
    'the saved session is one of another profile',
    (database) => {
      const { identity } = database.prepare('SELECT identity FROM quirky_owner').get()
      const claim = database.prepare('UPDATE quirky_owner SET identity = ?')
      claim.run(JSON.stringify({ ...JSON.parse(identity), profile: 'another-profile' }))
      return (again) => again.prepare('UPDATE quirky_owner SET identity = ?').run(identity)
    },
    'belongs to another chat, profile or computer'
  ),
  refusal(
    'the plugin was replaced by a release from before owners',
    () => null,
    'saved by a newer version of the Pi Durable plugin than 0.1.1',
    { version: '0.1.1' }
  )
]

const fullDisk = {
  name: 'the disk takes no more, then does again',
  async run(context) {
    const { profile, check } = context
    let host = await profile.startHost()
    await host.openChat()
    await host.send('one')
    await host.until((chat) => said(chat, 1), 'the first answer')
    // The next message starts a new worker, which reads what it is asked to do.
    await host.ask('sweepIdle')
    // In blocks of 512 bytes: less than the database already has, so no file of it can grow.
    profile.drillWorkers({ fileBlocks: 8 })
    await host.send('plan: edit:x', 'on-a-full-disk')
    const words = "This chat's saved session could not be used"
    const chat = await host.until(
      (now) => has(now, words) && now.status !== 'working',
      'the chat to say so'
    )
    check(
      'the message is not called delivered',
      chat.submissions.at(-1).state === 'accepted',
      false
    )
    const workers = new Set((await profile.calls()).map(({ pid }) => pid)).size
    await delay(6_000)
    check(
      'no worker is started again by itself',
      new Set((await profile.calls()).map(({ pid }) => pid)).size,
      workers
    )
    profile.drillWorkers()
    await host.quit()
    host = await profile.startHost()
    await host.connect()
    await host.send('plan: edit:y', 'with-room-again')
    const settled = await host.until(
      (now) =>
        now.status !== 'working' &&
        has(now, 'apply_edit completed') &&
        now.submissions.every(({ state }) => ['accepted', 'rejected'].includes(state)),
      'the chat to go on'
    )
    const states = settled.submissions.map(({ state }) => state)
    await endsOnce(context, host, {
      sent: ['one', 'plan: edit:x', 'plan: edit:y'],
      states,
      edits: states[1] === 'accepted' ? ['x', 'y'] : ['y']
    })
  }
}

const eviction = {
  name: 'an idle worker is put to rest and woken once, with no client',
  async run(context) {
    const { profile, check } = context
    let host = await profile.startHost()
    await host.openChat()
    const text = 'plan: wait:7 | edit:x'
    await host.send(text)
    await eventually(
      profile.schedule,
      (schedule) => schedule?.state === 'waiting',
      'the wait to be saved'
    )
    const folder = await profile.folder()
    const first = (await profile.workerProcess()).pid
    await host.ask('sweepIdle')
    await eventually(
      () => profile.isRunning(first),
      (isRunning) => !isRunning,
      'the worker to rest'
    )
    const resting = await host.read()
    check('the chat says what it waits for', has(resting, 'The agent is waiting until'), true)
    check('and is not shown as working', resting.status, 'idle')
    // From here on nothing asks the host for this chat until its work is done.
    await eventually(
      () => editsIn(folder).length,
      (count) => count > 0,
      'the edit after the wake'
    )
    await eventually(profile.schedule, (schedule) => schedule.state === 'idle', 'the work to end')
    const workers = [...new Set((await profile.calls()).map(({ pid }) => pid))]
    check('one worker woke it', workers.length, 2)
    await host.quit()

    host = await profile.startHost()
    await host.connect()
    await host.send('plan: wait:3 | edit:y')
    await eventually(
      profile.schedule,
      (schedule) => schedule?.state === 'waiting',
      'the second wait'
    )
    await host.quit()
    // A host that starts with nobody connected finds it by itself, before anything asks for a chat.
    host = await profile.startHost()
    await eventually(
      () => editsIn(folder).length,
      (count) => count > 1,
      'the edit after the restart'
    )
    await endsOnce(context, host, { sent: [text, 'plan: wait:3 | edit:y'], edits: ['x', 'y'] })
  }
}

const lateSignal = {
  name: 'a signal that comes while no worker runs is kept',
  async run(context) {
    const { profile, check } = context
    profile.drillWorkers({ ciWaits: true })
    let host = await profile.startHost()
    await host.openChat()
    await host.send('plan: ci:main | edit:x')
    await eventually(
      profile.schedule,
      (schedule) => schedule?.state === 'waiting',
      'the wait for CI'
    )
    await host.ask('sweepIdle')
    check(
      'the chat says it waits',
      has(await host.read(), 'The agent is waiting for something'),
      true
    )
    await host.quit()
    const deliverer = startWorker(await profile.folder(), {
      guarded: true,
      hold: { point: 'ci:before-acknowledgement' }
    })
    await deliverer.started()
    deliverer.request('deliverCi', { status: 'passed' }).catch(() => {})
    await deliverer.held('ci:before-acknowledgement')
    await deliverer.kill()
    host = await profile.startHost()
    await host.until((chat) => said(chat, 1), 'the signal to be used')
    await endsOnce(context, host, { sent: ['plan: ci:main | edit:x'], edits: ['x'] })
  }
}

export const OWNERSHIP_CASES = [
  ...BOUNDARIES.flatMap((boundary) => [kill('worker', boundary), kill('host', boundary)]),
  race,
  lateHost,
  lateCommit,
  expiredLease,
  unreachable,
  ...REFUSALS,
  fullDisk,
  eviction,
  lateSignal
]
