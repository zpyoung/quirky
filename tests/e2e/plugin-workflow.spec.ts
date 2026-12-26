import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import type { ElectronApplication, Locator, Page } from '@stablyai/playwright-test'
import { expect } from './helpers/quirky-app'
import { registerAsk } from './helpers/register-ask'
import { waitForActivePaneHookDescriptor, waitForActiveTerminalManager } from './helpers/terminal'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { buildFakeAgentCommandOverride } from './helpers/fake-agent-command-override'
import { chatComposer, chatView } from './helpers/native-chat-view'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import { test, type ClaudeStub } from './helpers/structured-claude-stub'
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
import { CHAT_WORKFLOW_CAPABILITY, type ChatEvent } from '../../src/shared/plugins/chat-workflow'

import { expectInactiveTracker } from './helpers/inactive-tracker'
import { linkWorkflow, linkWorkflowPanel } from './helpers/workflow-delivery'

const workflowAct = 'agentSession.workflow.act'
type LiveWorkflow = Extract<WorkflowSnapshot, { suspended: false }>
type PanelBinding = { instanceId: string; panelRevision: string }

function workflowMutation(
  sessionId: string,
  route: WorkflowRoute,
  fence: number | undefined,
  current: LiveWorkflow | null,
  event: ChatEvent,
  confirmed = false,
  binding?: PanelBinding
) {
  if (fence === undefined) {
    throw new Error('Missing session fence for workflow mutation')
  }
  const fields = {
    pluginKey: route.pluginKey,
    generation: route.generation,
    workflowId: route.workflow.id,
    stepId: current?.view.stepId ?? null,
    expectedRevision: current?.revision ?? 0,
    confirmed,
    event,
    ...binding
  }
  return {
    ...fields,
    envelope: {
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
      expectedRuntimeFence: fence,
      payloadFingerprint: structuredAgentSessionPayloadFingerprint({
        sessionId,
        method: workflowAct,
        fields
      })
    }
  }
}

function workflowFrames(chat: Locator, surface: 'transcript' | 'sidePanel' = 'transcript') {
  return chat.locator(`iframe[data-workflow-panel="${surface}"]`)
}

function transcriptAction(snapshot: LiveWorkflow, id: string) {
  for (const block of snapshot.view.blocks) {
    const action = block.actions?.find((item) => item.id === id)
    if (action) {
      return action
    }
  }
  throw new Error(`Missing transcript action ${id}`)
}

// Playwright's Electron frame tree can omit the inner opaque srcdoc even while Chromium paints it.
function previewContents(app: ElectronApplication, page: Page, clickExport = false) {
  return app.evaluate(
    async ({ BrowserWindow }, { url, clickExport }) => {
      const main = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url)
        ?.webContents.mainFrame
      if (!main) {
        return []
      }
      return Promise.all(
        main.framesInSubtree
          .filter((frame) => frame.url === 'about:srcdoc' && frame.parent?.url === 'about:srcdoc')
          .map((frame) =>
            frame.executeJavaScript(
              clickExport
                ? `const button = document.querySelector('button')
             if (button?.textContent === 'Export' && button.getClientRects().length) button.click()
             document.body.textContent.trim()`
                : 'document.body?.textContent.trim()'
            )
          )
      )
    },
    { url: page.url(), clickExport }
  )
}

async function captureWorkflow(page: Page, dir: string, name: string) {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    const image = Buffer.from(data, 'base64')
    await writeFile(join(dir, `${name}.png`), image)
    return data
  } finally {
    await cdp.detach()
  }
}

async function clickPanelAction(page: Page, button: Locator, dir: string, name: string) {
  await button.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await expect(button).toBeInViewport()
  await expect(button).toBeEnabled()
  await captureWorkflow(page, dir, name)
  await button.click()
}

async function checkPanelRadio(page: Page, radio: Locator) {
  await radio.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  // A hidden window sends clicks to the page around a panel until it draws the scrolled position.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      })
  )
  await radio.check()
}

async function configureWorkflowStub(page: Page, stub: ClaudeStub, scenario: object) {
  await writeFile(
    join(dirname(stub.launchLog), 'workflow.json'),
    JSON.stringify({ ...scenario, cli: resolve('out/cli/index.js') })
  )
  await page.evaluate(
    (command) =>
      window.__store?.getState().updateSettings({ agentCmdOverrides: { claude: command } }),
    buildFakeAgentCommandOverride(stub.command)
  )
}

