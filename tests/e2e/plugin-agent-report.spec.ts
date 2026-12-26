/**
 * A report from Pi-Bolt's `present` tool, end to end: turn its module on, ask for a report, and read
 * it in the built-in view, after a restart and in Pi-Bolt's own view. The extension is the real one,
 * packed; the program that loads it is a stand-in.
 */

import { randomUUID } from 'node:crypto'
import type { Locator, Page, TestInfo } from '@stablyai/playwright-test'
import { z } from 'zod'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../src/shared/structured-agent-session-mutation'
import { ViewReplyResultSchema } from '../../src/shared/view-spec/view-interaction-record'
import { createDesktopMobilePairingOffer } from './helpers/paired-electron-client'
import { pairMobileClient, type PairedMobileClient } from './helpers/paired-mobile-client'
import { answerRows } from './helpers/decision-card-chat'
import {
  allowAgent,
  allowView,
  capture,
  captureThemes,
  closeSettings,
  composerStop,
  expectReply,
  linkPlugin,
  modulesRow,
  openNewChat,
  openPluginSettings,
  packPlugin,
  readChatTab,
  reviewModules,
  send,
  startQuirky,
  turnModuleOn,
  visibleChat,
  type Quirky
} from './helpers/plugin-agent-chat-steps'
import { createPiBoltStandIn } from './helpers/plugin-agent-stub'
import { expect, test } from './helpers/quirky-app'

const SUMMARY = 'The bundle grew by 38 KB, mostly from one new dependency.'

/** One summary as a reply, one report with its cells, and nothing said twice. */
async function expectOneReport(chat: Locator): Promise<void> {
  const report = chat.locator('[data-chat-row="visual"]')
  await expect(report).toHaveCount(1, { timeout: 30_000 })
  await expect(report).toContainText('Bundle size')
  await expect(report).toContainText('412 KB')
  await expect(report.getByRole('cell', { name: 'date-fns-tz' })).toBeVisible()
  await expect(report).not.toContainText(SUMMARY)
  await expect(chat.getByText(SUMMARY, { exact: true })).toHaveCount(1)
}

/** Goes through the choices of when the agent may show a report, with a picture of each, and saves
 *  the last. */
async function chooseTextOnly(page: Page, testInfo: TestInfo): Promise<void> {
  await openPluginSettings(page)
  const dialog = await reviewModules(page)
  const modes = dialog.getByRole('radiogroup', { name: 'When to show reports' })
  await expect(modes.getByRole('radio', { name: 'When you ask' })).toBeChecked()
  for (const [mode, name] of [
    ['Automatic', 'report-setting-automatic'],
    ['When you ask', 'report-setting-on-request'],
    ['Text only', 'report-setting']
  ] as const) {
    await modes.getByRole('radio', { name: mode }).click()
    await captureThemes(page, testInfo, name, modes)
  }
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect(modulesRow(page)).toContainText('Allowed')
  await closeSettings(page)
}

/** What a person can read of each coding report without opening or choosing anything. */
const CODING_REPORTS = [
  {
    name: 'decision',
    title: 'Where to keep build results',
    shows: ['remote · The shared remote cache (recommended)', 'Adds 300 ms to a miss']
  },
  {
    name: 'review',
    title: 'Review of the retry change',
    shows: [
      'r-1 · high · A permanent error keeps the list polling',
      '[x] Security review passed',
      'the agent says it passed'
    ]
  },
  {
    name: 'behavior',
    title: 'What the plugin retry change does',
    shows: ['If the error is permanent, this could poll for as long as the app is open']
  },
  {
    name: 'plan',
    title: 'Move the plugin list to the host',
    shows: ['client · Ask the host first', 'after contract, host', 'Removing the old store']
  },
  {
    name: 'benchmark',
    title: 'Cold start before and after',
    shows: [
      'cold · Cold start',
      '-27.3%',
      'no percentage: the baseline is 0',
      'not compared: the units differ'
    ]
  }
]
const CONTROLS = ['button', 'a', 'input', 'select', 'textarea', '[role="button"]', ':disabled']

