import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { PiDurableToolExecutor } from '../../../src/main/pi-durable/durable-tool-executor.ts'
import { PiDurableToolReceipts } from '../../../src/main/pi-durable/durable-tool-receipts.ts'
import {
  PiDurableToolScopeResolver,
  durableScopeKey
} from '../../../src/main/pi-durable/durable-tool-scope.ts'
import { PluginOwnerApprovalBroker } from '../../../src/main/plugins/plugin-owner-approvals.ts'
import { startWorker } from './worker-process.mjs'

const { values: options } = parseArgs({ options: { out: { type: 'string' } } })
const results = []

function check(name, condition, detail) {
  results.push({ name, passed: condition === true, detail: String(detail ?? '') })
  if (condition !== true) {
    console.error(`FAIL ${name}: ${detail}`)
  }
}

/**
 * One drill host: the shipped worker as a drill with host tools, this process as the execution
 * host running the real executor over a temporary workspace. The owner approves every write the
 * worker parks, unless the case says otherwise.
 */
async function openHost({ verdicts = [], approve = true, wakeDelayMs = 10 } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'quirky-scoped-tools-'))
  const workspace = join(base, 'workspace')
  const sessionDir = join(base, 'session')
  await mkdir(workspace, { recursive: true })
  await mkdir(sessionDir, { recursive: true })
  const receipts = new PiDurableToolReceipts(sessionDir)
  const state = {
    active: true,
    verifyCalls: 0,
    correctionGrants: 0,
    approvals: [],
    childEvents: [],
    wakeDelayMs,
    holdDelivery: false,
    lastApproval: null
  }
  const broker = new PluginOwnerApprovalBroker()
  const resolver = new PiDurableToolScopeResolver(
    {
      hostId: 'local',
      resolveWorkspacePath: async () => workspace,
      projectKey: async () => 'folder:drill-workspace'
    },
    'folder:drill-workspace'
  )
  const executor = new PiDurableToolExecutor({
    resolveScope: () => resolver.resolve(),
    receipts,
    isActive: () => state.active,
    toolBuild: 'drill',
    consumeApproval: (request, scopeKey) => {
      const record = receipts.approval(request.taskId, request.inputDigest)
      if (record && record.scopeKey !== scopeKey) {
        throw new Error('approval-required')
      }
      if (!record?.allow || record.consumed || record.withdrawn || record.expiresAt <= Date.now()) {
        throw new Error('approval-required')
      }
      receipts.consumeApproval(request.taskId, request.inputDigest)
    }
  })

  let worker
  const answer = async (frame) => {
    if (frame.type === 'approval-needed') {
      state.approvals.push(frame)
      state.lastApproval = frame
      const correlationId = `durable-write-${frame.taskId}-${frame.digest.slice(0, 16)}`
      const subject = {
        pluginKey: 'quirky.pi-durable',
        projectKey: 'folder:drill-workspace',
        correlationId
      }
      await broker.submit('quirky.pi-durable', {
        operationId: correlationId,
        projectKey: 'folder:drill-workspace',
        correlationId,
        question: 'Apply this edit?',
        options: [
          { id: 'approve', label: 'Approve this edit' },
          { id: 'reject', label: 'Reject' }
        ]
      })
      const optionId = approve ? 'approve' : 'reject'
      const stored = broker.prepareAnswer({ ...subject, optionId, actor: 'phone' })
      if (stored) {
        broker.resolve({ ...subject, optionId, actor: 'phone', stored })
      }
      if (!state.holdDelivery) {
        await flushApproval(frame)
      }
      return
    }
    if (frame.type !== 'tool-request') {
      return
    }
    let reply
    try {
      if (frame.kind === 'verify') {
        const verdict = verdicts[Math.min(state.verifyCalls, verdicts.length - 1)] ?? {
          status: 'unavailable',
          failures: [],
          correctionsLeft: null
        }
        state.verifyCalls += 1
        const allowed =
          verdict.status === 'failed' &&
          typeof verdict.correctionsLeft === 'number' &&
          verdict.correctionsLeft > 0 &&
          !(frame.correctionsSpent > 0)
        if (allowed) {
          state.correctionGrants += 1
        }
        reply = {
          call: frame.call,
          ok: true,
          result: {
            revisionDigest: 'rev-1',
            ...verdict,
            correctionAllowed: allowed,
            correctionOperationId: allowed ? 'drill-op-1' : null
          }
        }
      } else if (frame.kind === 'admit-child') {
        reply = { call: frame.call, ok: true, result: { admitted: true } }
      } else if (frame.kind === 'read') {
        reply = { call: frame.call, ok: true, result: await executor.readFile(frame.path) }
      } else if (frame.kind === 'receipt') {
        reply = {
          call: frame.call,
          ok: true,
          result: { state: await executor.receiptState(frame.taskId) }
        }
      } else {
        reply = {
          call: frame.call,
          ok: true,
          result: await executor.writeFile({
            operationId: frame.operationId ?? frame.taskId,
            taskId: frame.taskId,
            path: frame.path,
            content: frame.content,
            expectedDigest: frame.expectedDigest ?? null,
            inputDigest: frame.inputDigest
          })
        }
      }
    } catch (error) {
      reply = {
        call: frame.call,
        ok: false,
        code: error.code ?? 'failed',
        message: error.message
      }
    }
    await worker.request('tool-answer', reply).catch(() => undefined)
    if (frame.kind === 'verify' && reply.result?.status === 'pending') {
      // The shared-wait wake: fresh evidence landed, so signal the parked verification.
      setTimeout(() => {
        void worker
          ?.request('verification-wake', { requestKey: frame.requestKey })
          .catch(() => undefined)
      }, state.wakeDelayMs)
    }
  }

  // Reads the broker answer back, records the receipt, delivers once, then acknowledges.
  const flushApproval = async (frame) => {
    const correlationId = `durable-write-${frame.taskId}-${frame.digest.slice(0, 16)}`
    const changes = broker.changes('quirky.pi-durable', {
      projectKey: 'folder:drill-workspace',
      acknowledges: true
    })
    const item = changes.items.find((entry) => entry.correlationId === correlationId)
    if (!item) {
      return false
    }
    const scopeKey = durableScopeKey(await resolver.resolve())
    receipts.recordApproval(
      frame.taskId,
      frame.digest,
      item.optionId === 'approve',
      frame.expiresAt,
      scopeKey
    )
    await worker.request('tool-approval', {
      taskId: frame.taskId,
      digest: frame.digest,
      allow: item.optionId === 'approve',
      expiresAt: frame.expiresAt
    })
    if (item.deliveryId) {
      broker.acknowledge('quirky.pi-durable', 'folder:drill-workspace', [item.deliveryId])
    }
    return true
  }

  const onFrame = (frame) => {
    if (frame.type === 'child-state') {
      state.childEvents.push(frame)
    }
    void answer(frame).catch((error) => console.error('host answer failed', error))
  }
  worker = startWorker(sessionDir, { guarded: true, hostTools: true }, undefined, onFrame)
  await worker.started()
  await worker.request('tools-ready')
  await worker.request('resume')
  const restart = async () => {
    await worker.kill()
    worker = startWorker(sessionDir, { guarded: true, hostTools: true }, undefined, onFrame)
    await worker.started()
    await worker.request('tools-ready')
    await worker.request('resume')
  }
  const submit = (requestId, text) => worker.request('submit', { requestId, text })
  const stateOf = () => worker.request('state').then((reply) => reply.result)
  const toolNamed = (stateValue, name) =>
    stateValue.toolResults.filter((tool) => tool.tool === name)
  return {
    base,
    workspace,
    sessionDir,
    receipts,
    state,
    broker,
    flushApproval: () => flushApproval(state.lastApproval),
    get worker() {
      return worker
    },
    restart,
    submit,
    stateOf,
    toolNamed
  }
}

