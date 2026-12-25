// The preset that the tests open, and what a workspace shows of it.
import type { Page } from '@stablyai/playwright-test'
import { link, saveResource, savedFile } from './preset-panel'
import { readTabLayout } from './workspace-tab-layout'

export const PRESET = 'Release day'
export const notes = 'Release notes'
export const script = 'Release script'
export const guide = 'Runner guide'
export const shell = 'Release shell'
export const OPEN = 'Already open'
export const WILL_OPEN = 'Will open'

/** `src/index.ts` is the one that a workspace already has open, with an unsaved edit. */
export async function saveReleaseResources(page: Page, projectKey: string, guideUrl: string) {
  return {
    notes: await saveResource(page, projectKey, notes, savedFile('src/notes.ts')),
    script: await saveResource(page, projectKey, script, savedFile('src/index.ts')),
    guide: await saveResource(page, projectKey, guide, link(guideUrl))
  }
}

export const tabsOf = async (page: Page, workspaceId: string, kind: 'browser' | 'editor') =>
  (await readTabLayout(page, workspaceId)).tabs.filter((tab) => tab.kind === kind)