/** Everything the report says is there to read, and nothing in it asks to be used. */
async function expectCodingReport(
  chat: Locator,
  { title, shows }: { title: string; shows: string[] }
): Promise<Locator> {
  const report = chat.locator('[data-chat-row="visual"]', { hasText: title })
  await expect(report).toHaveCount(1, { timeout: 30_000 })
  for (const text of [...shows, 'the agent; ']) {
    await expect(report.getByText(text).first()).toBeVisible()
  }
  const controls = CONTROLS.map((control) => `[data-view-node] ${control}`).join(', ')
  await expect(report.locator(controls)).toHaveCount(0)
  // The summary is a reply of its own, where Markdown could draw a box that looks ticked.
  await expect(chat.locator('.qmd input, .qmd :disabled')).toHaveCount(0)
  await expect
    .poll(() => report.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeLessThanOrEqual(1)
  return report
}

// oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
test('a report shows once in the built-in view and in Pi-Bolt’s own', async ({}, testInfo) => {
  test.setTimeout(240_000)
  // The module only runs on a build with a committed report, and only Linux has one so far.
  const standIn = createPiBoltStandIn({ platform: 'linux-x64', chatView: true })
  let quirky: Quirky | undefined
  try {
    await packPlugin(standIn)
    quirky = await startQuirky(testInfo, standIn)
    let { page } = quirky
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)
    await turnModuleOn(page, /^Reports/)
    await closeSettings(page)

    let chat = await openNewChat(page)
    await send(page, chat, 'show the report')
    await expectReply(chat, 'The report is above.')
    await expectOneReport(chat)
    await chat.getByText(SUMMARY, { exact: true }).scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'report-built-in-view')

    await chooseTextOnly(page, testInfo)
    await expectOneReport(chat)
    await send(page, chat, 'hello there')
    await expectReply(chat, 'Stand-in reply to: hello there')

    const { worktreeId } = quirky
    page = await quirky.restart()
    const restored = await readChatTab(page, worktreeId)
    await page.locator(`[data-testid="sortable-tab"][data-tab-id="${restored?.id}"]`).click()
    chat = visibleChat(page)
    await expectOneReport(chat)

    await openPluginSettings(page)
    await allowView(page)
    await closeSettings(page)
    const slot = page.locator('[data-chat-view-surface="tab"]:visible')
    await expect(slot).toHaveAttribute('data-plugin-chat-view', /\/pi-bolt$/, { timeout: 30_000 })
    chat = visibleChat(page)
    await expectOneReport(chat)
    await chat.getByText(SUMMARY, { exact: true }).scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'report-pi-bolt-view')
  } finally {
    await quirky?.dispose()
    standIn.dispose()
  }
})

// oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
test('coding reports read whole at any width and leave review notes alone', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const standIn = createPiBoltStandIn({ platform: 'linux-x64', chatView: true })
  let quirky: Quirky | undefined
  try {
    await packPlugin(standIn)
    quirky = await startQuirky(testInfo, standIn)
    const { page, worktreeId } = quirky
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)
    await turnModuleOn(page, /^Reports/)
    await closeSettings(page)
    const notes = () =>
      page.evaluate((id) => window.__store?.getState().getDiffComments(id), worktreeId)
    await page.evaluate(
      (id) =>
        window.__store?.getState().addDiffComment({
          worktreeId: id,
          filePath: 'README.md',
          lineNumber: 1,
          body: 'Keep this note',
          side: 'modified'
        }),
      worktreeId
    )
    const written = await notes()
    expect(written).toHaveLength(1)

    const chat = await openNewChat(page)
    for (const coding of CODING_REPORTS) {
      await page.setViewportSize({ width: 1200, height: 900 })
      await send(page, chat, `show the coding ${coding.name}`)
      await expectReply(chat, `The coding ${coding.name} is above.`)
      const report = await expectCodingReport(chat, coding)
      await report.scrollIntoViewIfNeeded()
      await capture(page, testInfo, `report-${coding.name}`)
      await page.setViewportSize({ width: 640, height: 900 })
      await expectCodingReport(chat, coding)
      await report.scrollIntoViewIfNeeded()
      await capture(page, testInfo, `report-${coding.name}-narrow`)
    }
    expect(await notes()).toEqual(written)
  } finally {
    await quirky?.dispose()
    standIn.dispose()
  }
})

// oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
test('a progress card changes in place and ends with its request', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const standIn = createPiBoltStandIn({ platform: 'linux-x64', chatView: true })
  let quirky: Quirky | undefined
  try {
    await packPlugin(standIn)
    quirky = await startQuirky(testInfo, standIn)
    let { page } = quirky
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)
    await turnModuleOn(page, /^Reports/)
    await closeSettings(page)

    let chat = await openNewChat(page)
    const card = () => chat.locator('[data-chat-row="visual"]', { hasText: 'Fixing the retry' })
    const expectCard = async (...texts: string[]) => {
      await expect(card()).toHaveCount(1, { timeout: 30_000 })
      for (const text of texts) {
        await expect(card()).toContainText(text)
        // The text above the card, which is all a phone shows, says the same.
        await expect(chat.locator('.qmd', { hasText: text })).toHaveCount(1)
      }
    }
    await send(page, chat, 'show the progress')
    await expectReply(chat, 'The progress is above.')
    // The agent said nothing after it opened the card, so only Quirky can have changed it.
    await expectCard('The agent finished its run', 'kept current until your next message')
    await capture(page, testInfo, 'progress-current')

    await send(page, chat, 'hello there')
    await expectReply(chat, 'Stand-in reply to: hello there')
    await expectCard('ended when you sent another message')
    expect(standIn.prompts()).toHaveLength(2)
    await card().scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'progress-ended')

    const { worktreeId } = quirky
    page = await quirky.restart()
    const restored = await readChatTab(page, worktreeId)
    await page.locator(`[data-testid="sortable-tab"][data-tab-id="${restored?.id}"]`).click()
    chat = visibleChat(page)
    await expectCard('The agent finished its run', 'ended when you sent another message')
  } finally {
    await quirky?.dispose()
    standIn.dispose()
  }
})

/** A single choice, several at once, and a plan with changes: what a person picks and writes. */
const CHOICES = [
  {
    name: 'decision',
    title: 'Where to keep build results',
    role: 'radio',
    rows: 4,
    picks: ['disk · A folder on the runner'],
    told: 'Chosen: disk. Not chosen: remote, none.'
  },
  {
    name: 'review',
    title: 'Review of the retry change',
    role: 'checkbox',
    rows: 4,
    picks: ['r-1 · A permanent error keeps the list polling', 'r-3 · The timer name'],
    told: 'Chosen: r-1, r-3. Not chosen: r-2, r-4.'
  },
  {
    name: 'plan',
    title: 'Move the plugin list to the host',
    role: 'checkbox',
    rows: 4,
    picks: ['contract · Write the message contract', 'host · Answer it on the host'],
    note: 'Keep the old store until the next release',
    told: 'Chosen: contract, host. Not chosen: docs, client.'
  }
] as const

/** Pi-Bolt's own view has no working flag, but both views offer Stop for as long as the agent works. */
async function expectAnswered(chat: Locator, text: string): Promise<void> {
  await expect(chat.getByText(text).first()).toBeVisible({ timeout: 30_000 })
  await expect(composerStop(chat)).toBeHidden({ timeout: 30_000 })
}

async function chooseOnce(
  page: Page,
  chat: Locator,
  choice: (typeof CHOICES)[number],
  capturedAs: (state: string) => Promise<void>
): Promise<void> {
  await send(page, chat, `let me choose from the coding ${choice.name}`)
  await expectAnswered(chat, `Waiting for your choice from the ${choice.name}.`)
  const card = chat.locator('[data-view-card]', { hasText: choice.title })
  const options = card.getByRole(choice.role)
  await expect(options).toHaveCount(choice.rows)
  await expect(card.getByRole(choice.role, { checked: true })).toHaveCount(0)
  for (const pick of choice.picks) {
    await card.getByRole(choice.role, { name: pick }).click()
  }
  if ('note' in choice) {
    await card.getByRole('textbox', { name: 'Changes, or another answer' }).fill(choice.note)
  }
  const submit = card.getByRole('button', { name: 'Send this choice' })
  await submit.scrollIntoViewIfNeeded()
  await capturedAs('open')
  await submit.dblclick()

  await expectAnswered(chat, choice.told)
  const sent = answerRows(chat).filter({ hasText: `My answer to "${choice.title}"` })
  await expect(sent).toHaveCount(1)
  if ('note' in choice) {
    await expect(sent).toContainText(choice.note)
  }
  await expect(card.locator('[data-view-answer="answered"]')).toBeVisible()
  await expect(card.locator('[data-view-control]')).toHaveCount(0)
  await card.locator('[data-view-answer="answered"]').scrollIntoViewIfNeeded()
  await capturedAs('answered')
}

// oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
test('a choice from a coding report is one follow-up, in the built-in view and in Pi-Bolt’s own', async ({}, testInfo) => {
  test.setTimeout(300_000)
  const standIn = createPiBoltStandIn({ platform: 'linux-x64', chatView: true })
  let quirky: Quirky | undefined
  try {
    await packPlugin(standIn)
    quirky = await startQuirky(testInfo, standIn)
    const { page } = quirky
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)
    await turnModuleOn(page, /^Reports/)
    await closeSettings(page)
    const chooseFromEach = async (view: string) => {
      const chat = await openNewChat(page)
      if (view === 'pi-bolt-view') {
        const slot = page.locator('[data-chat-view-surface="tab"]:visible')
        await expect(slot).toHaveAttribute('data-plugin-chat-view', /\/pi-bolt$/, {
          timeout: 30_000
        })
      }
      for (const choice of CHOICES) {
        await chooseOnce(page, chat, choice, (state) =>
          capture(page, testInfo, `choice-${choice.name}-${state}-${view}`)
        )
      }
    }
    await chooseFromEach('built-in-view')

    await openPluginSettings(page)
    await allowView(page)
    await closeSettings(page)
    await chooseFromEach('pi-bolt-view')

    const answers = standIn.prompts().filter((prompt) => prompt.includes('My answer to "'))
    expect(answers).toHaveLength(2 * CHOICES.length)
  } finally {
    await quirky?.dispose()
    standIn.dispose()
  }
})

/**
 * The slow-CI scenario of FAB-83 through the managed extension in the built-in view: two of
 * three concrete follow-ups chosen once, the scope and permission guards the host adds beside
 * a choice, a synchronous Pi question still working beside it, the same choice in prose with
 * reports off, a real paired phone reading the persisted answer, and the answered card read
 * again in Pi-Bolt's own view. The presentation comparison
 * behind automatic staying a choice is docs/reference/cards-and-prose.md, with its results in
 * config/scripts/pi-bolt-probe/card-comparison-results (a scripted agent; no paid run).
 */
