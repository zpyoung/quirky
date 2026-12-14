import { expect, it } from 'vitest'
import { RightSidebarTabParam, TopLevelViewSchema } from './client-ui-params'

it('does not accept retired client UI routes or translate them into plugin panels', () => {
  expect(TopLevelViewSchema.safeParse('ledger').success).toBe(false)
  for (const tab of ['ledger', 'issues']) {
    expect(RightSidebarTabParam.safeParse(tab).success).toBe(false)
  }
  expect(RightSidebarTabParam.parse('plugin:lab.notebook/notes')).toBe('plugin:lab.notebook/notes')
})
