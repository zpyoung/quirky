import { registerAsk } from './helpers/register-ask'
import { test, expect } from './helpers/quirky-app'
import { cancelAsk, openAskCard, setupAskPane } from './helpers/ask-card-page'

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
})
