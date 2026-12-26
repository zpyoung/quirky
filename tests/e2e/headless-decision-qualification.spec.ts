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
import type { ViewSpec } from '../../src/shared/view-spec/view-spec-types'
import { reviseDecision } from './helpers/decision-card-chat'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import { expect } from './helpers/quirky-app'
import { test } from './helpers/structured-claude-stub'

/**
 * FAB-83 parent pilot qualification, reconciling its five Done children (FAB-89 present
 * tool, FAB-91 templates, FAB-92 card updates, FAB-96 scoped follow-ups, FAB-97 presentation
 * evaluation) with the end-to-end evidence the parent never had:
 *
 * - three independent improvements are offered; choosing two sends exactly one reply that
 *   carries the two chosen IDs and excludes the third, while the original decision stays
 *   legible on the card and no choice counts as verification or permission;
 * - a second paired phone reads the same outcome and cannot answer again;
 * - the same choice made in ordinary prose, with no card at all, completes through the
 *   built-in timeline the disabled-module path falls back to.
 *
 * Existing synchronous Pi questions are covered by plugin-agent-chat.spec.ts and the Pi
 * dialog specs; this file does not re-prove them.
 */
const REPLY = 'agentSession.view.reply'
const operationId = () => createStructuredAgentSessionOperationId(randomUUID)

