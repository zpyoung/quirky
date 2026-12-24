import { registerAsk } from './helpers/register-ask'
import { test, expect } from './helpers/quirky-app'
import { cancelAsk, openAskCard, setupAskPane } from './helpers/ask-card-page'
import { waitForSessionReady } from './helpers/store'

test.describe('Ask card Submit', () => {
  test('stays grey until the card holds an answer', async ({ quirkyPage }, testInfo) => {
    const { paneKey, worktreeId } = await setupAskPane(quirkyPage)
    const question = 'How far back should Hide store go?'
    const askId = await registerAsk(quirkyPage, {
      paneKey,
      worktreeId,
      questionId: 'hide_scope',
      question
    })
    try {
      const field = await openAskCard(quirkyPage, question)
      const submit = quirkyPage.getByRole('button', { name: 'Submit' })
      await expect(submit).toBeDisabled()
      await quirkyPage.screenshot({
        path: testInfo.outputPath('appearance-screenshots/ask-submit-grey-empty.png')
      })

      await field.fill('Going forward')
      await expect(submit).toBeEnabled()
      await quirkyPage.screenshot({
        path: testInfo.outputPath('appearance-screenshots/ask-submit-lit-answered.png')
      })
    } finally {
      await cancelAsk(quirkyPage, askId)
    }
  })

  test('keeps Yes and No in view under a long hold action', async ({ quirkyPage }, testInfo) => {
    await waitForSessionReady(quirkyPage)
    // the action text from the round-17 hold whose code pushed Yes and No out of the card
    const action = [
      'The avatar wants to: Run a project action from plugins.listActions with the listed generation and inputs',
      '',
      'It acts on something outside what this turn is about.',
      '',
      'Exact action:',
      'plugins.runAction',
      '{',
      '  "pluginKey": "quirky.issues",',
      '  "generation": "463291bf-5019-49c8-ae99-8b4057439ab5",',
      '  "projectKey": "project:github:zpyoung/workday-shopscout",',
      '  "version": 1,',
      '  "name": "update",',
      '  "input": {',
      '    "id": "WRK6-16",',
      '    "ifRevision": 1,',
      '    "status": "canceled"',
      '  }',
      '}'
    ].join('\n')
    // a page can't register an ask with no pane, so the hold goes straight into the global stack
    const askId = 'e2e-long-hold'
    await quirkyPage.evaluate(
      ({ id, question }) => {
        window.__store?.setState({
          globalAsks: [
            {
              askId: id,
              paneKey: null,
              status: 'pending',
              partial: {},
              spec: {
                questions: [
                  {
                    id: 'allow',
                    type: 'confirm',
                    header: 'The avatar needs you',
                    question,
                    required: true
                  }
                ]
              }
            }
          ]
        })
      },
      { id: askId, question: action }
    )
    try {
      const card = quirkyPage.getByRole('region', { name: 'Request waiting for your answer' })
      await expect(card).toBeVisible({ timeout: 10_000 })
      const yes = card.getByRole('button', { name: 'Yes', exact: true })
      const no = card.getByRole('button', { name: 'No', exact: true })
      await expect(yes).toBeInViewport()
      await expect(no).toBeInViewport()
      await expect(card.getByRole('button', { name: 'Submit' })).toBeDisabled()

      const detail = card.getByRole('region', { name: 'The avatar needs you' })
      await expect(detail).toHaveText(action, { useInnerText: true })
      expect(await detail.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
        true
      )
      const cardBox = await card.boundingBox()
      const noBox = await no.boundingBox()
      expect(cardBox).not.toBeNull()
      expect(noBox).not.toBeNull()
      expect(noBox!.y + noBox!.height).toBeLessThanOrEqual(cardBox!.y + cardBox!.height)
      await detail.focus()
      await expect(detail).toBeFocused()
      await quirkyPage.keyboard.press('End')
      await expect
        .poll(() =>
          detail.evaluate((element) => {
            const range = document.createRange()
            range.selectNodeContents(element)
            const box = element.getBoundingClientRect()
            const text = range.getBoundingClientRect()
            return text.bottom <= box.bottom + 1
          })
        )
        .toBe(true)
      await quirkyPage.screenshot({
        path: testInfo.outputPath('appearance-screenshots/ask-long-hold-choices-visible.png')
      })

      await yes.click()
      await expect(card.getByRole('button', { name: 'Submit' })).toBeEnabled()
    } finally {
      await quirkyPage.evaluate(() => window.__store?.setState({ globalAsks: [] }))
    }
  })
})
