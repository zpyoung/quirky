import { expect, it, onTestFinished } from 'vitest'
import {
  createQueuedMessageTestRig,
  eventually,
  QUEUED_RIG_CALLER
} from '../../../src/main/native-chat/agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../../../src/main/native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { EXITED } from './exit-boundaries'
import { recordObservation } from './recovery-observation'

async function chat() {
  // The restarted host finds the earlier provider process gone, as it is after a real exit.
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' })
  })
  onTestFinished(() => rig.dispose())
  const texts = () =>
    rig.dispatch.mock.calls.map(([input]) =>
      input.body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
    )
  /** A restarted host starts a new agent and hands it nothing until that start is proven. */
  const delivered = (text: string) =>
    eventually(async () => {
      const session = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)
      if (session?.child?.phase === 'starting') {
        await rig.proveStart()
      }
      expect(texts()).toContain(text)
    })
  /** The next host process: it restores its chats and the client reopens this one. */
  const restart = async () => {
    await rig.relaunchAfterExit()
    await rig.host.restoreReadableSessions()
    const fence = rig.store.getRecord(HOST_TEST_SESSION)?.lease.runtimeFence ?? null
    const reopened = await rig.host.attach(QUEUED_RIG_CALLER, hostTestAttachParams(fence))
    expect(reopened).toMatchObject({ ok: true })
  }
  return { rig, texts, delivered, restart }
}

/** The provider takes the message; then either the host exits or only the answer is lost. */
function loseAcknowledgement(
  rig: Awaited<ReturnType<typeof chat>>['rig'],
  lost: 'host' | 'reply'
): void {
  rig.dispatch.mockImplementationOnce(async () => {
    if (lost === 'host') {
      return EXITED
    }
    throw new Error('provider reply timed out')
  })
}

it.each(['host', 'reply'] as const)(
  'never hands a chat message to the provider twice after the %s is lost',
  async (lost) => {
    const { rig, texts, delivered, restart } = await chat()
    const body = hostTestMessage('tidy the notes')
    // Kept whole so the client can replay exactly the request it never heard back about.
    const request = {
      envelope: rig.envelope({ body }, 'agentSession.send', hostTestOperationId()),
      body,
      userSend: true as const
    }
    loseAcknowledgement(rig, lost)
    await rig.host.send(QUEUED_RIG_CALLER, request)
    await eventually(() => expect(texts()).toEqual(['tidy the notes']))

    await restart()
    const replayed = await rig.host.send(QUEUED_RIG_CALLER, request)
    await rig.resume()
    const next = rig.send('something else')
    await next.result

    expect(replayed).toMatchObject({ ok: true })
    await delivered('something else')
    expect(texts()).toEqual(['tidy the notes', 'something else'])
    expect(await rig.submission(request.envelope.clientOperationId)).toMatchObject({
      dispatchState: 'unknown'
    })
    recordObservation({
      request: 'structured chat message',
      owner: 'structured chat',
      exit: 'after the provider takes the message, before it answers',
      lost,
      outcome: 'kept as delivery unknown; the replayed request sends nothing',
      counters: { promptsDelivered: texts().filter((text) => text === 'tidy the notes').length }
    })
  }
)

it.each(['host', 'reply'] as const)(
  'never sends a queued card again after the %s is lost during its handoff',
  async (lost) => {
    const { rig, texts, delivered, restart } = await chat()
    const working = await rig.workingSend()
    const card = rig.send('then run the tests', 'queue-if-active')
    await card.result
    loseAcknowledgement(rig, lost)
    await rig.settleAccepted(working, 'first')
    await eventually(() => expect(texts()).toContain('then run the tests'))

    await restart()
    await rig.resume()
    const next = rig.send('something else')
    await next.result
    await delivered('something else')

    expect(texts()).toEqual(['work on this', 'then run the tests', 'something else'])
    expect(await rig.handoff(card.id)).toMatchObject({ dispatchState: 'unknown' })
    recordObservation({
      request: 'queued chat card',
      owner: 'structured chat',
      exit: 'after the provider takes the card, before it answers',
      lost,
      outcome: 'kept as delivery unknown; not sent again',
      counters: {
        promptsDelivered: texts().filter((text) => text === 'then run the tests').length
      }
    })
  }
)
