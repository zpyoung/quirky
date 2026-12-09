import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ExtensionContextMenus, readContextMenuTarget } from './context-menus'

const params = {
  frameURL: '',
  linkURL: '',
  srcURL: '',
  mediaType: 'none',
  formControlType: 'none',
  selectionText: '',
  isEditable: false
} as const

it('restores a reparented subtree, enforces radio runs, and refuses stale rendered items', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'quirky-extension-menu-'))
  try {
    const file = join(directory, 'menu.json')
    const initial = await ExtensionContextMenus.open(file)
    for (const entry of [
      { id: 'parent', title: 'Parent' },
      { id: 'nested', title: 'Nested', parentId: 'parent' },
      { id: 'radio-one', title: 'First', parentId: 'nested', type: 'radio' },
      { id: 'radio-two', title: 'Second', parentId: 'nested', type: 'radio' },
      { id: 'new-parent', title: 'New parent' }
    ] as const) {
      await initial.invoke({ method: 'contextMenus.create', args: [entry] })
    }
    await initial.invoke({
      method: 'contextMenus.update',
      args: ['nested', { parentId: 'new-parent' }]
    })
    await expect(
      initial.invoke({
        method: 'contextMenus.update',
        args: ['new-parent', { parentId: 'nested' }]
      })
    ).rejects.toThrow('Invalid menu hierarchy')
    const menus = await ExtensionContextMenus.open(file)
    const target = readContextMenuTarget(params, 'https://example.test', 0)!
    const nested = menus.visible(target).find(({ title }) => title === 'New parent')?.children[0]
    expect(nested?.children.map(({ checked }) => checked)).toEqual([true, false])
    expect(menus.click(nested!.children[1].item, target)).toMatchObject({
      menuItemId: 'radio-two',
      wasChecked: false,
      checked: true
    })
    expect(
      menus
        .visible(target)
        .find(({ title }) => title === 'New parent')
        ?.children[0].children.map(({ checked }) => checked)
    ).toEqual([false, true])
    await menus.invoke({ method: 'contextMenus.remove', args: ['new-parent'] })
    expect(menus.click(nested!.children[1].item, target)).toBeUndefined()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('rejects protected documents and does not expose credentials or private targets to filters or events', async () => {
  expect(
    readContextMenuTarget(
      { ...params, frameURL: 'file:///private/frame' },
      'https://example.test',
      19
    )
  ).toBeUndefined()
  expect(
    readContextMenuTarget(
      { ...params, formControlType: 'input-password', selectionText: 'secret' },
      'https://example.test',
      0
    )
  ).toBeUndefined()
  const target = readContextMenuTarget(
    { ...params, linkURL: 'file:///private/path', selectionText: 'some text' },
    'https://user:password@kagi.com/search?q=test&token=secret',
    0
  )!
  const menus = await ExtensionContextMenus.open()
  for (const props of [
    { id: 'selection', title: 'Find %s', contexts: ['selection'] },
    {
      id: 'secret',
      title: 'Secret',
      contexts: ['all'],
      documentUrlPatterns: ['https://kagi.com/*token=secret*']
    },
    { id: 'local', title: 'Local', contexts: ['link'], targetUrlPatterns: ['<all_urls>'] }
  ] satisfies Array<{
    id: string
    title: string
    contexts: ('selection' | 'all' | 'link')[]
    documentUrlPatterns?: string[]
    targetUrlPatterns?: string[]
  }>) {
    await menus.invoke({ method: 'contextMenus.create', args: [props] })
  }
  const result = menus.visible(target)
  expect(result.map(({ title }) => title)).toEqual(['Find some text'])
  expect(menus.click(result[0].item, target)).toMatchObject({
    pageUrl: 'https://kagi.com/search?q=test',
    selectionText: 'some text'
  })
  expect(menus.click(result[0].item, target)).not.toHaveProperty('linkUrl')
})
