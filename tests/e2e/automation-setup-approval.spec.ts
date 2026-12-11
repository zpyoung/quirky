import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

const NAME = 'Setup approval fixture'
const SETUP = 'printf setup-review'
const TAB = 'printf tab-review'

test('saving a paused automation pins the reviewed setup and terminal tab commands', async ({
  quirkyPage: page
}, testInfo) => {
  const repoPath = testInfo.outputPath('approval-repo')
  mkdirSync(repoPath, { recursive: true })
  const git = (args: string[]) => execFileSync('git', ['-C', repoPath, ...args], { stdio: 'pipe' })
  git(['init', '-b', 'main'])
  writeFileSync(
    join(repoPath, 'quirky.yaml'),
    [
      'scripts:',
      `  setup: ${SETUP}`,
      'defaultTabs:',
      '  - title: Review',
      `    command: ${TAB}`,
      ''
    ].join('\n')
  )
  git(['add', 'quirky.yaml'])
  git([
    '-c',
    'user.name=Quirky E2E',
    '-c',
    'user.email=e2e@test.local',
    'commit',
    '-m',
    'Fixture setup'
  ])

  await waitForSessionReady(page)
  await page.evaluate(
    async ({ name, repoPath }) => {
      const store = window.__store?.getState()
      const repo = await store?.addRepoPath(repoPath)
      if (!store || !repo) {
        throw new Error('Could not open the fixture repository')
      }
      const response = await window.api.runtime.call({
        method: 'automation.create',
        params: {
          name,
          prompt: 'Review the fixture.',
          agentId: 'codex',
          repo: `id:${repo.id}`,
          enabled: false,
          workspaceMode: 'new_per_run',
          baseBranch: 'main',
          setupDecision: 'run',
          timezone: 'UTC',
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          dtstart: Date.now()
        }
      })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      store.openAutomationsPage()
    },
    { name: NAME, repoPath }
  )

  await page.getByRole('button', { name: /^Setup approval fixture/ }).click()
  await page.getByRole('button', { name: 'Edit automation', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Edit automation' })
  await editor.getByRole('button', { name: 'Advanced', exact: true }).click()
  await expect(
    editor.getByRole('checkbox', { name: 'Run setup for each new workspace' })
  ).toBeChecked()
  await expect(
    editor.getByText('Review shared setup and terminal tab commands when you save.', {
      exact: false
    })
  ).toBeVisible()
  await editor.getByRole('button', { name: 'Save Changes' }).click()

  const review = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('button', { name: 'Approve', exact: true }) })
  await expect(review.getByText(SETUP, { exact: false })).toBeVisible()
  await expect(review.getByText(TAB, { exact: false })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('appearance-screenshots/setup-approval.png') })
  await review.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(editor).toBeHidden()

  const expectedHash = createHash('sha256')
    .update(`${SETUP}\n\n# defaultTabs[0] Review\n${TAB}`)
    .digest('hex')
  const saved = await page.evaluate(async () => {
    const response = await window.api.runtime.call({ method: 'automation.list' })
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  })
  expect(saved).toMatchObject({
    automations: [
      { name: NAME, enabled: false, setupDecision: 'run', approvedSetupHash: expectedHash }
    ]
  })
})