// oxlint-disable-next-line no-empty-pattern -- This computer has no Claude stand-in fixture.
test('two of three slow-CI improvements are one scoped follow-up, in prose and in both views', async function ({}, testInfo) {
  test.setTimeout(300_000)
  const standIn = createPiBoltStandIn({ platform: 'linux-x64', chatView: true })
  let quirky: Quirky | undefined
  let phone: PairedMobileClient | undefined
  let otherPhone: PairedMobileClient | undefined
  try {
    await packPlugin(standIn)
    quirky = await startQuirky(testInfo, standIn)
    const { page, worktreeId } = quirky
    await linkPlugin(page, standIn.pluginDir)
    await allowAgent(page, standIn)
    await turnModuleOn(page, /^Reports/)
    await closeSettings(page)

    let chat = await openNewChat(page)
    await send(page, chat, 'let me choose from the coding improvements')
    await expectAnswered(chat, 'Waiting for your choice from the improvements.')
    const card = chat.locator('[data-view-card]', { hasText: 'Speed up the slow CI run' })
    await expect(card.getByRole('checkbox')).toHaveCount(3)
    await expect(card.getByRole('checkbox', { checked: true })).toHaveCount(0)
    await card
      .getByRole('checkbox', {
        name: 'cache-index · Cache the index (risk: stale reads; impact: 40% faster)'
      })
      .click()
    await card
      .getByRole('checkbox', {
        name: 'docs-refresh · Docs pass (risk: none; impact: shorter onboarding)'
      })
      .click()
    const submit = card.getByRole('button', { name: 'Send this choice' })
    await submit.scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'choice-improvements-open-built-in-view')
    await submit.dblclick()
    await expectAnswered(chat, 'Chosen: cache-index, docs-refresh. Not chosen: split-tests.')
    await expect(
      chat.getByText('Do only what they chose, as one piece of work.').first()
    ).toBeVisible()
    await expect(
      chat.getByText('This choice passes no check and answers no permission request.').first()
    ).toBeVisible()
    const sent = answerRows(chat).filter({ hasText: 'My answer to "Speed up the slow CI run"' })
    await expect(sent).toHaveCount(1)
    expect(
      standIn.prompts().filter(function (prompt) {
        return prompt.includes('My answer to "')
      })
    ).toHaveLength(1)
    await expect(card.locator('[data-view-answer="answered"]')).toBeVisible()
    await expect(card).toContainText('split-tests')
    await expect(card.locator('[data-view-control]')).toHaveCount(0)
    await card.locator('[data-view-answer="answered"]').scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'choice-improvements-answered-built-in-view')
    // A real second paired session reads the same persisted answer and cannot answer again.
    const sessionId = (await readChatTab(page, worktreeId))?.entityId
    if (!sessionId) {
      throw new Error('the improvements chat has no session id')
    }
    phone = pairMobileClient(await createDesktopMobilePairingOffer(page))
    otherPhone = pairMobileClient(await createDesktopMobilePairingOffer(page))
    const historyOf = async function (client: PairedMobileClient) {
      const raw = await client.call('agentSession.history', {
        sessionId,
        direction: 'tail',
        limit: 50
      })
      const parsed = z
        .object({
          page: z.looseObject({
            fence: z.number(),
            items: z.array(z.looseObject({ body: z.unknown() }))
          })
        })
        .parse(raw)
      return parsed.page
    }
    const history = await historyOf(phone)
    const visualBody = z.looseObject({
      kind: z.literal('visual'),
      viewId: z.string(),
      version: z.number(),
      spec: z.unknown(),
      interaction: z
        .looseObject({
          reply: z
            .looseObject({
              fields: z.array(z.looseObject({ id: z.string(), value: z.unknown() }))
            })
            .optional()
        })
        .optional()
    })
    const visuals = history.items.flatMap(function (item) {
      const visual = visualBody.safeParse(item.body)
      return visual.success ? [visual.data] : []
    })
    const cardData = visuals.at(-1)
    if (!cardData) {
      throw new Error('no card in paired history')
    }
    const choiceField = cardData.interaction?.reply?.fields.find(function (field) {
      return field.id === 'choice'
    })
    expect(choiceField?.value).toEqual(['cache-index', 'docs-refresh'])
    expect(JSON.stringify(cardData.spec)).toContain('split-tests')
    const messageBody = z.looseObject({
      kind: z.literal('message'),
      role: z.string(),
      blocks: z.array(z.looseObject({ type: z.string(), text: z.string().optional() }))
    })
    const answerTexts = history.items.flatMap(function (item) {
      const message = messageBody.safeParse(item.body)
      if (!message.success) {
        return []
      }
      if (message.data.role !== 'user') {
        return []
      }
      const text = message.data.blocks
        .map(function (block) {
          return block.text ?? ''
        })
        .join('')
      return text.includes('My answer to') ? [text] : []
    })
    expect(answerTexts).toHaveLength(1)
    expect(answerTexts[0]).toContain('Speed up the slow CI run')
    expect(answerTexts[0]).toContain('Cache the index')
    expect(answerTexts[0]).toContain('Docs pass')
    expect(answerTexts[0]).not.toContain('Split the test suite')
    const replyFields = {
      viewId: cardData.viewId,
      expectedVersion: cardData.version,
      actionId: 'submit',
      values: { choice: ['split-tests'] }
    }
    const reply = ViewReplyResultSchema.parse(
      await otherPhone.call('agentSession.view.reply', {
        ...replyFields,
        envelope: {
          sessionId,
          clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
          expectedRuntimeFence: history.fence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.view.reply',
            sessionId,
            fields: replyFields
          })
        }
      })
    )
    expect(reply).toMatchObject({ ok: false, reason: 'answered' })
    if (!reply.ok) {
      if (reply.reason === 'answered') {
        if (reply.reply) {
          const answeredChoice = reply.reply.fields.find(function (field) {
            return field.id === 'choice'
          })
          expect(answeredChoice?.value).toEqual(['cache-index', 'docs-refresh'])
        }
      }
    }

    await send(page, chat, 'ask me which color')
    const question = chat.getByRole('group', { name: 'Which color should the button be?' })
    await question.getByRole('button', { name: /Green/ }).click({ timeout: 30_000 })
    await expectReply(chat, 'You chose Green.')

    await chooseTextOnly(page, testInfo)
    // Reports are off, not merely styled as prose: present is not offered, so the same
    // request is answered in text and no new card appears.
    await send(page, chat, 'show the coding improvements')
    await expectReply(
      chat,
      'Three improvements: cache-index (risk: stale reads; impact: 40% faster), split-tests (risk: flaky shards; impact: 25% faster), docs-refresh (risk: none; impact: shorter onboarding).'
    )
    await expect(
      chat.locator('[data-view-card]', { hasText: 'Speed up the slow CI run' })
    ).toHaveCount(1)
    await send(page, chat, 'offer three improvements in ordinary text, no card')
    await expectReply(
      chat,
      'Three improvements: cache-index (risk: stale reads; impact: 40% faster), split-tests (risk: flaky shards; impact: 25% faster), docs-refresh (risk: none; impact: shorter onboarding).'
    )
    await send(page, chat, 'I choose cache-index and docs-refresh. Skip split-tests.')
    await expectReply(chat, 'Chosen: cache-index, docs-refresh. Not chosen: split-tests.')
    await expect(
      chat.locator('[data-view-card]', { hasText: 'Speed up the slow CI run' })
    ).toHaveCount(1)
    await expect(sent).toHaveCount(1)

    await openPluginSettings(page)
    await allowView(page)
    await closeSettings(page)
    const slot = page.locator('[data-chat-view-surface="tab"]:visible')
    await expect(slot).toHaveAttribute('data-plugin-chat-view', /\/pi-bolt$/, { timeout: 30_000 })
    chat = visibleChat(page)
    const ownCard = chat.locator('[data-view-card]', { hasText: 'Speed up the slow CI run' })
    await expect(ownCard).toHaveCount(1, { timeout: 30_000 })
    await expect(ownCard.locator('[data-view-answer="answered"]')).toBeVisible()
    await expect(ownCard).toContainText('split-tests')
    await expect(ownCard.locator('[data-view-control]')).toHaveCount(0)
    await ownCard.locator('[data-view-answer="answered"]').scrollIntoViewIfNeeded()
    await capture(page, testInfo, 'choice-improvements-pi-bolt-view')
    // Reports themselves off, distinct from Text only above: with the module off the
    // present tool is not registered at all, and the same request still falls back to
    // prose in this view with no new card.
    await openPluginSettings(page)
    const modulesDialog = await reviewModules(page)
    await modulesDialog.getByRole('button', { name: 'Turn all off' }).click()
    await expect(modulesDialog).toBeHidden()
    await expect(modulesRow(page)).not.toContainText('Allowed')
    await closeSettings(page)
    const proseText =
      'Three improvements: cache-index (risk: stale reads; impact: 40% faster), split-tests (risk: flaky shards; impact: 25% faster), docs-refresh (risk: none; impact: shorter onboarding).'
    const proseBefore = await chat.getByText(proseText).count()
    await send(page, chat, 'show the coding improvements')
    await expect(chat.getByText(proseText).nth(proseBefore)).toBeVisible({ timeout: 30_000 })
    await expect(composerStop(chat)).toBeHidden({ timeout: 30_000 })
    await expect(
      chat.locator('[data-view-card]', { hasText: 'Speed up the slow CI run' })
    ).toHaveCount(1)
    await capture(page, testInfo, 'choice-improvements-prose-reports-off')
    expect(
      standIn.prompts().filter(function (prompt) {
        return prompt.includes('My answer to "')
      })
    ).toHaveLength(1)
  } finally {
    phone?.dispose()
    otherPhone?.dispose()
    await quirky?.dispose()
    standIn.dispose()
  }
})
