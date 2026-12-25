import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const EDIT_ONCE = 'plan: edit:x'
const hasTool = (name, state) => (session) =>
  session.live.some((task) => task.tool === name && task.state === state)
const calledProvider = (host, times) => () =>
  host.world.calls().filter((call) => call.kind === 'provider.call').length >= times

/** Sends one plan, kills the worker frozen at `point`, reopens the same files and lets it settle. */
const killAt =
  (point, plan, { settle } = {}) =>
  async (host) => {
    await host.start({ hold: { point } })
    const sent = host.send('request-1', plan)
    await host.killAt(point)
    await sent
    await host.reopen()
    await settle?.(host)
    await host.finished()
  }

const deliverCiOnce = async (host) => {
  await host.reaches(hasTool('run_ci', 'sleeping'), 'the CI wait')
  await host.deliverCi('passed')
}

/** Kills an idle worker whose only work is parked, which is not a moment the worker chose. */
const killWhileParked = (plan, tool, afterwards) => async (host) => {
  await host.start()
  await host.send('request-1', plan)
  await host.reaches(hasTool(tool, 'sleeping'), `${tool} to park`)
  await host.kill()
  await host.reopen()
  await host.reaches(hasTool(tool, 'sleeping'), `${tool} to stay parked`)
  await afterwards(host)
  await host.finished()
}

const stopWhileCiWaits = (point, killReopenAt) => async (host) => {
  await host.start({ hold: { point } })
  await host.send('request-1', 'plan: ci:main | edit:x')
  await host.reaches(hasTool('run_ci', 'sleeping'), 'the CI wait')
  const stopped = host.stop()
  await host.killAt(point)
  await stopped
  if (killReopenAt) {
    await host.reopenAndKillAt(killReopenAt)
  }
  await host.reopen()
  await host.finishedOrParked()
  // The build may still report: a stopped run must not continue on it.
  await host.deliverCi('passed')
  await host.finished()
}

/** What a kill leaves when it falls in the moment SQLite makes the session file. */
function leaveCreationUnfinished(directory) {
  const other = join(directory, 'unfinished.sqlite')
  const database = new DatabaseSync(other)
  // So small a cache writes pages to the file before the commit, with the journal that undoes them.
  database.exec('PRAGMA cache_size = 1; BEGIN; CREATE TABLE unfinished (text)')
  database.exec("INSERT INTO unfinished SELECT hex(zeroblob(2000)) FROM json_each('[1,2,3,4,5,6]')")
  copyFileSync(other, join(directory, 'session.sqlite'))
  copyFileSync(`${other}-journal`, join(directory, 'session.sqlite-journal'))
  database.close()
}

const input = [
  {
    name: 'killed-while-the-file-is-made',
    interrupts: 'nothing',
    exitPoint: 'before any work',
    profiles: ['guarded'],
    async run(host) {
      leaveCreationUnfinished(host.directory)
      await host.start()
      await host.send('request-1', EDIT_ONCE)
      await host.finished()
    }
  },
  {
    name: 'input-before-commit',
    interrupts: 'input',
    exitPoint: 'before intent',
    run: killAt('input:before-commit', EDIT_ONCE)
  },
  {
    name: 'input-before-acknowledgement',
    interrupts: 'input',
    exitPoint: 'before acknowledgement',
    run: killAt('input:before-acknowledgement', EDIT_ONCE)
  },
  {
    name: 'input-killed-again-while-resending',
    interrupts: 'input',
    exitPoint: 'before acknowledgement',
    async run(host) {
      await host.start({ hold: { point: 'input:before-commit' } })
      const sent = host.send('request-1', EDIT_ONCE)
      await host.killAt('input:before-commit')
      await sent
      await host.reopenAndKillAt('input:before-acknowledgement')
      await host.reopen()
      await host.finished()
    }
  },
  {
    name: 'input-never-delivered',
    interrupts: 'input',
    exitPoint: 'before intent',
    async run(host) {
      await host.start()
      await host.send('request-1', EDIT_ONCE, { lost: true })
      await host.kill()
      await host.reopen()
      await host.finished()
    }
  },
  {
    name: 'steer-before-acknowledgement',
    interrupts: 'input',
    exitPoint: 'before acknowledgement',
    async run(host) {
      await host.start({ hold: { point: 'input:before-acknowledgement', occurrence: 2 } })
      await host.send('request-1', 'plan: ci:main')
      await host.reaches(hasTool('run_ci', 'sleeping'), 'the CI wait')
      const steer = host.send('request-2', 'Use the other branch', { whenBusy: 'steer' })
      await host.killAt('input:before-acknowledgement')
      await steer
      await host.reopen()
      await deliverCiOnce(host)
      await host.finished()
    }
  },
  {
    name: 'equal-messages-with-their-own-ids',
    interrupts: 'input',
    exitPoint: 'before acknowledgement',
    async run(host) {
      await host.start({ hold: { point: 'input:before-acknowledgement', occurrence: 2 } })
      await host.send('request-1', 'Same words')
      const second = host.send('request-2', 'Same words')
      await host.killAt('input:before-acknowledgement')
      await second
      await host.reopen()
      await host.finished()
    }
  },
  {
    name: 'receipts-read-while-no-worker-runs',
    interrupts: 'input',
    exitPoint: 'before acknowledgement',
    profiles: ['guarded'],
    async run(host) {
      await host.start({ hold: { point: 'input:before-acknowledgement', occurrence: 2 } })
      await host.send('request-1', 'plan: ci:main')
      await host.reaches(hasTool('run_ci', 'sleeping'), 'the CI wait')
      const sent = host.send('request-2', 'Saved, never acknowledged')
      await host.killAt('input:before-acknowledgement')
      await sent
      await host.send('request-3', 'Never delivered', { lost: true })
      const receipts = await host.readReceipts()
      host.note({ receipts: receipts.map(({ requestId, status }) => `${requestId}: ${status}`) })
      await host.reopen()
      await deliverCiOnce(host)
      await host.finished()
    }
  },
  {
    name: 'request-id-reused-for-another-message',
    interrupts: 'nothing',
    exitPoint: 'none',
    libraryViolations: { silentInputLoss: 1 },
    async run(host) {
      await host.start()
      await host.send('request-1', EDIT_ONCE)
      await host.finished()
      await host.send('request-1', 'A different message')
      await host.finished()
    }
  }
]

