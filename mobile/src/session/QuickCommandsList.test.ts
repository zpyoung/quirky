import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { mountTreeAsync } from '../test-support/mounted-react'
import { QUICK_COMMAND_SEARCH_QUERY_MAX_LENGTH, QuickCommandsList } from './QuickCommandsList'

vi.mock('../components/MobileAgentIcon', () => ({ MobileAgentIcon: 'MobileAgentIcon' }))

function mountList(query: string) {
  return mountTreeAsync(
    createElement(QuickCommandsList, {
      repoCommands: [],
      globalCommands: [],
      totalCount: 1,
      query,
      loading: false,
      disabled: false,
      canAdd: true,
      error: null,
      onQueryChange: vi.fn(),
      onLaunch: vi.fn(),
      onEdit: vi.fn(),
      onDelete: vi.fn(),
      onAdd: vi.fn()
    })
  )
}

describe('QuickCommandsList search', () => {
  it('keeps an active filter clearable when only one command remains', async () => {
    const search = (await mountList('missing')).root.find(
      (node) => String(node.type) === 'TextInput'
    )
    expect(search.props.value).toBe('missing')
    expect(search.props.maxLength).toBe(QUICK_COMMAND_SEARCH_QUERY_MAX_LENGTH)
  })

  it('omits idle search chrome for a single command', async () => {
    const renderer = await mountList('')
    expect(renderer.root.findAll((node) => String(node.type) === 'TextInput')).toHaveLength(0)
  })
})