async function closeHost(host) {
  await host.worker.kill()
  await rm(host.base, { recursive: true, force: true })
}

async function approvedWriteSurvivesKill() {
  const host = await openHost()
  try {
    await host.submit('w1', 'plan: write:note.txt=hello from a drill')
    const done = await host.worker.until(
      (state) => host.toolNamed(state, 'write_file').some((tool) => !tool.isError),
      'the approved write'
    )
    check(
      'approved write lands in the workspace',
      host.toolNamed(done, 'write_file').length >= 1,
      JSON.stringify(host.toolNamed(done, 'write_file'))
    )
    const content = await readFile(join(host.workspace, 'note.txt'), 'utf8')
    check('approved write content', content === 'hello from a drill', content)
    await host.restart()
    await host.submit('w2', 'plan: readfile:note.txt')
    const reopened = await host.worker.until(
      (state) =>
        host.toolNamed(state, 'read_file').some((tool) => tool.text.includes('hello from a drill')),
      'the reopened read'
    )
    check(
      'reopened worker reads the written file',
      host.toolNamed(reopened, 'read_file').length >= 1
    )
    check(
      'approved write asked the owner once',
      host.state.approvals.length === 1,
      host.state.approvals.length
    )
  } finally {
    await closeHost(host)
  }
}