const model = [
  {
    name: 'model-requested',
    interrupts: 'model streaming',
    exitPoint: 'after intent',
    run: killAt('model:requested', 'plan: stream')
  },
  {
    name: 'model-streaming',
    interrupts: 'model streaming',
    exitPoint: 'after the side effect',
    async run(host) {
      await host.start({ model: { tokensPerSecond: 40 } })
      await host.send('request-1', 'plan: stream')
      await host.reaches(calledProvider(host, 1), 'the first request')
      // Longer than the library's one-second bound on saving partial output.
      await new Promise((resolve) => setTimeout(resolve, 1_600))
      await host.kill()
      await host.reopen()
      await host.finished()
    }
  },
  {
    name: 'model-killed-until-retries-end',
    interrupts: 'model streaming',
    exitPoint: 'after intent',
    async run(host) {
      const hold = { point: 'model:requested' }
      await host.start({ hold })
      const sent = host.send('request-1', 'plan: stream')
      await host.killAt('model:requested')
      await sent
      for (let retry = 0; retry < 3; retry += 1) {
        await host.reopen({ hold })
        await host.killAt('model:requested')
      }
      await host.reopen()
      await host.finished()
    }
  }
]

const tools = [
  {
    name: 'safe-read',
    interrupts: 'safe read',
    exitPoint: 'after the side effect',
    run: killAt('read:running', 'plan: read:notes')
  },
  {
    name: 'edit-before-effect',
    interrupts: 'file mutation before its receipt',
    exitPoint: 'after intent',
    run: killAt('edit:before-effect', EDIT_ONCE)
  },
  {
    name: 'edit-after-effect',
    interrupts: 'file mutation before its receipt',
    exitPoint: 'after the side effect',
    run: killAt('edit:after-effect', EDIT_ONCE)
  },
  {
    name: 'edit-after-effect-model-asks-again',
    interrupts: 'file mutation before its receipt',
    exitPoint: 'after the side effect',
    options: { model: { repeatsInterrupted: true } },
    libraryViolations: { duplicateMutations: 1 },
    run: killAt('edit:after-effect', EDIT_ONCE)
  },
  {
    name: 'edit-after-effect-receipt-found',
    interrupts: 'file mutation before its receipt',
    exitPoint: 'after the side effect',
    options: { receiptLookup: true, model: { repeatsInterrupted: true } },
    profiles: ['guarded'],
    run: killAt('edit:after-effect', EDIT_ONCE)
  },
  {
    name: 'edit-before-effect-receipt-absent',
    interrupts: 'file mutation before its receipt',
    exitPoint: 'after intent',
    options: { receiptLookup: true, model: { repeatsInterrupted: true } },
    profiles: ['guarded'],
    run: killAt('edit:before-effect', EDIT_ONCE)
  },
  {
    name: 'edit-settled-by-a-person',
    interrupts: 'file mutation before its receipt',
    exitPoint: 'after the side effect',
    profiles: ['guarded'],
    async run(host) {
      await killAt('edit:after-effect', EDIT_ONCE)(host)
      await host.send('request-2', 'plan: edit:blocked')
      await host.finished()
      host.note({ settledEdits: await host.settleEdits(true) })
      await host.kill()
      await host.reopen()
      await host.send('request-3', 'plan: edit:y')
      await host.finished()
    }
  },
  {
    name: 'edit-after-receipt',
    interrupts: 'file mutation after its receipt',
    exitPoint: 'before acknowledgement',
    options: { model: { repeatsInterrupted: true }, receiptLookup: true },
    profiles: ['guarded'],
    run: killAt('edit:after-receipt', EDIT_ONCE)
  },
  {
    name: 'ci-after-trigger',
    interrupts: 'sleeping CI wait',
    exitPoint: 'after the side effect',
    run: killAt('ci:after-trigger', 'plan: ci:main', { settle: deliverCiOnce })
  },
  {
    name: 'ci-parked',
    interrupts: 'sleeping CI wait',
    exitPoint: 'after intent',
    run: killWhileParked('plan: ci:main', 'run_ci', (host) => host.deliverCi('passed'))
  },
  {
    name: 'ci-result-before-acknowledgement',
    interrupts: 'sleeping CI wait',
    exitPoint: 'before acknowledgement',
    async run(host) {
      const point = 'ci:before-acknowledgement'
      await host.start({ hold: { point } })
      await host.send('request-1', 'plan: ci:main | edit:x')
      await host.reaches(hasTool('run_ci', 'sleeping'), 'the CI wait')
      const delivered = host.deliverCi('passed').catch(() => 'unknown')
      await host.killAt(point)
      await delivered
      await host.reopen()
      // Nobody knows whether it arrived, so the CI service sends it again.
      await host.deliverCi('passed')
      await host.finished()
    }
  }
]

