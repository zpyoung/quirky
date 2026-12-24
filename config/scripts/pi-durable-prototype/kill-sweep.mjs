const PLAN = 'plan: read:notes | edit:one | delegate:edit:two | ci:main | edit:three'
const MAX_KILLS = 4
const LATEST_KILL_MS = 400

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
  for (;;) {
    let state
    try {
      state = (await host.worker.request('state')).result
      if (state.live.some((task) => task.tool === 'run_ci' && task.state === 'sleeping')) {
        await host.deliverCi('passed')
      }
    } catch {
      return
    }
    await host.decide(true)
    if (state.live.length === 0 && state.answers.length > 0) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/**
 * Kills the worker at arbitrary moments the test did not choose, then lets it finish. The same
 * rounds without the guards are the control: they have to go wrong for the guarded zero to count.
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
      const killedAfterMs = []
      await host.start()
      let sent = host.send('request-1', PLAN)
      for (let kill = 0; kill < kills; kill += 1) {
        const driven = answerEverything(host)
        const delay = Math.floor(random() * LATEST_KILL_MS)
        killedAfterMs.push(delay)
        await new Promise((resolve) => setTimeout(resolve, delay))
        await host.kill()
        await Promise.all([sent, driven])
        sent = Promise.resolve()
        await host.reopen()
      }
      host.note({ killedAfterMs })
      await answerEverything(host)
      await host.quiet()
    }
  }))
}
