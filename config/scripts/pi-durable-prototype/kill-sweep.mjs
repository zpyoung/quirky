import { ignoreWorkerExit } from './worker-process.mjs'

const PLAN = 'plan: read:notes | edit:one | delegate:edit:two | ci:main | edit:three'
const MAX_KILLS = 4
// Every other kill comes early, while the reopen is still loading, applying a Stop or resending.
const LATEST_KILL_MS = { early: 200, any: 600 }
const LATEST_STOP_MS = 900
const ANSWER_WITHIN_MS = 20_000
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** A small seeded generator, so a failing round can be run again from its number. */
export function seededRandom(seed) {
  let state = (seed + 1) * 2_654_435_761
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 1_013_904_223) >>> 0
    return state / 2 ** 32
  }
}

/** Plays the person and the CI service until the plan ends or the worker dies. */
async function answerEverything(host) {
  const deadline = Date.now() + ANSWER_WITHIN_MS
  while (Date.now() < deadline) {
    const state = (await host.worker.request('state')).result
    if (state.live.some((task) => task.tool === 'run_ci' && task.state === 'sleeping')) {
      await host.deliverCi('passed')
    }
    await host.decide(true)
    const isAnswered = state.answers.length > 0 || state.runFailure !== null
    const isWithdrawn = host.sends.every(({ delivery }) => delivery === 'withdrawn')
    if (state.live.length === 0 && (isAnswered || isWithdrawn)) {
      return
    }
    await pause(5)
  }
}

/** Opens and drives the session until it is killed, and says which of the two the kill hit. */
async function killAfter(host, delay) {
  const life = { killedAfterMs: delay, during: 'reopen' }
  const lived = host
    .reopen()
    .then(() => {
      life.during = 'run'
      return answerEverything(host)
    })
    .catch(ignoreWorkerExit)
  await pause(delay)
  await Promise.all([host.kill(), lived])
  return life
}

/**
 * Kills the worker at arbitrary moments the test did not choose, a reopen included, then lets it
 * finish. In every third round a person also presses Stop at an arbitrary moment. The same rounds
 * without the guards are the control: they have to go wrong for the guarded zero to count.
 */
export function createKillSweep(rounds) {
  return Array.from({ length: rounds }, (_, round) => ({
    name: `kill-anywhere-${round + 1}`,
    interrupts: 'anything',
    exitPoint: 'arbitrary',
    profiles: ['guarded', 'unguarded-control'],
    options: {
      approvals: true,
      receiptLookup: round % 2 === 0,
      editPauses: { before: 10, after: 80 },
      model: { repeatsInterrupted: true, tokensPerSecond: 400 }
    },
    async run(host) {
      const random = seededRandom(round)
      const kills = 1 + Math.floor(random() * MAX_KILLS)
      const stopAfterMs = round % 3 === 2 ? Math.floor(random() * LATEST_STOP_MS) : null
      // Saved with no worker running, so the first process to open the session hands it over.
      await host.send('request-1', PLAN, { lost: true })
      const stopped = stopAfterMs === null ? null : pause(stopAfterMs).then(() => host.stop())
      const lives = []
      for (let kill = 0; kill < kills; kill += 1) {
        const latest = kill % 2 === 1 ? LATEST_KILL_MS.early : LATEST_KILL_MS.any
        lives.push(await killAfter(host, Math.floor(random() * latest)))
      }
      host.note({ stopAfterMs, lives })
      await host.reopen()
      await Promise.all([answerEverything(host), stopped])
      await host.finished()
    }
  }))
}
