import { SUPPORTED_UI_LOCALES } from '../../src/shared/ui-locale'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAYUlEQVR4nO3PIREAIBAAMFqhMWgyUYMun4QQaBQZEO92twIrZ/RUde1URUBAQEBAQEBAQEBAQEBAQEDgO9BiprrRUgkICAgICAgICAgICAgICAgICAgICAgIfHuebLmH1pKnMwAAAABJRU5ErkJggg=='

test('pastes a screenshot and attaches a file when filing an issue', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await page.getByRole('button', { name: 'Issues', exact: true }).first().click()
  const issuesPanel = page.getByRole('region', { name: 'Issues', exact: true })
  await issuesPanel.getByRole('button', { name: 'New issue', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New issue' })
  const title = 'Review the attached evidence'
  await dialog.getByRole('textbox', { name: 'Issue title' }).fill(title)
  const fileInput = dialog.locator('input[type=file]')
  await fileInput.setInputFiles(
    Array.from({ length: 13 }, (_, index) => ({
      name: `rejected-${index}.txt`,
      mimeType: 'text/plain',
      buffer: Buffer.from('Synthetic file')
    }))
  )
  await expect(dialog.getByRole('alert')).toHaveText('An issue can have up to 12 attachments.')
  await expect(dialog.getByText('rejected-0.txt', { exact: true })).toHaveCount(0)
  await dialog.getByRole('textbox', { name: 'Description' }).evaluate((element, png) => {
    const data = new DataTransfer()
    const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0))
    data.items.add(new File([bytes], 'evidence.png', { type: 'image/png' }))
    element.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
    )
  }, PNG)
  await fileInput.setInputFiles([
    {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Review the attachments.')
    },
    {
      name: 'diagram.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
    }
  ])
  await expect(dialog.getByText('evidence.png', { exact: true })).toBeVisible()
  await expect(dialog.getByText('notes.txt', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).toBeHidden()
  await issuesPanel.getByRole('button', { name: 'Open in the Issues page', exact: true }).click()
  await page.getByRole('button', { name: /^Backlog\b/ }).click()
  await page.getByText(title, { exact: true }).click()
  const attachments = page.getByRole('region', { name: 'Attachments', exact: true })
  await expect(attachments.getByText('notes.txt', { exact: true })).toBeVisible()
  await expect(attachments.getByRole('button', { name: 'Download diagram.svg' })).toBeVisible()
  await expect(attachments.getByRole('button', { name: 'Preview diagram.svg' })).toHaveCount(0)
  await attachments.getByRole('button', { name: 'Preview evidence.png' }).click()
  const image = attachments.getByRole('img', { name: 'evidence.png' })
  await expect
    .poll(() =>
      image.evaluate((element) => (element instanceof HTMLImageElement ? element.naturalWidth : 0))
    )
    .toBe(64)
  await page.screenshot({ path: testInfo.outputPath('issue-attachments.png') })
})

test('renders Issues quick-create actions in every built-in language without filing', async ({
  quirkyPage: page
}, testInfo) => {
  const labels = {
    en: ['Issues', 'New issue', 'Issue title', 'Attach files', 'Create', 'Cancel'],
    es: [
      'Incidencias',
      'Nueva incidencia',
      'Título de la incidencia',
      'Adjuntar archivos',
      'Crear',
      'Cancelar'
    ],
    fr: [
      'Tickets',
      'Nouveau ticket',
      'Titre du ticket',
      'Joindre des fichiers',
      'Créer',
      'Annuler'
    ],
    ja: ['課題', '新しい課題', '課題のタイトル', 'ファイルを添付', '作成', 'キャンセル'],
    ko: ['이슈', '새 이슈', '이슈 제목', '파일 첨부', '만들기', '취소'],
    zh: ['议题', '新建议题', '议题标题', '添加附件', '创建', '取消']
  } as const

  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  const railButton = page.locator('[data-rail-tool="issues"]')
  await railButton.click()
  for (const locale of SUPPORTED_UI_LOCALES) {
    await test.step(locale, async () => {
      const [issues, newIssue, title, attach, create, cancel] = labels[locale]
      await page.evaluate(
        (uiLanguage) => window.__store!.getState().updateSettingsOrThrow({ uiLanguage }),
        locale
      )
      await expect(railButton).toHaveAccessibleName(issues)
      const panel = page.getByRole('region', { name: issues, exact: true })
      await panel.getByRole('button', { name: newIssue, exact: true }).click()
      const dialog = page.getByRole('dialog', { name: newIssue, exact: true })
      await expect(dialog.getByRole('textbox', { name: title, exact: true })).toBeVisible()
      await expect(dialog.getByRole('button', { name: attach, exact: true })).toBeVisible()
      await expect(dialog.getByRole('button', { name: create, exact: true })).toBeDisabled()
      await dialog.screenshot({ path: testInfo.outputPath(`issues-localization-${locale}.png`) })
      await dialog.getByRole('button', { name: cancel, exact: true }).click()
      await expect(dialog).toBeHidden()
    })
  }
})