async function symlinkEscapeRefused() {
  const host = await openHost()
  try {
    const outside = join(host.base, 'outside.txt')
    await writeFile(outside, 'secret\n')
    await symlink(outside, join(host.workspace, 'linked.txt'))
    await host.submit('s1', 'plan: readfile:linked.txt')
    const done = await host.worker.until(
      (state) => host.toolNamed(state, 'read_file').some((tool) => tool.isError),
      'the refused read'
    )
    const failed = host.toolNamed(done, 'read_file')[0]
    check('symlink read refused', failed.text.includes('link'), failed.text)
    check('outside file untouched', (await readFile(outside, 'utf8')) === 'secret\n')
  } finally {
    await closeHost(host)
  }
}

async function deniedWriteNeverRuns() {
  const host = await openHost({ approve: false })
  try {
    await host.submit('d1', 'plan: write:denied.txt=nope')
    const done = await host.worker.until(
      (state) => host.toolNamed(state, 'write_file').some((tool) => tool.isError),
      'the denied write'
    )
    check(
      'denied write refused by the gate',
      host.toolNamed(done, 'write_file')[0].text.includes('refused'),
      host.toolNamed(done, 'write_file')[0].text
    )
  } finally {
    await closeHost(host)
  }
}

async function verificationCorrectsOnce() {
  const host = await openHost({
    verdicts: [
      { status: 'failed', failures: [{ id: 'unit', title: 'unit tests' }], correctionsLeft: 1 },
      { status: 'passed', failures: [], correctionsLeft: 0 }
    ]
  })
  try {
    await writeFile(join(host.workspace, 'note.txt'), 'body\n')
    await host.submit('v1', 'plan: readfile:note.txt')
    const done = await host.worker.until(
      (state) => state.answers.length >= 3 && host.state.verifyCalls >= 2,
      'the corrected answer'
    )
    check('one correction granted', host.state.correctionGrants === 1, host.state.correctionGrants)
    check('draft, correction and settled answers', done.answers.length === 3, done.answers.length)
    check(
      'verify asked twice, corrected once',
      host.state.verifyCalls === 2,
      host.state.verifyCalls
    )
  } finally {
    await closeHost(host)
  }
}

async function stopAbortsRequiredChild() {
  const host = await openHost()
  try {
    await host.submit('c1', 'plan: delegate:wait:600')
    await host.worker.until(
      (state) => state.live.some((slot) => slot.tool === 'subagent'),
      'the child to run'
    )
    await host.worker.request('stop', { stopId: 'stop-1' })
    const done = await host.worker.until((state) => state.live.length === 0, 'everything to stop')
    check('parent stop ends the required child', done.live.length === 0, JSON.stringify(done.live))
  } finally {
    await closeHost(host)
  }
}

async function unknownBudgetNeverCorrects() {
  const host = await openHost({
    verdicts: [
      { status: 'failed', failures: [{ id: 'unit', title: 'unit tests' }], correctionsLeft: null }
    ]
  })
  try {
    await writeFile(join(host.workspace, 'note.txt'), 'body\n')
    await host.submit('v-null', 'plan: readfile:note.txt')
    const done = await host.worker.until(
      (state) => state.answers.length >= 2 && host.state.verifyCalls >= 1,
      'the unverified answer'
    )
    check(
      'unknown budget spends no paid turn',
      host.state.correctionGrants === 0 && done.answers.length === 2,
      `${host.state.correctionGrants}/${done.answers.length}`
    )
    check('unknown budget verified once', host.state.verifyCalls === 1, host.state.verifyCalls)
  } finally {
    await closeHost(host)
  }
}

