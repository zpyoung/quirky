import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BEFORE_OPENING, eventually } from './chat-host.mjs'
import {
  editsIn,
  endsOnce,
  has,
  isSettled,
  lastLook,
  repeated,
  said,
  statesOf,
  texts
} from './chat-outcome-checks.mjs'
import { startWorker } from './worker-process.mjs'

// Two hosts on one chat. The app allows one for each profile, so only a script gets this far.

const A = 'plan: edit:a'
const B = 'plan: edit:b'
const EDIT_NOT_MADE = (text) => text === 'apply_edit failed' || text === 'apply_edit interrupted'

/** The most workers that were alive at once, looked at every few milliseconds until `end`. */
function watchWorkers(profile) {
  let isWatching = true
  let mostAtOnce = 0
  const watched = (async () => {
    while (isWatching) {
      const pids = new Set((await profile.calls()).map(({ pid }) => pid))
      mostAtOnce = Math.max(mostAtOnce, [...pids].filter(profile.isRunning).length)
      await delay(10)
    }
  })()
  return {
    async end() {
      isWatching = false
      await watched
      return mostAtOnce
    }
  }
}

/** Where the first host's worker is when the second host's message takes the chat from it. */
const TAKEOVERS = [
  {
    at: 'before the worker has the first message',
    point: BEFORE_OPENING,
    states: ['accepted', 'rejected', 'accepted', 'accepted'],
    sent: ['one', A, B, A],
    edits: ['b', 'a']
  },
  {
    at: 'before the first message is saved',
    point: 'input:before-commit',
    states: ['accepted', 'rejected', 'accepted'],
    edits: ['b']
  },
  { at: 'before the first edit is noted', point: 'edit:before-intent', edits: ['b'], fails: true },
  { at: 'before the first edit', point: 'edit:before-effect', edits: [], asks: true },
  {
    at: 'after the first edit, before its receipt',
    point: 'edit:after-effect',
    edits: ['a'],
    asks: true
  },
  { at: 'after the first edit', point: 'edit:after-receipt', edits: ['a', 'b'] }
]

const takeover = ({
  at,
  point,
  sent = ['one', A, B],
  states = sent.map(() => 'accepted'),
  edits,
  asks = false,
  fails = false
}) => ({
  name: `a second host's message is taken ${at}`,
  async run(context) {
    const { profile, check } = context
    const first = await profile.startHost()
    await first.openChat()
    await first.send('one')
    await first.until((chat) => said(chat, 1), 'the first answer')
    // The next message starts a new worker, which reads what it is asked to do.
    await profile.restWorker(first)
    profile.drillWorkers({ hold: { point } })
    check('the first host took its message', (await first.send(A, 'from-a')).result.ok, true)
    const replaced = await profile.frozenAt(point)
    profile.drillWorkers()
    // It reads the chat only now, so nothing it knows is out of date.
    const second = await profile.startHost()
    await second.connect()
    const { runtimeFence, leaseDeadlineAt } = profile.lease()
    check("the first host's lease has not run out", leaseDeadlineAt > Date.now(), true)
    const reply = await second.send(B, 'from-b')
    check('the second host took its message', reply.result.ok, true)
    const settled = await second.until(
      (chat) =>
        isSettled(chat) &&
        statesOf(chat).length === states.length &&
        ((!fails && !asks) || texts(chat, 'tool').some(EDIT_NOT_MADE)) &&
        said(chat, states.filter((state) => state === 'accepted').length),
      'both messages to settle'
    )
    check('every message is accounted for', statesOf(settled), states)
    check('the worker of the first host was ended', profile.isRunning(replaced), false)
    check('the first host still runs', profile.isRunning(first.pid), true)
    check('a person is asked about an unproven edit', has(settled, 'Was this edit'), asks)
    if (at === 'after the first edit') {
      // The edit was made and receipted: its row may read interrupted, but never failed.
      check(
        'a made edit is not shown as failed',
        texts(settled, 'tool').includes('apply_edit failed'),
        false
      )
    } else {
      check(
        'an edit that never began is shown as failed',
        texts(settled, 'tool').some(EDIT_NOT_MADE),
        fails || asks
      )
    }
    const { fence } = settled
    check('the second host has a later fence', fence > runtimeFence, true)
    const { pid } = await profile.workerProcess()
    await delay(2_000)
    check(
      'the first host did not take the chat back',
      [(await profile.workerProcess()).pid, profile.isRunning(pid)],
      [pid, true]
    )
    await first.kill()
    await endsOnce(context, second, { sent, states, edits })
  }
})