async function approveWorkflow(page: Page, pluginKey: string) {
  await expect
    .poll(
      () =>
        page.evaluate(
          async (key) =>
            (await window.api.plugins.list()).find((p) => p.pluginKey === key)?.consentFingerprint,
          pluginKey
        ),
      { timeout: 30000 }
    )
    .toBeTruthy()
  await page.evaluate(async (key) => {
    const row = (await window.api.plugins.list()).find((p) => p.pluginKey === key)
    if (!row?.consentFingerprint) {
      throw new Error(`Missing approval for ${key}`)
    }
    await window.api.plugins.consent({
      pluginKey: key,
      reviewedFingerprint: row.consentFingerprint,
      decision: 'approve'
    })
  }, pluginKey)
}

async function openWorkflowChat(
  page: Page,
  phone: PairedMobileClient,
  route: WorkflowRoute,
  worktreeId: string,
  sessionId: string
) {
  expect(
    await phone.request(
      'agentSession.create',
      structuredAgentSessionCreateParams({
        sessionId,
        worktree: `id:${worktreeId}`,
        agent: 'claude',
        randomUuid: randomUUID
      })
    )
  ).toMatchObject({ ok: true, result: { ok: true } })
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
  await chatComposer(chat).first().click()
  await page.keyboard.type(`/${route.workflow.slashCommand} Export a table`)
  await page.keyboard.press('Enter')
  return chat
}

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
    electronApp,
    quirkyPage: page,
    claudeStub,
    testRepoPath
  }, info) => {
    test.setTimeout(300000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    const delivery = process.env.FROZEN_RUN ? await linkWorkflow(name, profileDir, page) : null
    const key = delivery?.key ?? bundledKey
    const legacy = join(testRepoPath, spec.legacy)
    await mkdir(dirname(legacy), { recursive: true })
    await writeFile(legacy, 'untouched')
    await configureWorkflowStub(page, claudeStub, {
      ...spec,
      sequence: delivery
        ? [[spec.probe]]
        : spec.followUps.map((step: { tools: unknown[] }) => step.tools)
    })
    const offer = await createDesktopMobilePairingOffer(page)
    const phone = pairMobileClient(offer)
    const old = pairMobileClient(
      offer,
      MOBILE_RUNTIME_CLIENT_CAPABILITIES.filter((c) => c !== CHAT_WORKFLOW_CAPABILITY)
    )
    const sessionId = createStructuredAgentSessionId('claude', randomUUID)
    try {
      await approveWorkflow(page, key)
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
      const chat = await openWorkflowChat(page, phone, route, worktreeId, sessionId)
      const frames = workflowFrames(chat)
      const card = frames.first().contentFrame()
      const hasPanel = delivery?.originalHasPanel ?? true
      const read = () =>
        phone.call<WorkflowSnapshot | null>('agentSession.workflow.read', { sessionId })
      const calls = () => readFile(`${claudeStub.launchLog}.calls`, 'utf8').catch(() => '')
      await expect.poll(calls, { timeout: 45000 }).toContain('"code":0')
      const initialCard = hasPanel ? card : chat
      const visibleAnswer = initialCard.getByRole('radio', { name: spec.answer, exact: true })
      await expect(visibleAnswer).toBeVisible({ timeout: 20000 })
      await expect(chat.getByText('Posted a card.').first()).toBeVisible()
      const snapshot = await read()
      if (!snapshot || snapshot.suspended) {
        throw new Error('Missing workflow snapshot')
      }
      const answerLabel = transcriptAction(snapshot, spec.action).label
      await expect(
        initialCard.getByRole('button', { name: answerLabel, exact: true })
      ).toBeEnabled()
      const dir = info.outputPath('appearance-screenshots')
      await mkdir(dir, { recursive: true })
      await visibleAnswer.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await expect(visibleAnswer).toBeInViewport()
      await captureWorkflow(page, dir, `${name}-card`)
      expect(snapshot).not.toHaveProperty('panel')
      const history = await phone.call<AgentSessionHistoryResult>('agentSession.history', {
        sessionId,
        direction: 'tail',
        limit: 50
      })
      const fence = history.page.fence
      const act = (
        event: ChatEvent,
        current: LiveWorkflow | null,
        expectedRuntimeFence = fence,
        { confirmed, desktop }: { confirmed?: boolean; desktop?: boolean } = {}
      ) => {
        const params = workflowMutation(
          sessionId,
          route,
          expectedRuntimeFence,
          current,
          event,
          confirmed
        )
        return desktop
          ? page.evaluate(
              (json) => window.api.runtime.call(JSON.parse(json)),
              JSON.stringify({ method: workflowAct, params })
            )
          : phone.request(workflowAct, params)
      }
      if (hasPanel) {
        await checkPanelRadio(page, card.getByRole('radio', { name: 'All columns', exact: true }))
      } else {
        expect(await act({ kind: 'draft', values: spec.draft }, snapshot)).toMatchObject({
          ok: true
        })
      }
      await expect.poll(read).toMatchObject({ draft: spec.draft })
      const answer: ChatEvent = { kind: 'action', id: spec.action, values: spec.values }
      if (delivery) {
        await delivery.swap()
        const pinned = await read()
        expect(pinned).toMatchObject({
          instanceId: snapshot.instanceId,
          view: snapshot.view,
          draft: spec.draft
        })
        expect(await act(answer, snapshot)).toMatchObject({ ok: false })
        route = (await catalog()).find((r) => r.pluginKey === key)!
      }
      const race = await Promise.all([
        act(answer, snapshot),
        act(answer, snapshot, fence, { desktop: true })
      ])
      const firstCommand = Date.now()
      expect(race.filter((r) => r.ok)).toHaveLength(1)
      expect(race.filter((r) => !r.ok)).toHaveLength(1)
      await expect
        .poll(async () => (await calls()).trim().split('\n').length, { timeout: 30000 })
        .toBe(2)
      const firstResponse = Date.now()
      const turns = await readFile(`${claudeStub.launchLog}.turns`, 'utf8')
      const initialInstruction =
        delivery?.originalInstruction ?? spec.nextInstruction ?? spec.instruction
      expect(turns.split(initialInstruction).length - 1).toBe(1)
      await captureWorkflow(page, dir, `${name}-answered`)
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
        const replacement = delivery.replacementHasPanel ? card : chat
        await expect(
          replacement.getByRole('button', { name: spec.nextLabel, exact: true })
        ).toBeVisible({ timeout: 20000 })
        expect(turns.split(spec.nextInstruction).length - 1).toBe(1)
        await captureWorkflow(page, dir, `${name}-replacement`)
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
            const started = await act(
              { kind: 'start', text: response.start },
              null,
              tail.page.fence
            )
            if (!started.ok) {
              throw new Error(JSON.stringify(started.error))
            }
            // The restarted provider can advance its lease during the first snapshot read.
            let nextInstance = ''
            await expect
              .poll(
                async () => {
                  const fresh = await read()
                  nextInstance = fresh?.active && !fresh.suspended ? fresh.instanceId : ''
                  return nextInstance !== '' && nextInstance !== instanceId
                },
                { timeout: 30000, message: 'New workflow receives its own active record' }
              )
              .toBe(true)
            instanceId = nextInstance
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
          const title = card.getByText(response.title, { exact: true }).first()
          await expect(title).toBeVisible({ timeout: 15000 })
          await title.evaluate((element) => element.scrollIntoView({ block: 'center' }))
          await captureWorkflow(page, dir, `${name}-${instanceId}-${pending.revision}`)
          const event: ChatEvent = { kind: 'action', id: response.action, values: response.values }
          if (pending.view.blocks.some((block) => block.artifact?.format === 'html')) {
            await expect(frames).toHaveCount(2)
            await expect(
              chat.getByRole('textbox', { name: 'Position (%)', exact: true })
            ).toBeVisible()
            const preview = chat.locator('iframe[data-view-node="html"]')
            await preview.evaluate((element) => element.scrollIntoView({ block: 'start' }))
            await expect.poll(() => previewContents(electronApp, page)).toContain('Export')
            await expect(preview).toBeInViewport()
            expect(await previewContents(electronApp, page, true)).toContain('123')
            await chat.getByRole('button', { name: 'Pick position' }).click()
            const picker = chat.getByRole('button', { name: 'Select a position on this preview' })
            await picker.evaluate((element) => element.scrollIntoView({ block: 'center' }))
            const center = await picker.evaluate((element) => {
              const { width, height } = element.getBoundingClientRect()
              return { x: width / 2, y: height / 2 }
            })
            await picker.click({ position: center })
            await expect.poll(() => previewContents(electronApp, page)).toContain('123')
            await expect(chat.getByRole('textbox', { name: 'Position (%)' })).toHaveValue('50,50')
            await expect.poll(read).toMatchObject({ draft: { position: '50,50' } })
            const approve = frames
              .nth(1)
              .contentFrame()
              .getByRole('button', { name: 'Looks right', exact: true })
            await clickPanelAction(page, approve, dir, `${name}-review`)
            continue
          }
          if (response.confirmed) {
            expect(await act(event, pending, latest.page.fence)).toMatchObject({ ok: false })
            const protectedAction = transcriptAction(pending, response.action)
            if (!protectedAction.confirm) {
              throw new Error(`Missing confirmation for ${response.action}`)
            }
            const nativeButton = chat.getByRole('button', {
              name: protectedAction.label,
              exact: true
            })
            await expect(nativeButton).toBeVisible()
            if (protectedAction.confirm === 'authorize' && response.action === 'sign') {
              const fromPanel = workflowMutation(
                sessionId,
                route,
                latest.page.fence,
                pending,
                event,
                true,
                { instanceId: pending.instanceId, panelRevision: route.revision }
              )
              expect(await phone.request(workflowAct, fromPanel)).toMatchObject({ ok: false })
              await expect(
                chat.getByRole('textbox', { name: 'Comment', exact: true })
              ).toBeVisible()
              await nativeButton.click()
              await expect(
                chat.getByText('Authorize the content shown in this workflow?', { exact: true })
              ).toBeVisible()
              await chat.getByRole('button', { name: 'Cancel', exact: true }).click()
            }
          }
          const accepted = await act(event, pending, latest.page.fence, {
            confirmed: response.confirmed
          })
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
      await expect(frames).toHaveCount(0)
      expect((await catalog()).some((r) => r.pluginKey === key)).toBe(false)
      expect(await readFile(legacy, 'utf8')).toBe('untouched')
    } finally {
      phone.dispose()
      old.dispose()
      await delivery?.close()
    }
  })

  if (process.env.FROZEN_RUN) {
    continue
  }
  test(`a linked workflow keeps drafts through panel fallback and reload · ${name}`, async ({
    quirkyPage: page,
    claudeStub
  }, info) => {
    test.setTimeout(180000)
    await waitForSessionReady(page)
    const worktreeId = await waitForActiveWorktree(page)
    const offer = await createDesktopMobilePairingOffer(page)
    const linked = await linkWorkflowPanel(name, page)
    const phone = pairMobileClient(offer)
    const sessionId = createStructuredAgentSessionId('claude', randomUUID)
    const read = () =>
      phone.call<WorkflowSnapshot | null>('agentSession.workflow.read', { sessionId })
    const readWithPanel = () =>
      phone.call<WorkflowSnapshot | null>('agentSession.workflow.read', {
        sessionId,
        includePanel: true
      })
    try {
      await configureWorkflowStub(page, claudeStub, {
        ...spec,
        input: {
          ...spec.input,
          questions: [
            ...spec.input.questions,
            {
              id: 'preview-format',
              type: 'single',
              prompt: 'Which preview format?',
              options: [
                { id: 'csv', label: 'CSV preview', preview_html: '<p>Comma-separated</p>' },
                { id: 'tsv', label: 'TSV preview' }
              ]
            },
            {
              id: 'diagram',
              type: 'text',
              prompt: 'What should the export be called?',
              diagram: 'graph LR\nColumns --> Export'
            }
          ]
        },
        sequence: [[], [spec.probe]]
      })
      await approveWorkflow(page, linked.key)
      const catalog = () => phone.call<WorkflowRoute[]>('plugins.workflowCatalog', {})
      await expect.poll(async () => (await catalog()).map((r) => r.pluginKey)).toContain(linked.key)
      const route = (await catalog()).find((r) => r.pluginKey === linked.key)!
      const chat = await openWorkflowChat(page, phone, route, worktreeId, sessionId)
      const frames = workflowFrames(chat)
      const card = frames.first().contentFrame()
      await expect(card.getByRole('radio', { name: spec.answer, exact: true })).toBeVisible({
        timeout: 45000
      })
      await expect(frames.first()).toHaveAttribute('sandbox', 'allow-scripts')
      expect(
        await card.locator('html').evaluate(() => {
          try {
            return Boolean(window.parent.document)
          } catch {
            return false
          }
        })
      ).toBe(false)
      const preview = chat.getByRole('radio', { name: 'TSV preview', exact: true })
      await expect(preview).toBeVisible()
      const previewFrame = chat.locator('iframe[data-view-node="html"][title="CSV preview"]')
      await expect(previewFrame).toBeVisible()
      await previewFrame.scrollIntoViewIfNeeded()
      const example = previewFrame.contentFrame().locator('iframe#agent')
      await expect(example).toHaveAttribute('sandbox', '')
      const dir = info.outputPath('appearance-screenshots')
      await mkdir(dir, { recursive: true })
      // This sandbox forbids script execution, including Electron's executeJavaScript.
      await expect(example).toHaveAttribute('srcdoc', /<p>Comma-separated<\/p>/)
      const box = await previewFrame.boundingBox()
      if (!box) {
        throw new Error('Missing choice preview')
      }
      const screenshot = await captureWorkflow(page, dir, `${name}-preview`)
      const contrast = await page.evaluate(
        async ({ screenshot, box }) => {
          const bytes = Uint8Array.from(atob(screenshot), (c) => c.charCodeAt(0))
          const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
          const scale = image.width / window.innerWidth
          const canvas = new OffscreenCanvas(Math.floor(box.width - 16), 60)
          const context = canvas.getContext('2d')!
          context.drawImage(
            image,
            (box.x + 8) * scale,
            (box.y + 10) * scale,
            canvas.width * scale,
            canvas.height * scale,
            0,
            0,
            canvas.width,
            canvas.height
          )
          image.close()
          const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
          let dark = 255,
            light = 0
          for (let i = 0; i < data.length; i += 4) {
            dark = Math.min(dark, data[i]!)
            light = Math.max(light, data[i]!)
          }
          return light - dark
        },
        { screenshot, box }
      )
      expect(contrast).toBeGreaterThan(100)
      await expect(
        chat.getByRole('textbox', { name: 'What should the export be called?', exact: true })
      ).toBeVisible()
      await expect(chat.locator('[data-qmd-data="mermaid"] svg')).toBeVisible({ timeout: 20000 })

      await checkPanelRadio(page, card.getByRole('radio', { name: 'All columns', exact: true }))
      await expect.poll(read).toMatchObject({ draft: spec.draft })
      const before = await read()
      if (!before || before.suspended) {
        throw new Error('Missing linked workflow snapshot')
      }

      const unresponsive = 'Panel waiting for initialization'
      const fallbackRevision = await linked.replacePanel(`<h1>${unresponsive}</h1>`)
      await expect.poll(readWithPanel, { timeout: 20000 }).toMatchObject({
        instanceId: before.instanceId,
        revision: before.revision,
        route: { revision: fallbackRevision },
        panel: { html: expect.stringContaining(unresponsive) },
        draft: spec.draft
      })
      const nativeAnswer = chat.getByRole('radio', { name: spec.answer, exact: true })
      await expect(nativeAnswer).toBeVisible({ timeout: 20000 })
      await expect(frames).toHaveCount(0, { timeout: 20000 })
      await preview.check()
      const nativeDraft = { ...spec.draft, 'q.preview-format': 'tsv' }
      await expect.poll(read).toMatchObject({ draft: nativeDraft })
      await nativeAnswer.check()
      const updatedDraft = { ...spec.values, 'q.preview-format': 'tsv' }
      await expect.poll(read).toMatchObject({ draft: updatedDraft })

      const reloadedRevision = await linked.replacePanel(`${linked.source}
<p data-reload-probe hidden></p>
<script>
let checkedScope = false
window.quirky.on('panel-slot', async ({ value }) => {
  if (checkedScope || value.busy || !value.blocks.some((block) => block.id === 'question-scope')) return
  checkedScope = true
  const { token, values } = value
  const height = Math.ceil(document.getElementById('workflow').getBoundingClientRect().height)
  await window.quirky.call('workflow.resize', { token, height })
  const [ownField, privateField, otherAction] = await Promise.allSettled([
    window.quirky.call('workflow.update', { token, id: 'q.scope', value: values['q.scope'] }),
    window.quirky.call('workflow.update', { token, id: 'q.preview-format', value: 'csv' }),
    window.quirky.call('workflow.act', { token, id: 'submit' })
  ])
  document.querySelector('[data-reload-probe]').textContent = [
    Object.hasOwn(values, 'q.preview-format') ? 'shared' : 'withheld',
    ownField.status,
    privateField.status,
    otherAction.status
  ].join(' · ')
})
</script>`)
      await expect(card.locator('[data-reload-probe]')).toHaveText(
        'withheld · fulfilled · rejected · rejected',
        { timeout: 20000 }
      )
      await expect(card.getByRole('radio', { name: spec.answer, exact: true })).toBeChecked()
      await expect(nativeAnswer).toHaveCount(0)
      await expect(preview).toBeChecked()
      const current = await read()
      if (!current || current.suspended) {
        throw new Error('Missing reloaded workflow snapshot')
      }
      expect(current).toMatchObject({
        instanceId: before.instanceId,
        revision: before.revision,
        route: { revision: reloadedRevision },
        draft: updatedDraft
      })
      const { page: history } = await phone.call<AgentSessionHistoryResult>(
        'agentSession.history',
        {
          sessionId,
          direction: 'tail',
          limit: 10
        }
      )
      const staleRequests: { binding: PanelBinding; event: ChatEvent }[] = [
        {
          binding: { instanceId: current.instanceId, panelRevision: linked.revision },
          event: { kind: 'draft', values: spec.draft }
        },
        {
          binding: { instanceId: randomUUID(), panelRevision: current.route.revision },
          event: { kind: 'action', id: 'pause', values: {} }
        }
      ]
      for (const { binding, event } of staleRequests) {
        const params = workflowMutation(
          sessionId,
          current.route,
          history.fence,
          current,
          event,
          false,
          binding
        )
        expect(await phone.request(workflowAct, params)).toMatchObject({ ok: false })
      }
      expect(await read()).toMatchObject({ paused: false, draft: updatedDraft })

      const sideFrames = workflowFrames(chat, 'sidePanel')
      const pause = sideFrames
        .first()
        .contentFrame()
        .getByRole('button', { name: 'Pause', exact: true })
      await expect(pause).toBeVisible()
      await pause.scrollIntoViewIfNeeded()
      await page.mouse.move(0, 0)
      const warning = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--warning-action').trim()
      )
      expect(warning).not.toBe('')
      const fill = await pause.evaluate((button, warningColor) => {
        const canvas = document.createElement('canvas').getContext('2d')
        if (!canvas) {
          throw new Error('Could not compare workflow button colors')
        }
        canvas.fillStyle = warningColor
        const expected = canvas.fillStyle
        canvas.fillStyle = getComputedStyle(button).backgroundColor
        return { expected, actual: canvas.fillStyle }
      }, warning)
      expect(fill.actual).toBe(fill.expected)
      await captureWorkflow(page, dir, `${name}-side-panel`)
      await pause.click()
      await expect.poll(read).toMatchObject({ paused: true, draft: updatedDraft })
      await expect(frames).toHaveCount(0)
      await expect(sideFrames).toHaveCount(0)
      await chat.getByRole('button', { name: 'Resume', exact: true }).click()
      await expect.poll(read).toMatchObject({ paused: false, draft: updatedDraft })
      await expect(card.getByRole('radio', { name: spec.answer, exact: true })).toBeChecked()
      await expect(chat.getByText('Ready for implementation.', { exact: true })).toBeVisible()
      const submit = frames
        .last()
        .contentFrame()
        .getByRole('button', { name: transcriptAction(current, spec.action).label, exact: true })
      await clickPanelAction(page, submit, dir, `${name}-resumed`)
      await expect
        .poll(async () => {
          const saved = await read()
          return {
            decisions: saved && !saved.suspended ? saved.view.rail?.map((block) => block.id) : [],
            errors: await page.locator('[data-sonner-toast][data-type=error]').allTextContents()
          }
        })
        .toMatchObject({ decisions: expect.arrayContaining(['decision.scope']), errors: [] })
      await expect.poll(read, { timeout: 30000 }).toMatchObject({
        instanceId: before.instanceId,
        view: {
          attention: spec.probe.input.title,
          rail: expect.arrayContaining([
            expect.objectContaining({
              id: 'decision.scope',
              body: expect.stringContaining(spec.answer)
            }),
            expect.objectContaining({
              id: 'decision.preview-format',
              body: expect.stringContaining('TSV preview')
            })
          ])
        }
      })
    } finally {
      phone.dispose()
      await linked.close()
    }
  })
}
