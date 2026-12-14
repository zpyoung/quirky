import { registerAsk } from './helpers/register-ask'
import { waitForActivePaneHookDescriptor, waitForActiveTerminalManager } from './helpers/terminal'
import { ensureTerminalVisible } from './helpers/store'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient } from './helpers/paired-mobile-client'
import { SUPPORTED, test } from './helpers/structured-claude-stub'
import {
  createStructuredAgentSessionId,
  structuredAgentSessionCreateParams
} from '../../src/shared/structured-agent-session-create'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../src/shared/structured-agent-session-mutation'
import type { AgentSessionHistoryResult } from '../../src/shared/agent-session-wire'
import type {
  WorkflowSnapshot,
  WorkflowRoute
} from '../../src/shared/rpc-contract/agent-session-workflow-params'
import { MOBILE_RUNTIME_CLIENT_CAPABILITIES } from '../../mobile/src/transport/mobile-runtime-client-capabilities'
import { CHAT_WORKFLOW_CAPABILITY } from '../../src/shared/plugins/chat-workflow'

import { expectInactiveTracker } from './helpers/inactive-tracker'
import { linkWorkflow } from './helpers/workflow-delivery'
let profileDir: string
test.use({
  profileSetup: {
    prepare: async (dir) => {
      profileDir = dir
      const path = join(dir, 'quirky-data.json')
      const profile = JSON.parse(await readFile(path, 'utf8'))
      profile.settings.pluginSystemEnabled = true
      await writeFile(path, JSON.stringify(profile))
    }
  }
})