const refusedSend = {
  name: 'a second host that read the chat too early may not send',
  async run(context) {
    const { profile, check } = context
    const first = await profile.startHost()
    await first.openChat()
    await first.send('one')
    await first.until((chat) => said(chat, 1), 'the first answer')
    const second = await profile.startHost()
    await second.connect()
    await second.until((chat) => said(chat, 1), 'the second host to read the chat')
    const text = 'plan: wait:2 | edit:a'
    await first.send(text)
    await first.until((chat) => has(chat, 'wait running'), 'the wait')
    const { runtimeFence } = profile.lease()
    const { pid } = await profile.workerProcess()
    const { ok, refusal } = (await second.send(B, 'from-b')).result
    check(
      'the message is refused before it is recorded',
      { ok, reason: refusal?.details.reason },
      { ok: false, reason: 'journalWriteFailed' }
    )
    await first.until((chat) => said(chat, 2), 'the first host to finish')
    check('the running worker was left alone', (await profile.workerProcess()).pid, pid)
    check('and so was the lease', profile.lease().runtimeFence, runtimeFence)
    await second.kill()
    await endsOnce(context, first, { sent: ['one', text], edits: ['a'] })
  }
}

/**
 * Nothing decides who wins here, so the outcome is held against what each host answered. The cases
 * above each force one way it can go. Where both start a worker, the session's lock can refuse
 * both, and the chat then says that neither message was delivered.
 */
const race = (name, isRested) => ({
  name,
  async run(context) {
    const { profile, check, note } = context
    const hosts = [await profile.startHost()]
    await hosts[0].openChat()
    await hosts[0].send('one')
    await hosts[0].until((chat) => said(chat, 1), 'the first answer')
    if (isRested) {
      await profile.restWorker(hosts[0])
    }
    hosts.push(await profile.startHost())
    await hosts[1].connect()
    const watch = watchWorkers(profile)
    const names = ['from-a', 'from-b']
    const replies = await Promise.all([hosts[0].send(A, names[0]), hosts[1].send(B, names[1])])
    const taken = names.filter((_, index) => replies[index].result.ok)
    note(`Taken: ${taken.map((name) => `the message ${name}`).join(' and ') || 'neither message'}`)
    await delay(6_000)
    check('at most one worker ran at any moment', (await watch.end()) <= 1, true)
    check('at least one message was taken', taken.length > 0, true)
    await hosts[0].kill()
    let settledAt = Infinity
    const chat = await lastLook(
      context,
      hosts[1],
      (now) => {
        // A message no worker got is sent again right after the last one is answered.
        const isDone = isSettled(now) && now.submissions.some(({ text }) => text === 'plan:')
        settledAt = isDone ? Math.min(settledAt, Date.now()) : Infinity
        return Date.now() - settledAt > 1_500
      },
      'every message to settle'
    )
    const recorded = chat.submissions.map(({ id }) => profile.nameOf(id))
    check(
      'a message is in the chat exactly if its host took it',
      names.filter((sender) => recorded.includes(sender)),
      taken
    )
    check('every recorded message is shown', texts(chat, 'user').length, recorded.length)
    const accepted = chat.submissions.filter(({ state }) => state === 'accepted')
    check('no message was delivered twice', repeated(accepted.map(({ text }) => text)), [])
    const wanted = accepted.flatMap(({ text }) => /edit:(.)$/.exec(text)?.[1] ?? [])
    const made = editsIn(await profile.folder())
    check('no edit was made twice', repeated(made), [])
    check(
      'no edit was made for a message that was not delivered',
      made.filter((edit) => !wanted.includes(edit)),
      []
    )
    const failed = texts(chat, 'tool').filter(EDIT_NOT_MADE).length
    check(
      'the chat shows every edit that was not made as failed',
      failed >= wanted.length - made.length,
      true
    )
  }
})

const dueForBoth = {
  name: 'two hosts start together on work that is due',
  async run(context) {
    const { profile, check } = context
    const dead = await profile.startHost()
    await dead.openChat()
    const text = 'plan: wait:2 | edit:a'
    await dead.send(text)
    await eventually(
      profile.schedule,
      (schedule) => schedule?.state === 'waiting',
      'the wait to be saved'
    )
    await dead.kill()
    await delay(2_000)
    const watch = watchWorkers(profile)
    // Nobody connects to either; each finds the work when it starts.
    const [host, other] = await Promise.all([profile.startHost(), profile.startHost()])
    await eventually(profile.schedule, (schedule) => schedule.state === 'idle', 'the work to end')
    // Longer than either host waits before it looks at saved work again.
    await delay(6_000)
    check('at most one worker ran at any moment', (await watch.end()) <= 1, true)
    const workers = new Set((await profile.calls()).map(({ pid }) => pid))
    check('one worker took the work up', workers.size, 2)
    await other.kill()
    await endsOnce(context, host, { sent: [text], edits: ['a'] })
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

export const TWO_HOST_CASES = [
  refusedSend,
  ...TAKEOVERS.map(takeover),
  race('two hosts send to one chat at the same moment', false),
  race('two hosts send at the same moment while no worker runs', true),
  dueForBoth,
  lateHost,
  lateCommit
]
