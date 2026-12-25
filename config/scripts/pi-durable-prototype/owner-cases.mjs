const isRunning = (name) => (session) =>
  session.live.some((task) => task.tool === name && task.state === 'running')

const live = {
  name: 'second-owner-while-first-edits',
  interrupts: 'nothing',
  exitPoint: 'none',
  options: { model: { repeatsInterrupted: true }, editPauses: { before: 700 } },
  libraryViolations: { duplicateMutations: 1, simultaneousWriters: 1 },
  async run(host) {
    await host.start()
    await host.send('request-1', 'plan: edit:x')
    await host.reaches(isRunning('apply_edit'), 'the edit to start')
    // Held until the second owner edits too, so the two overlap however long that one takes to start.
    host.worker.signal('SIGSTOP')
    const rival = host.startRival({ editPauses: { before: 2_000 } })
    const { type: event } = await rival.started()
    host.note({ rival: event })
    if (event === 'ready') {
      await rival.request('resume')
      await rival.until(
        (state) => state.toolResults.length > 0 && isRunning('apply_edit')(state),
        'the rival to ask for the edit again'
      )
    }
    host.worker.signal('SIGCONT')
    if (event === 'ready') {
      await rival.until((state) => state.live.length === 0, 'the rival to finish')
    }
    // The first owner's edit lands and it tries to save the result.
    await new Promise((resolve) => setTimeout(resolve, 900))
    host.note({ firstOwner: await probe(host.worker) })
    await host.restart()
  }
}

const bothAccept = {
  name: 'second-owner-while-first-is-idle',
  interrupts: 'nothing',
  exitPoint: 'none',
  libraryViolations: { simultaneousWriters: 1 },
  async run(host) {
    const first = await host.start().then(() => host.worker)
    await host.send('request-1', 'plan: read:notes')
    await host.finished()
    const rival = host.startRival()
    const { type: event } = await rival.started()
    host.note({ rival: event })
    if (event === 'ready') {
      host.follow(rival)
      await host.send('request-2', 'plan: edit:from-second')
      await host.finished()
      host.follow(first)
    }
    await host.send('request-3', 'plan: edit:from-first')
    const firstOwner = await probe(first)
    host.note({ firstOwner })
    if (firstOwner === 'still usable') {
      await host.finished()
    }
    await host.restart()
  }
}

async function probe(worker) {
  try {
    const { result, error } = await worker.request('state')
    return result ? 'still usable' : `failed: ${error.name}`
  } catch {
    return 'exited'
  }
}

const together = {
  name: 'two-owners-start-together',
  interrupts: 'nothing',
  exitPoint: 'none',
  async run(host) {
    const contenders = [host.startRival(), host.startRival()]
    const answers = await Promise.all(contenders.map((contender) => contender.started()))
    const types = answers.map(({ type }) => type).toSorted()
    host.note({ contenders: types })
    const owner = contenders[answers.findIndex(({ type }) => type === 'ready')]
    if (!owner) {
      throw new Error(`neither worker became the owner: ${types.join(', ')}`)
    }
    host.follow(owner)
    await host.send('request-1', 'plan: edit:x')
    await host.finished()
  },
  profiles: ['guarded'],
  rounds: 5
}

const stopped = {
  name: 'first-owner-stopped-not-dead',
  interrupts: 'nothing',
  exitPoint: 'none',
  profiles: ['guarded'],
  async run(host) {
    await host.start()
    await host.send('request-1', 'plan: ci:main')
    host.worker.signal('SIGSTOP')
    const rival = host.startRival()
    host.note({ rival: (await rival.started()).type })
    host.worker.signal('SIGCONT')
    await host.reaches(
      (session) => session.live.some((task) => task.tool === 'run_ci' && task.state === 'sleeping'),
      'the CI wait'
    )
    await host.deliverCi('passed')
    await host.finished()
  }
}

const takeover = {
  name: 'owner-killed-while-rival-waits',
  interrupts: 'file mutation before its receipt',
  exitPoint: 'after the side effect',
  profiles: ['guarded'],
  async run(host) {
    await host.start({ hold: { point: 'edit:after-effect' } })
    const sent = host.send('request-1', 'plan: edit:x')
    await host.worker.held('edit:after-effect')
    host.note({ rivalWhileFrozen: (await host.startRival().started()).type })
    await host.kill()
    await sent
    host.note({ rivalAfterKill: await host.reopen() })
    await host.finished()
  }
}

export const OWNER_CASES = [live, bothAccept, together, stopped, takeover]
