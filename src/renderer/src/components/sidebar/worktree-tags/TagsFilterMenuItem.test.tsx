// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('./tag-catalog-store', () => ({
  refreshTagCatalog: vi.fn(),
  useMergedTagCatalog: () => []
}))

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../../shared/workspace-view/workspace-row-filters'
import type { WorkspaceViewEditor } from '../workspace-views/use-workspace-view-editor'
import { TagsFilterMenuItem } from './TagsFilterMenuItem'

let container: HTMLDivElement
let root: Root

function element(selector: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(selector)
  if (!found) {
    throw new Error(`${selector} is not rendered`)
  }
  return found
}

function movePointer(type: 'pointermove' | 'pointerout'): void {
  act(() => {
    element('[data-slot="dropdown-menu-sub-trigger"]').dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: 'mouse' })
    )
  })
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  // SAFETY: the row reads only the tag filter, and nothing here changes it.
  const editor = { filters: NO_WORKSPACE_ROW_FILTERS } as WorkspaceViewEditor
  act(() => {
    root.render(
      <DropdownMenu defaultOpen modal={false}>
        <DropdownMenuTrigger>Filter</DropdownMenuTrigger>
        <DropdownMenuContent>
          <TagsFilterMenuItem editor={editor} preserveWorkspaceBoardOpen />
          <input aria-label="Search projects" />
        </DropdownMenuContent>
      </DropdownMenu>
    )
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it('leaves the focus in the search box of its menu when the pointer passes over it', () => {
  const search = element('input')
  act(() => search.focus())

  movePointer('pointermove')
  expect(document.activeElement).toBe(search)
  movePointer('pointerout')
  expect(document.activeElement).toBe(search)

  act(() => search.blur())
  movePointer('pointermove')
  expect(document.activeElement).toBe(element('[data-slot="dropdown-menu-sub-trigger"]'))
})
