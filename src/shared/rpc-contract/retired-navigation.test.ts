import { expect, it } from 'vitest'
import { RightSidebarTabParam, TopLevelViewSchema } from './client-ui-params'

it('does not accept retired client UI routes or translate them into plugin panels', () => {
  for (const view of ['ledger', 'workstreams-archive', 'workstream-dashboard', 'issues']) {
    expect(TopLevelViewSchema.safeParse(view).success).toBe(false)
  }
  for (const tab of ['ledger', 'issues', 'workstream']) {
    expect(RightSidebarTabParam.safeParse(tab).success).toBe(false)
  }
  expect(RightSidebarTabParam.parse('plugin:lab.notebook/notes')).toBe('plugin:lab.notebook/notes')
})