const configuredProjects: string[] = JSON.parse(readFileSync('config/plugin-projects.json', 'utf8'))
const projects = configuredProjects.filter((name) =>
  existsSync(join('plugins', name, 'fixture.json'))
)
for (const disabled of projects.length ? [true] : [true, false]) {
  test(`ordinary provider, CLI visuals, Ask and phone with plugins ${disabled ? 'off' : 'on'}`, async ({
    quirkyPage: page,
    claudeStub
  }) => {
    test.skip(!SUPPORTED, 'POSIX provider fixture')
    test.setTimeout(120000)
    await waitForSessionReady(page)
    const phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
    try {
      const catalog = () => phone.call<WorkflowRoute[]>('plugins.workflowCatalog', {})
      if (disabled) {
        await page.evaluate(() => window.api.settings.set({ pluginSystemEnabled: false }))
      }
      await expect.poll(catalog).toEqual([])
      if (disabled || !configuredProjects.includes('issues')) {
        await expectInactiveTracker(page)
      }
      const id = await waitForActiveWorktree(page)
      await ensureTerminalVisible(page)
      await waitForActiveTerminalManager(page, 30000)
      const { paneKey, worktreeId } = await waitForActivePaneHookDescriptor(page)
      const askId = await registerAsk(page, {
        paneKey,
        worktreeId,
        questionId: 'q1',
        question: 'Report title?'
      })
      expect(
        await page.evaluate(
          (askId) =>
            window.api.runtime.call({
              method: 'ask.answer',
              params: { askId, answers: { q1: { value: 'Sales', source: 'input' } }, skipped: [] }
            }),
          askId
        )
      ).toMatchObject({ ok: true, result: { committed: true } })
      await writeFile(
        join(dirname(claudeStub.launchLog), 'visual-cli'),
        resolve('out/cli/index.js')
      )
      await page.evaluate(
        (command) =>
          window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
        buildFakeAgentCommandOverride(claudeStub.command)
      )
      const sessionId = createStructuredAgentSessionId('claude', randomUUID)
      expect(
        await phone.request(
          'agentSession.create',
          structuredAgentSessionCreateParams({
            sessionId,
            worktree: `id:${id}`,
            agent: 'claude',
            randomUuid: randomUUID,
            firstMessage: {
              clientMessageId: createStructuredAgentSessionOperationId(randomUUID),
              body: {
                kind: 'message',
                role: 'user',
                blocks: [{ type: 'text', text: 'Show an ordinary inline chart' }]
              }
            }
          })
        )
      ).toMatchObject({ ok: true, result: { ok: true } })
      await expect
        .poll(() => readFile(`${claudeStub.launchLog}.visual`, 'utf8').catch(() => ''), {
          timeout: 45000
        })
        .toContain('"code":0')
      await expect
        .poll(
          async () =>
            JSON.stringify(
              await phone.call('agentSession.history', { sessionId, direction: 'tail', limit: 25 })
            ),
          { timeout: 20000 }
        )
        .toContain('Created the chart.')
    } finally {
      phone.dispose()
    }
  })
}
for (const name of projects) {
  const root = join('plugins', name)
  const spec = JSON.parse(readFileSync(join(root, 'fixture.json'), 'utf8'))
  const manifest = JSON.parse(readFileSync(join(root, 'quirky-plugin.json'), 'utf8'))
  const bundledKey = `${manifest.publisher}.${manifest.id}`
  test(`a bundled workflow in a provider session accepts one paired answer · ${name}`, async ({
    quirkyPage: page,
    claudeStub,
    testRepoPath
  }, info) => {
    test.skip(!SUPPORTED, 'Provider fixture needs a POSIX shell')
    test.setTimeout(300000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    const delivery = process.env.FROZEN_RUN ? await linkWorkflow(name, profileDir, page) : null
    const key = delivery?.key ?? bundledKey
    const legacy = join(testRepoPath, spec.legacy)
    await mkdir(dirname(legacy), { recursive: true })
    await writeFile(legacy, 'untouched')
    await writeFile(
      join(dirname(claudeStub.launchLog), 'workflow.json'),
      JSON.stringify({
        ...spec,
        sequence: delivery
          ? [[spec.probe]]
          : spec.followUps.map((step: { tools: unknown[] }) => step.tools),
        cli: resolve('out/cli/index.js')
      })
    )
    await page.evaluate(
      (command) =>
        window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
      buildFakeAgentCommandOverride(claudeStub.command)
    )
    const offer = await createDesktopMobilePairingOffer(page)
    const phone = pairMobileClient(offer)
    const old = pairMobileClient(
      offer,
      MOBILE_RUNTIME_CLIENT_CAPABILITIES.filter((c) => c !== CHAT_WORKFLOW_CAPABILITY)
    )
    const sessionId = createStructuredAgentSessionId('claude', randomUUID)
    try {
      await expect
        .poll(
          () =>
            page.evaluate(
              async (key) =>
                (await window.api.plugins.list()).find((p) => p.pluginKey === key)
                  ?.consentFingerprint,
              key
            ),
          { timeout: 30000 }
        )
        .toBeTruthy()
      await page.evaluate(async (pluginKey) => {
        const row = (await window.api.plugins.list()).find((p) => p.pluginKey === pluginKey)
        await window.api.plugins.consent({
          pluginKey,
          reviewedFingerprint: row!.consentFingerprint!,
          decision: 'approve'
        })
      }, key)
      const catalog = () => phone.call<WorkflowRoute[]>('plugins.workflowCatalog', {})
      await expect.poll(async () => (await catalog()).map((r) => r.pluginKey)).toContain(key)
      const legacySocket = await old.openSocket()
      legacySocket.send('old-catalog', 'plugins.workflowCatalog', {})
      await expect
        .poll(() => legacySocket.frames.find((f) => f.id === 'old-catalog'))
        .toMatchObject({
          ok: false,
          error: { message: expect.stringContaining('Update your client') }
        })
      legacySocket.close()
      let route = (await catalog()).find((r) => r.pluginKey === key)!
      const created = await phone.request(
        'agentSession.create',
        structuredAgentSessionCreateParams({
          sessionId,
          worktree: `id:${worktreeId}`,
          agent: 'claude',
          randomUuid: randomUUID
        })
      )
      expect(created).toMatchObject({ ok: true, result: { ok: true } })
      const readTab = () =>
        page.evaluate(
          ({ sessionId, worktreeId }) =>
            window.__store
              ?.getState()
              .unifiedTabsByWorktree[worktreeId]?.find((t) => t.entityId === sessionId)?.id,
          { sessionId, worktreeId }
        )
      await expect.poll(readTab, { timeout: 30000 }).toBeTruthy()
      await page.locator(`[data-testid="sortable-tab"][data-tab-id="${await readTab()}"]`).click()
      const chat = chatView(page)
      const composer = chatComposer(chat).first()
      await composer.click()
      await page.keyboard.type(`/${route.workflow.slashCommand} Export a table`)
      await page.keyboard.press('Enter')
      const read = () =>
        phone.call<WorkflowSnapshot | null>('agentSession.workflow.read', { sessionId })
      const calls = () => readFile(`${claudeStub.launchLog}.calls`, 'utf8').catch(() => '')
      await expect.poll(calls, { timeout: 45000 }).toContain('"code":0')
      await expect(chat.getByText(spec.answer, { exact: true })).toBeVisible({ timeout: 20000 })
      await expect(chat.getByText('Posted a card.').first()).toBeVisible()
      const dir = info.outputPath('appearance-screenshots')
      await mkdir(dir, { recursive: true })
      await page.screenshot({ path: join(dir, `${name}-card.png`) })
      const snapshot = await read()
      if (!snapshot || snapshot.suspended) {
        throw new Error('Missing workflow snapshot')
      }
      const history = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
        sessionId,
        direction: 'tail',
        limit: 50
      })
      const fence = history.page.fence
      const method = 'agentSession.workflow.act'
      const act = (
        kind: string,
        values: unknown,
        current = snapshot,
        action = spec.action,
        confirmed = false,
        expectedRuntimeFence = fence,
        desktop = false
      ) => {
        const fields = {
          pluginKey: key,
          generation: route.generation,
          workflowId: route.workflow.id,
          stepId: kind === 'start' ? null : current.view.stepId,
          expectedRevision: kind === 'start' ? 0 : current.revision,
          confirmed,
          event:
            kind === 'start'
              ? { kind, text: values }
              : kind === 'draft'
                ? { kind, values }
                : { kind, id: action, values }
        }
        const params = {
          ...fields,
          envelope: {
            sessionId,
            clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
            expectedRuntimeFence,
            payloadFingerprint: structuredAgentSessionPayloadFingerprint({
              sessionId,
              method,
              fields
            })
          }
        }
        return desktop
          ? page.evaluate(({ method, params }) => window.api.runtime.call({ method, params }), {
              method,
              params
            })
          : phone.request(method, params)
      }
      expect(await act('draft', spec.draft)).toMatchObject({ ok: true })
      expect(await read()).toMatchObject({ draft: spec.draft })
      if (delivery) {
        await delivery.swap()
        const pinned = await read()
        expect(pinned).toMatchObject({
          instanceId: snapshot.instanceId,
          view: snapshot.view,
          draft: spec.draft
        })
        expect(await act('action', spec.values)).toMatchObject({ ok: false })
        route = (await catalog()).find((r) => r.pluginKey === key)!
      }
      const race = await Promise.all([
        act('action', spec.values),
        act('action', spec.values, snapshot, spec.action, false, fence, true)
      ])
      const firstCommand = Date.now()
      expect(race.filter((r) => r.ok)).toHaveLength(1)
      expect(race.filter((r) => !r.ok)).toHaveLength(1)
      await expect
        .poll(async () => (await calls()).trim().split('\n').length, { timeout: 30000 })
        .toBe(2)
      const firstResponse = Date.now()
      const turns = await readFile(`${claudeStub.launchLog}.turns`, 'utf8')
      const initialInstruction = delivery
        ? spec.instruction
        : (spec.nextInstruction ?? spec.instruction)
      expect(turns.split(initialInstruction).length - 1).toBe(1)
      await page.screenshot({ path: join(dir, `${name}-answered.png`) })
      if (delivery) {
        await expect.poll(read).toMatchObject({
          instanceId: snapshot.instanceId,
          view: {
            blocks: expect.arrayContaining([
              expect.objectContaining({ id: spec.nextFirst, layout: spec.nextLayout })
            ])
          }
        })
        const updated = await read()
        if (!updated || updated.suspended) {
          throw new Error('No updated workflow')
        }
        expect(
          updated.view.blocks.map((b) => b.id).filter((id) => spec.nextOrder.includes(id))
        ).toEqual(spec.nextOrder)
        await expect(chat.getByText(spec.nextLabel, { exact: true }).first()).toBeVisible()
        expect(turns.split(spec.nextInstruction).length - 1).toBe(1)
        await page.screenshot({ path: join(dir, `${name}-replacement.png`) })
        await delivery.recover(sessionId, dir, claudeStub, firstCommand, firstResponse)
      } else {
        let instanceId = snapshot.instanceId
        for (const response of spec.followUps) {
          if (response.start) {
            await expect.poll(read).toMatchObject({ active: false })
            await expect
              .poll(
                async () =>
                  (await readFile(`${claudeStub.launchLog}.turns`, 'utf8')).includes(
                    spec.implementation
                  ),
                { timeout: 30000 }
              )
              .toBe(true)
            const tail = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
              sessionId,
              direction: 'tail',
              limit: 10
            })
            const started = await act('start', response.start, snapshot, '', false, tail.page.fence)
            if (!started.ok) {
              throw new Error(JSON.stringify(started.error))
            }
            const fresh = await read()
            if (!fresh || fresh.suspended || fresh.instanceId === instanceId) {
              throw new Error('New workflow did not receive its own record')
            }
            instanceId = fresh.instanceId
            continue
          }
          await expect
            .poll(read, { timeout: 30000 })
            .toMatchObject({ instanceId, view: { attention: response.title } })
          const pending = await read()
          if (!pending || pending.suspended) {
            throw new Error('The pending step disappeared')
          }
          const latest = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
            sessionId,
            direction: 'tail',
            limit: 60
          })
          expect(
            latest.page.items.filter(
              (item) =>
                item.body.kind === 'plugin-workflow' && item.body.attention === response.title
            )
          ).toHaveLength(1)
          for (const block of pending.view.blocks) {
            if (block.artifact) {
              const file = await phone.call<{ format: string; content: string }>(
                'agentSession.workflow.artifact',
                {
                  sessionId,
                  instanceId: pending.instanceId,
                  revision: pending.revision,
                  id: block.artifact.id
                }
              )
              expect(file.format).toBe(block.artifact.format)
              expect(file.content).toBeTruthy()
            }
          }
          await expect(chat.getByText(response.title, { exact: true }).first()).toBeVisible({
            timeout: 15000
          })
          await page.screenshot({
            path: join(dir, `${name}-${instanceId}-${pending.revision}.png`)
          })
          if (response.confirmed) {
            expect(
              await act(
                'action',
                response.values,
                pending,
                response.action,
                false,
                latest.page.fence
              )
            ).toMatchObject({ ok: false })
          }
          const accepted = await act(
            'action',
            response.values,
            pending,
            response.action,
            response.confirmed,
            latest.page.fence
          )
          if (!accepted.ok) {
            const after = await read()
            throw new Error(
              `${response.title} at revision ${pending.revision} (now ${after?.revision}): ${JSON.stringify(accepted.error)}`
            )
          }
        }
        await expect.poll(read).toMatchObject({ active: false })
        await expect
          .poll(
            async () => {
              const delivered = await readFile(`${claudeStub.launchLog}.turns`, 'utf8')
              return delivered.split(spec.implementation).length - 1
            },
            { timeout: 30000 }
          )
          .toBe(1)
        expect(
          (await calls())
            .trim()
            .split('\n')
            .every((line) => JSON.parse(line).code === 0)
        ).toBe(true)
        await page.evaluate(
          (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
          key
        )
      }
      await expect.poll(read).toMatchObject({ suspended: true })
      expect((await catalog()).some((r) => r.pluginKey === key)).toBe(false)
      expect(await readFile(legacy, 'utf8')).toBe('untouched')
    } finally {
      phone.dispose()
      old.dispose()
      await delivery?.close()
    }
  })
}
