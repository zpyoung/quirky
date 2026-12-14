import type { Locator } from '@stablyai/playwright-test'
import { expect } from './quirky-app'

/**
 * The migration panel's status reads across the whole section, with its actions on a row of their
 * own below it, however many actions it offers: none of them squeezes the status into a column.
 */
export async function expectMigrationActionsOnTheirOwnRow(migration: Locator): Promise<void> {
  const state = migration.getByTestId('mercury-migration-state')
  const actions = migration.getByTestId('mercury-migration-actions')
  await expect(state).toBeVisible()
  await expect(actions).toBeVisible()
  const [section, stateBox, actionsBox] = await Promise.all([
    migration.boundingBox(),
    state.boundingBox(),
    actions.boundingBox()
  ])
  if (!section || !stateBox || !actionsBox) {
    throw new Error('the migration panel is not laid out')
  }
  expect(stateBox.width, 'the status spans the section').toBeGreaterThan(section.width * 0.9)
  expect(actionsBox.y, 'the actions sit below the status').toBeGreaterThanOrEqual(
    stateBox.y + stateBox.height
  )
}