const THREE_IMPROVEMENTS: Omit<ViewSpec, 'title'> = {
  interaction: {
    version: 1,
    mode: 'form',
    text: 'Pick up to two improvements for the slow CI run.'
  },
  root: {
    type: 'stack',
    children: [
      {
        type: 'markdown',
        props: {
          text: 'Slow CI: three independent improvements. Cache the index (risk: stale reads; impact: 40% faster). Split the test suite (risk: flaky shards; impact: 25% faster). Docs pass (risk: none; impact: shorter onboarding).'
        }
      },
      {
        type: 'field',
        props: {
          question: {
            id: 'improvements',
            type: 'multiselect',
            question: 'Which improvements?',
            required: true,
            options: [
              { value: 'cache-index', label: 'Cache the index' },
              { value: 'split-tests', label: 'Split the test suite' },
              { value: 'docs-refresh', label: 'Docs pass' }
            ]
          }
        }
      },
      { type: 'button', props: { label: 'Use this plan', action: 'save' } }
    ]
  }
}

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
    const history = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
      sessionId,
      direction: 'tail',
      limit: 50
    })
    if (history.page.fence === undefined) {
      throw new Error('expected the host to own the chat')
    }
    return { fence: history.page.fence, items: history.page.items }
  }
  return {
    sessionId,
    read,
    card: async () =>
      (await read()).items.flatMap(({ body }) => (body.kind === 'visual' ? [body] : [])).at(-1),
    answers: async () =>
      (await read()).items.filter(
        ({ body }) =>
          body.kind === 'message' &&
          body.role === 'user' &&
          JSON.stringify(body.blocks).includes('My answer to')
      ),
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
    replyParams: async (clientOperationIdValue: string, values: Record<string, string[]>) => {
      const fields = {
        viewId: (await read()).items
          .flatMap(({ body }) => (body.kind === 'visual' ? [body] : []))
          .at(-1)?.viewId,
        expectedVersion: 2,
        actionId: 'save',
        values
      }
      return {
        ...fields,
        envelope: {
          sessionId,
          clientOperationId: clientOperationIdValue,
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

const reply = async (phone: PairedMobileClient, params: unknown) =>
  ViewReplyResultSchema.parse(await phone.call<unknown>(REPLY, params, 30_000))

test('FAB-83: two of three improvements answered once, readable paired, prose without the card', async ({
  testRepoPath,
  claudeStub
}) => {
  test.setTimeout(300_000)
  const beside = dirname(claudeStub.launchLog)
  await writeFile(join(beside, 'visual-cli'), resolve('out/cli/index.js'))
  // Inline, not the stub default pane: this headless host has no pane surface to open in.
  await writeFile(
    join(beside, 'decision-form.json'),
    JSON.stringify({ ...THREE_IMPROVEMENTS, placement: 'inline' })
  )
  const folder = await mkdtemp(join(tmpdir(), 'quirky-e2e-qualification-folder-'))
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
    await test.step('one reply carries the two chosen IDs and excludes the third', async () => {
      const chat = await chatOnPhone(phone, testRepoPath)
      await chat.send('Publish a decision card')
      await expect.poll(async () => (await chat.card())?.version, { timeout: 90_000 }).toBe(1)
      await reviseDecision(claudeStub)
      await expect.poll(async () => (await chat.card())?.version, { timeout: 60_000 }).toBe(2)

      const operation = operationId()
      const chosen = { improvements: ['cache-index', 'docs-refresh'] }
      const answered = await reply(phone, await chat.replyParams(operation, chosen))
      expect(answered.ok).toBe(true)
      if (answered.ok) {
        expect(answered.reply.fields).toEqual([
          expect.objectContaining({
            id: 'improvements',
            value: ['cache-index', 'docs-refresh'],
            optionLabels: ['Cache the index', 'Docs pass']
          })
        ])
      }
      await expect.poll(async () => (await chat.answers()).length, { timeout: 30_000 }).toBe(1)
      const answerBody = (await chat.answers())[0]?.body
      const answerText = JSON.stringify(answerBody?.kind === 'message' ? answerBody.blocks : [])
      expect(answerText).toContain('Cache the index')
      expect(answerText).toContain('Docs pass')
      expect(answerText).not.toContain('Split the test suite')
      expect(answerText).not.toContain('split-tests')

      // The same operation replays to the same answer; the count never moves.
      expect(await reply(phone, await chat.replyParams(operation, chosen))).toMatchObject({
        ok: true,
        replayed: true
      })
      expect((await chat.answers()).length).toBe(1)

      // The original decision stays legible, third improvement included, with the reply on it.
      const card = await chat.card()
      expect(JSON.stringify(card?.spec)).toContain('split-tests')
      expect(card?.interaction?.reply).toEqual(answered.ok ? answered.reply : undefined)

      // A second paired phone reads the winner and cannot answer again.
      const second = await reply(
        other,
        await chat.replyParams(operationId(), { improvements: ['split-tests'] })
      )
      expect(second).toMatchObject({ ok: false, reason: 'answered' })
      if (!second.ok && second.reason === 'answered' && second.reply) {
        expect(second.reply.fields).toEqual([
          expect.objectContaining({ id: 'improvements', value: ['cache-index', 'docs-refresh'] })
        ])
      }
      expect((await chat.answers()).length).toBe(1)
    })
    await test.step('the same choice in prose completes with no card at all', async () => {
      const chat = await chatOnPhone(phone, folder)
      await chat.send('Offer three improvements in ordinary text, no card')
      await expect
        .poll(
          async () =>
            (await chat.read()).items.some(
              ({ body }) =>
                body.kind === 'message' &&
                body.role === 'assistant' &&
                JSON.stringify(body.blocks).length > 2
            ),
          { timeout: 90_000 }
        )
        .toBe(true)
      await chat.send('I choose cache-index and docs-refresh. Skip split-tests.')
      await expect
        .poll(
          async () =>
            (await chat.read()).items.some(
              ({ body }) =>
                body.kind === 'message' &&
                body.role === 'user' &&
                JSON.stringify(body.blocks).includes('I choose cache-index and docs-refresh')
            ),
          { timeout: 30_000 }
        )
        .toBe(true)
      const items = (await chat.read()).items
      expect(items.filter(({ body }) => body.kind === 'visual')).toHaveLength(0)
      expect(await chat.answers()).toHaveLength(0)
    })
  } finally {
    phone.dispose()
    other.dispose()
    await host.dispose()
    await rm(folder, { recursive: true, force: true })
  }
})
