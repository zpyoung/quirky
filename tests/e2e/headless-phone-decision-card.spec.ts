import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { AgentSessionHistoryResult } from '../../src/shared/agent-session-wire'
import {
  createStructuredAgentSessionId,
  structuredAgentSessionCreateParams
} from '../../src/shared/structured-agent-session-create'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../src/shared/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../src/shared/structured-agent-session-send-mutation'
import { ViewReplyResultSchema } from '../../src/shared/view-spec/view-interaction-record'
import { reviseDecision } from './helpers/decision-card-chat'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import { expect } from './helpers/quirky-app'
import { test } from './helpers/structured-claude-stub'

const REPLY = 'agentSession.view.reply'
const operationId = () => createStructuredAgentSessionOperationId(randomUUID)

/** One chat as a phone reads and answers it, with no desktop window anywhere. */
async function chatOnPhone(phone: PairedMobileClient, workspace: string) {
  const sessionId = createStructuredAgentSessionId('claude', randomUUID)
  const created = await phone.call(
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree: `path:${workspace}`,
      agent: 'claude',
      randomUuid: randomUUID
    })
  )
  expect(created).toMatchObject({ ok: true })
  const read = async () => {
    const { page } = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
      sessionId,
      direction: 'tail',
      limit: 50
    })
    if (page.fence === undefined) {
      throw new Error('expected the host to own the chat')
    }
    return { fence: page.fence, items: page.items }
  }
  const card = async () =>
    (await read()).items.flatMap(({ body }) => (body.kind === 'visual' ? [body] : [])).at(-1)
  return {
    sessionId,
    card,
    answers: async () =>
      (await read()).items.filter(
        ({ body }) =>
          body.kind === 'message' &&
          body.role === 'user' &&
          JSON.stringify(body.blocks).includes('My answer to')
      ).length,
    send: async (text: string) =>
      phone.call(
        'agentSession.send',
        structuredAgentSessionMessageSendMutation({
          sessionId,
          clientOperationId: operationId(),
          expectedRuntimeFence: (await read()).fence,
          body: structuredAgentSessionSendBody(text, [])
        })
      ),
    replyParams: async (actionId: string, expectedVersion: number) => {
      const fields = { viewId: (await card())?.viewId, expectedVersion, actionId, values: {} }
      return {
        ...fields,
        envelope: {
          sessionId,
          clientOperationId: operationId(),
          expectedRuntimeFence: (await read()).fence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: REPLY,
            sessionId,
            fields
          })
        }
      }
    }
  }
}

async function publishLatestPlan(
  chat: Awaited<ReturnType<typeof chatOnPhone>>,
  stub: Parameters<typeof reviseDecision>[0]
): Promise<void> {
  await chat.send('Publish a decision card')
  await expect.poll(async () => (await chat.card())?.version, { timeout: 90_000 }).toBe(1)
  await reviseDecision(stub)
  await expect.poll(async () => (await chat.card())?.version, { timeout: 60_000 }).toBe(2)
}

const reply = async (phone: PairedMobileClient, params: unknown) =>
  ViewReplyResultSchema.parse(await phone.call<unknown>(REPLY, params, 30_000))

test('phones on a headless host answer a decision once, in a worktree and in a plain folder', async ({
  testRepoPath,
  claudeStub
}) => {
  test.setTimeout(300_000)
  const beside = dirname(claudeStub.launchLog)
  await writeFile(join(beside, 'visual-cli'), resolve('out/cli/index.js'))
  const folder = await mkdtemp(join(tmpdir(), 'quirky-e2e-decision-folder-'))
  const host = await launchHeadlessPairedRuntimeHost({
    pairingScope: 'mobile',
    initialSettings: {
      agentCmdOverrides: { claude: buildFakeAgentCommandOverride(claudeStub.command) }
    }
  })
  const phone = pairMobileClient(host.offer)
  const other = pairMobileClient(host.offer)
  try {
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    await host.client.call('repo.add', { path: folder, kind: 'folder' })

    await test.step('two phones race in a Git worktree', async () => {
      const chat = await chatOnPhone(phone, testRepoPath)
      await publishLatestPlan(chat, claudeStub)
      expect((await chat.card())?.spec.head).toContain('"button"')
      expect(await reply(phone, await chat.replyParams('ship', 1))).toMatchObject({
        ok: false,
        reason: 'stale-version'
      })

      const [ship, wait] = [await chat.replyParams('ship', 2), await chat.replyParams('wait', 2)]
      const outcomes = await Promise.all([reply(phone, ship), reply(other, wait)])
      const winner = outcomes.find(({ ok }) => ok)?.reply
      expect(winner?.actionLabel).toMatch(/^(Ship now|Wait a day)$/)
      expect(outcomes.find(({ ok }) => !ok)).toMatchObject({ reason: 'answered', reply: winner })
      await expect.poll(chat.answers, { timeout: 30_000 }).toBe(1)
      expect((await chat.card())?.interaction?.reply).toEqual(winner)
    })

    await rm(join(beside, 'revise-decision-card'))

    await test.step('a phone in a plain folder loses its receipt and asks again', async () => {
      const chat = await chatOnPhone(phone, folder)
      await publishLatestPlan(chat, claudeStub)
      const params = await chat.replyParams('wait', 2)
      const socket = await phone.openSocket()
      socket.send('lost-receipt', REPLY, params)
      socket.close()

      // Under the same id, whether or not the first one arrived before the line dropped.
      const answered = await reply(phone, params)
      expect(answered).toMatchObject({ ok: true, reply: { actionLabel: 'Wait a day' } })
      expect(await reply(phone, params)).toMatchObject({
        ok: true,
        replayed: true,
        reply: answered.reply
      })
      expect(await reply(other, await chat.replyParams('ship', 2))).toMatchObject({
        ok: false,
        reason: 'answered',
        reply: answered.reply
      })
      await expect.poll(chat.answers, { timeout: 30_000 }).toBe(1)
    })
  } finally {
    phone.dispose()
    other.dispose()
    await host.dispose()
    await rm(folder, { recursive: true, force: true })
  }
})