async function detachedChildSurvivesParentStop() {
  const host = await openHost()
  try {
    await host.submit('c-detach', 'plan: detach:wait:600')
    const detached = await host.worker.until(
      (state) => host.toolNamed(state, 'subagent').some((tool) => tool.text.includes('detached')),
      'the detached child to start'
    )
    check(
      'detached child reported running',
      host.toolNamed(detached, 'subagent')[0].text.includes('detached'),
      host.toolNamed(detached, 'subagent')[0].text
    )
    // Capture this child's own live task, joined by conversation id to its recorded ownership.
    const deadline = Date.now() + 20_000
    let lastState = null
    let child = null
    let childSlot = null
    while (Date.now() < deadline && !childSlot) {
      lastState = await host.stateOf()
      child = (lastState.children ?? []).find((record) => record.detached) ?? null
      childSlot = child
        ? (lastState.live.find(
            (slot) => slot.conversationId === String(child.childId) && slot.tool === 'wait'
          ) ??
          lastState.live.find(
            (slot) => slot.conversationId === String(child.childId) && slot.kind === 'tool'
          ) ??
          lastState.live.find((slot) => slot.conversationId === String(child.childId)))
        : null
      if (!childSlot) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
    const reported = host.state.childEvents.some(
      (event) => event.detached && event.child === child?.childId
    )
    check(
      'detached child identity captured before stop',
      Boolean(childSlot && reported),
      JSON.stringify({
        child,
        slot: childSlot,
        events: host.state.childEvents,
        live: lastState?.live,
        answers: lastState?.answers?.length
      })
    )
    if (!childSlot) {
      return
    }
    const done = await host.worker.until(
      (state) =>
        state.live.some(
          (slot) =>
            slot.taskId === childSlot.taskId && slot.conversationId === childSlot.conversationId
        ),
      'the same detached child task to keep running'
    )
    check(
      'the same detached child task survives the parent stop',
      done.live.some(
        (slot) =>
          slot.taskId === childSlot.taskId && slot.conversationId === childSlot.conversationId
      ),
      JSON.stringify(done.live)
    )
  } finally {
    await closeHost(host)
  }
}

async function pendingEvidenceHoldsTheAnswer() {
  const host = await openHost({
    wakeDelayMs: 400,
    verdicts: [
      { status: 'pending', failures: [], correctionsLeft: 1 },
      { status: 'failed', failures: [{ id: 'unit', title: 'unit tests' }], correctionsLeft: 1 },
      { status: 'passed', failures: [], correctionsLeft: 0 }
    ]
  })
  try {
    await writeFile(join(host.workspace, 'note.txt'), 'body\n')
    await host.submit('v-pending', 'plan: readfile:note.txt')
    let firstAskWait = 0
    while (host.state.verifyCalls === 0 && firstAskWait !== 200) {
      firstAskWait += 1
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
    check('no timer re-ask while parked', host.state.verifyCalls === 1, host.state.verifyCalls)
    const deadline = Date.now() + 20_000
    let done = null
    let lastState = null
    while (Date.now() < deadline && !done) {
      const state = await host.stateOf()
      lastState = state
      if (state.answers.length >= 3 && host.state.verifyCalls >= 3) {
        done = state
      } else {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
    check(
      'pending held, then one correction',
      Boolean(done) && host.state.correctionGrants === 1 && done.answers.length === 3,
      JSON.stringify({
        grants: host.state.correctionGrants,
        verifyCalls: host.state.verifyCalls,
        answers: done?.answers?.length,
        live: lastState?.live
      })
    )
    check('verify waited through pending', host.state.verifyCalls === 3, host.state.verifyCalls)
  } finally {
    await closeHost(host)
  }
}

await approvedWriteSurvivesKill()
await symlinkEscapeRefused()
await deniedWriteNeverRuns()
await verificationCorrectsOnce()
await stopAbortsRequiredChild()
await unknownBudgetNeverCorrects()
await detachedChildSurvivesParentStop()

async function brokerAnswerSurvivesKill() {
  const host = await openHost()
  try {
    host.state.holdDelivery = true
    await host.submit('b1', 'plan: write:held.txt=broker held answer')
    let askedTries = 0
    while (host.state.approvals.length === 0 && askedTries !== 800) {
      askedTries += 1
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    check(
      'broker answer stored while delivery held',
      host.state.approvals.length >= 1,
      host.state.approvals.length
    )
    await host.worker.kill()
    host.state.holdDelivery = false
    await host.restart()
    let content = ''
    let wroteTries = 0
    while (content === '' && wroteTries !== 400) {
      wroteTries += 1
      content = await readFile(join(host.workspace, 'held.txt'), 'utf8').catch(() => '')
      if (content === '') {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
    check('write lands once after broker redelivery', content === 'broker held answer', content)
    const left = host.broker.changes('quirky.pi-durable', {
      projectKey: 'folder:drill-workspace',
      acknowledges: true
    })
    check('broker answer acknowledged, not redelivered', left.items.length === 0, left.items.length)
  } finally {
    await closeHost(host)
  }
}

await pendingEvidenceHoldsTheAnswer()
await brokerAnswerSurvivesKill()

const failed = results.filter((result) => !result.passed)
if (options.out) {
  await mkdir(dirname(options.out), { recursive: true })
  await writeFile(
    options.out,
    `${JSON.stringify({ results, violations: { failures: failed.length } }, null, 2)}\n`
  )
}
console.log(`scoped-tools cases: ${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
  process.exitCode = 1
}