const approval = [
  {
    name: 'approval-parked-then-allowed',
    interrupts: 'pending approval',
    exitPoint: 'before intent',
    options: { approvals: true },
    run: killWhileParked(EDIT_ONCE, 'apply_edit', (host) => host.decide(true))
  },
  {
    name: 'approval-parked-then-refused',
    interrupts: 'pending approval',
    exitPoint: 'before intent',
    options: { approvals: true },
    run: killWhileParked(EDIT_ONCE, 'apply_edit', (host) => host.decide(false))
  },
  {
    name: 'approval-before-acknowledgement',
    interrupts: 'pending approval',
    exitPoint: 'before acknowledgement',
    options: { approvals: true },
    async run(host) {
      const point = 'approval:before-acknowledgement'
      await host.start({ hold: { point } })
      await host.send('request-1', EDIT_ONCE)
      await host.reaches(hasTool('apply_edit', 'sleeping'), 'the approval')
      const decided = host.decide(true)
      await host.killAt(point)
      await decided
      await host.reopen()
      await host.decide(true)
      await host.finished()
    }
  }
]

const child = [
  {
    name: 'child-created',
    interrupts: 'child execution',
    exitPoint: 'after intent',
    run: killAt('child:created', 'plan: delegate:edit:x')
  },
  {
    name: 'child-edit-after-effect',
    interrupts: 'child execution',
    exitPoint: 'after the side effect',
    run: killAt('edit:after-effect', 'plan: delegate:edit:x')
  },
  {
    name: 'child-edit-parent-asks-again',
    interrupts: 'child execution',
    exitPoint: 'after the side effect',
    options: { model: { repeatsInterrupted: true } },
    libraryViolations: { duplicateMutations: 1 },
    run: killAt('edit:after-effect', 'plan: delegate:edit:x')
  }
]

const cancel = [
  {
    name: 'stop-before-commit',
    interrupts: 'cancel',
    exitPoint: 'before intent',
    libraryViolations: { unauthorizedReplays: 1 },
    run: stopWhileCiWaits('stop:before-commit')
  },
  {
    name: 'stop-killed-again-before-it-is-applied',
    interrupts: 'cancel',
    exitPoint: 'before intent',
    profiles: ['guarded'],
    run: stopWhileCiWaits('stop:before-commit', 'stop:before-commit')
  },
  {
    name: 'stop-killed-again-while-applied',
    interrupts: 'cancel',
    exitPoint: 'after intent',
    profiles: ['guarded'],
    run: stopWhileCiWaits('stop:before-commit', 'stop:in-cancel')
  },
  {
    name: 'stop-before-a-lost-message-is-sent-again',
    interrupts: 'cancel',
    exitPoint: 'before intent',
    libraryViolations: { unauthorizedReplays: 1 },
    async run(host) {
      const point = 'input:before-commit'
      await host.start({ hold: { point } })
      const sent = host.send('request-1', EDIT_ONCE)
      await host.killAt(point)
      await sent
      await host.stop()
      await host.reopen()
      await host.finished()
    }
  },
  {
    name: 'stop-while-cancelling',
    interrupts: 'cancel',
    exitPoint: 'after intent',
    run: stopWhileCiWaits('stop:in-cancel')
  },
  {
    name: 'stop-before-acknowledgement',
    interrupts: 'cancel',
    exitPoint: 'before acknowledgement',
    run: stopWhileCiWaits('stop:before-acknowledgement')
  },
  {
    name: 'stop-after-edit-effect',
    interrupts: 'nothing',
    exitPoint: 'none',
    options: { editPauses: { after: 400 } },
    libraryViolations: { unreportedUnknowns: 1 },
    async run(host) {
      await host.start()
      await host.send('request-1', EDIT_ONCE)
      await host.reaches(() => host.world.edits().length === 1, 'the edit')
      await host.stop()
      await host.finished()
    }
  }
]

export const RECOVERY_CASES = [...input, ...model, ...tools, ...approval, ...child, ...cancel]
