import { expect, it } from 'vitest'
import { toolsToHoldBack } from './tool-selection-host'

const PI_TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find']
const tools = (names: readonly string[], owner: 'pi' | 'extension' = 'pi') =>
  names.map((name) => ({ name, owner }))

it.each([
  ['explore', 'folder', ['bash', 'edit', 'write']],
  ['edit', 'folder', ['bash']],
  ['verify', 'folder', ['edit', 'write', 'find']],
  ['review', 'folder', ['bash', 'edit', 'write']],
  // Only a git worktree has a diff to read.
  ['review', 'git-worktree', ['edit', 'write']],
  [null, 'folder', []]
] as const)('holds back what %s in a %s can do without', (task, kind, expected) => {
  expect(toolsToHoldBack({ task, pins: [] }, tools(PI_TOOLS), kind)).toEqual(expected)
})

it('keeps pinned tools and everything that isn’t one of Pi’s own', () => {
  const active = [
    ...tools(['read', 'bash', 'edit', 'grep', 'find', 'powershell']),
    ...tools(['write', 'jira_search'], 'extension')
  ]
  expect(toolsToHoldBack({ task: 'explore', pins: ['edit'] }, active, 'folder')).toEqual(['bash'])
})

it('keeps the shell where it is the only way to search', () => {
  const active = tools(['read', 'bash', 'edit', 'write'])
  expect(toolsToHoldBack({ task: 'explore', pins: [] }, active, 'folder')).toEqual([
    'edit',
    'write'
  ])
})
