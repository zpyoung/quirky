import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BEFORE_OPENING, eventually, SESSION } from './chat-host.mjs'
import { APPROVED_MODEL_CHAT_CASES } from './approved-model-chat-cases.mjs'
import { editsIn, endsOnce, has, said, statesOf, texts } from './chat-outcome-checks.mjs'
import { CUT_OFF_ANSWER_CASES } from './cut-off-answer-cases.mjs'
import { TWO_HOST_CASES } from './two-host-cases.mjs'
import { startWorker } from './worker-process.mjs'

// What has to hold when a host or its worker dies, sleeps, is replaced or finds a disk it cannot
// use. Every process here is a real one, and every kill is a SIGKILL.

const digestOf = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

const EDIT = 'plan: edit:x'
const WAIT = 'plan: wait:1 | edit:x'
const STOPPED = { text: 'plan: wait:600', stops: true, edits: [], requests: 3 }
/**
 * Where each kill lands, and what the chat says about the message it was sent with. `requests` is
 * how often the model is asked in the whole case: once for `one`, once for each step of the plan
 * and its answer, once for the last look, and once more where a kill cut a request short.
 */
const BOUNDARIES = [
  {
    at: 'provider commit, before the message is saved',
    point: 'input:before-commit',
    text: EDIT,
    state: 'rejected',
    edits: [],
    requests: 2
  },
  {
    at: 'provider commit, after the message is saved',
    point: 'input:before-acknowledgement',
    text: EDIT,
    edits: ['x'],
    requests: 4
  },
  {
    at: 'model request, before the answer',
    point: 'model:requested',
    text: EDIT,
    edits: ['x'],
    requests: 5
  },
  {
    at: 'model request, before the answer is saved',
    point: 'model:answered',
    text: EDIT,
    edits: ['x'],
    requests: 5
  },
  {
    at: 'tool result, before the edit',
    point: 'edit:before-effect',
    text: EDIT,
    edits: [],
    asks: true,
    requests: 4
  },
  {
    at: 'tool result, before its receipt',
    point: 'edit:after-effect',
    text: EDIT,
    edits: ['x'],
    asks: true,
    requests: 4
  },
  {
    at: 'tool result, after its receipt',
    point: 'edit:after-receipt',
    text: EDIT,
    edits: ['x'],
    requests: 4
  },
  { at: 'cancellation, before the save', point: 'stop:before-commit', ...STOPPED },
  { at: 'cancellation, after the save', point: 'stop:before-acknowledgement', ...STOPPED },
  {
    at: 'wake, before the sleep',
    point: 'wait:before-sleep',
    text: WAIT,
    edits: ['x'],
    requests: 5
  },
  { at: 'wake, after it', point: 'wait:after-wake', text: WAIT, edits: ['x'], requests: 5 }
]

const kill = (who, { at, point, text, state = 'accepted', edits, asks, stops, requests }) => ({
  name: `${who} killed: ${at}`,
  async run(context) {
    const { profile, check } = context
    let host = await profile.startHost()
    await host.openChat()
    await host.send('one')
    await host.until((chat) => said(chat, 1), 'the first answer')
    // The next message starts a new worker, which reads what it is asked to do.
    await profile.restWorker(host)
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
          (said(chat, 2) && (!asks || has(chat, 'Was this edit applied? pending')))),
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
    await endsOnce(context, host, {
      sent: ['one', text],
      edits,
      states: ['accepted', state],
      requests
    })
    check('the first worker is gone', profile.isRunning(frozen), false)
  }
})

/** The host's own save: its journal takes a message before any worker hears of it. */
const killBeforeJournal = {
  name: 'host killed: journal admission, before the save',
  async run(context) {
    const { profile, check } = context
    let host = await profile.startHost()
    await host.openChat()
    await host.send('one')
    await host.until((chat) => said(chat, 1), 'the first answer')
    await profile.restWorker(host)
    const unlock = profile.lockJournal()
    host.send(EDIT, 'cut-short').catch(() => {})
    await delay(500)
    // SQLite waits for the lock on the host's one thread, so a host at its save answers nothing.
    const answered = host.ask('isRegistered').catch(() => {})
    check(
      'the host was at its save',
      await Promise.race([answered, delay(500, 'silent')]),
      'silent'
    )
    await host.kill()
    unlock()
    host = await profile.startHost()
    await host.connect()
    check('nothing of the message is left', statesOf(await host.read()), ['accepted'])
    const again = (await host.send(EDIT, 'cut-short')).result
    check('asking again with the same id sends it', [again.ok, again.replayed], [true, false])
    await host.until((chat) => said(chat, 2), 'the answer')
    await endsOnce(context, host, { sent: ['one', EDIT], edits: ['x'], requests: 4 })
  }
}

const killAfterJournal = (who) => ({
  name: `${who} killed: journal admission, after the save`,
  async run(context) {
    const { profile, check } = context
    let host = await profile.startHost()
    await host.openChat()
    await host.send('one')
    await host.until((chat) => said(chat, 1), 'the first answer')
    await profile.restWorker(host)
    profile.drillWorkers({ hold: { point: BEFORE_OPENING } })
    await host.send(EDIT, 'cut-short')
    const frozen = await profile.frozenAt(BEFORE_OPENING)
    check('the journal has the message', statesOf(await host.read()), ['accepted', 'pending'])
    profile.drillWorkers()
    if (who === 'worker') {
      process.kill(frozen, 'SIGKILL')
    } else {
      await host.kill()
      host = await profile.startHost()
      await host.connect()
    }
    await host.until((chat) => statesOf(chat).at(-1) === 'rejected', 'the message to settle')
    // A chat that saw the start fail asks the person to send it again. One that lost its host
    // keeps the message as a queued card.
    const requeued = who === 'host' ? [EDIT] : []
    await endsOnce(context, host, {
      sent: ['one', EDIT],
      states: ['accepted', 'rejected'],
      requeued,
      edits: requeued.map(() => 'x'),
      requests: 2 + requeued.length * 2
    })
    check('the first worker is gone', profile.isRunning(frozen), false)
  }
})

/** Its output ends a moment before its exit is seen, and the second message comes in between. */
const sentAfterDeath = {
  name: 'worker killed with two messages waiting for it',
  async run(context) {
    const { profile, check } = context
    const host = await profile.startHost()
    await host.openChat()
    await host.send('one')
    const { worker } = await host.until((chat) => said(chat, 1), 'the first answer')
    process.kill(worker, 'SIGSTOP')
    await host.send('given to it', 'first')
    await host.until((chat) => chat.submissions.length === 2, 'the first message')
    await host.send('still waiting', 'second')
    process.kill(worker, 'SIGKILL')
    const chat = await host.until((now) => said(now, 2), 'the next worker to answer')
    // The next worker can tell that the first message was never saved.
    check('each message has its answer', statesOf(chat), ['accepted', 'rejected', 'accepted'])
  }
}

/**
 * A worker no lease names, as one whose host died before it saved the process id. Its own note of
 * who runs the session is all the next host has.
 */
const unnamedWorker = {
  name: 'a worker that no lease names still runs when a host opens the chat',
  async run(context) {
    const { profile, check } = context
    const first = await profile.startHost()
    await first.openChat()
    await first.send('plan: wait:1 | edit:x')
    await first.until((chat) => has(chat, 'wait running'), 'the wait')
    await first.quit()
    const point = 'edit:before-effect'
    const orphan = startWorker(await profile.folder(), { guarded: true, hold: { point } })
    await orphan.started()
    orphan.request('resume').catch(() => {})
    await orphan.held(point)
    check('no lease names it', profile.lease().ownerProcess?.pid === orphan.pid, false)
    const next = await profile.startHost()
    const chat = await next.until(
      (now) => has(now, 'Was this edit applied? pending'),
      'the next host to go on'
    )
    check('it was ended', profile.isRunning(orphan.pid), false)
    check('the chat was not refused', has(chat, 'has not ended'), false)
    await endsOnce(context, next, { sent: ['plan: wait:1 | edit:x'], edits: [] })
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
    await profile.restWorker(host)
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
    await profile.restWorker(host)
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
    await profile.restWorker(host)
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
  killBeforeJournal,
  killAfterJournal('worker'),
  killAfterJournal('host'),
  ...BOUNDARIES.flatMap((boundary) => [kill('worker', boundary), kill('host', boundary)]),
  ...CUT_OFF_ANSWER_CASES,
  ...TWO_HOST_CASES,
  sentAfterDeath,
  unnamedWorker,
  expiredLease,
  unreachable,
  ...REFUSALS,
  fullDisk,
  eviction,
  lateSignal,
  ...APPROVED_MODEL_CHAT_CASES
]
