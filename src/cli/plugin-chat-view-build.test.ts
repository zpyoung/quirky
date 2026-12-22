import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildPlugin } from './plugin-build'
import { buildPluginChatViews } from './plugin-chat-view-build'

const HOST = '2026.1221.0'

const VIEW = `import { useState } from 'react'
import { ChatHeader } from '@quirky/plugin-sdk/chat-view'
import './board.css'

export const chatViewKit = 1
export function ChatView() {
  const [label] = useState('board')
  return <section><ChatHeader title={label} /></section>
}
`

let root: string

async function write(path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), content)
}

type Parts = { view?: boolean; agent?: boolean }

async function project({ view = true, agent = false }: Parts = {}): Promise<void> {
  await write('package.json', JSON.stringify({ name: 'board', type: 'module' }))
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await symlink(resolve('node_modules', 'esbuild'), join(root, 'node_modules', 'esbuild'), 'dir')
  await write(
    'quirky-plugin.json',
    JSON.stringify({
      manifestVersion: 1,
      pluginApi: 2,
      id: 'board',
      publisher: 'lab',
      name: 'Board',
      version: '1.0.0',
      engines: { quirky: '>=1.0.0' },
      requires: { ...(view ? { chatView: 1 } : {}), ...(agent ? { agentHarness: 1 } : {}) },
      capabilities: [
        ...(view ? [{ kind: 'chatView:appCode' }] : []),
        ...(agent ? [{ kind: 'agentHarness:run' }] : [])
      ],
      contributes: {
        ...(view
          ? {
              chatViews: [
                {
                  id: 'board',
                  title: 'Board',
                  entry: 'view/index.mjs',
                  style: 'view/index.css',
                  defaultFor: []
                }
              ]
            }
          : {}),
        ...(agent
          ? {
              agentHarnesses: [
                {
                  id: 'board-agent',
                  title: 'Board agent',
                  icon: 'icon.svg',
                  driver: 'pi-rpc',
                  command: './bin/agent',
                  args: [],
                  version: { label: 'Board', supported: '>=1.0.0' }
                }
              ]
            }
          : {})
      }
    })
  )
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-chat-view-build-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  Reflect.deleteProperty(globalThis, '__quirkyChatViewKit1')
})

describe('building a chat view', () => {
  it('leaves React and the kit to Quirky and lists the names it takes from them', async () => {
    await project()
    await write('src/chat-view/board.tsx', VIEW)
    await write('src/chat-view/board.css', 'section { display: grid }\n')

    const result = await buildPlugin(root, HOST)

    expect((await readdir(join(result.path, 'view'))).sort()).toEqual([
      'chat-view.requires.json',
      'index.css',
      'index.mjs'
    ])
    expect(
      JSON.parse(await readFile(join(result.path, 'view', 'chat-view.requires.json'), 'utf8'))
    ).toEqual([
      '@quirky/plugin-sdk/chat-view#ChatHeader',
      'react#useState',
      'react/jsx-runtime#jsx'
    ])
    const code = await readFile(join(result.path, 'view', 'index.mjs'), 'utf8')
    expect(code).not.toMatch(/^import /m)

    Reflect.set(globalThis, '__quirkyChatViewKit1', {
      react: { useState: (value: string) => [value] },
      'react/jsx-runtime': {
        jsx: (type: unknown, props: unknown) => ({ type, props })
      },
      '@quirky/plugin-sdk/chat-view': { ChatHeader: 'kit-header' }
    })
    const built = await import(pathToFileURL(join(result.path, 'view', 'index.mjs')).href)
    expect(built.chatViewKit).toBe(1)
    expect(built.ChatView()).toMatchObject({
      type: 'section',
      props: { children: { type: 'kit-header', props: { title: 'board' } } }
    })
  })

  it('lists the parts a view reaches through a namespace import of the kit', async () => {
    await project()
    await write('src/chat-view/board.css', 'section {}\n')
    await write(
      'src/chat-view/board.tsx',
      `import * as React from 'react'
import * as kit from '@quirky/plugin-sdk/chat-view'
import { useChatTurn } from '@quirky/plugin-sdk/chat-view'
import { useItems } from './items'
import './board.css'

export const chatViewKit = 1
export function ChatView() {
  React.useState(Object.keys(React))
  useChatTurn()
  kit.useChatTurn()
  useItems()
  return <kit.ChatHeader title={kit['useChatSend']().queued.length} />
}
`
    )
    await write(
      'src/chat-view/items.ts',
      "import * as parts from '@quirky/plugin-sdk/chat-view'\nexport const useItems = () => parts.useChatItems()\n"
    )

    const result = await buildPlugin(root, HOST)

    const requires: unknown = JSON.parse(
      await readFile(join(result.path, 'view', 'chat-view.requires.json'), 'utf8')
    )
    expect(requires).toEqual(
      expect.arrayContaining(
        ['ChatHeader', 'useChatItems', 'useChatSend', 'useChatTurn'].map(
          (name) => `@quirky/plugin-sdk/chat-view#${name}`
        )
      )
    )
    expect(requires).toEqual(expect.arrayContaining(['react#*']))
  })

  it.each([
    ['is passed around', "import * as kit from 'KIT'", 'Object.keys(kit)'],
    ['is indexed with a variable', "import * as kit from 'KIT'", 'kit[String(Date.now())]'],
    ['is taken apart', "import * as kit from 'KIT'", '(({ ChatHeader }) => ChatHeader)(kit)'],
    ['is taken as its default', "import kit from 'KIT'", 'kit.ChatHeader'],
    ['is loaded while running', '', "import('KIT')"],
    ['is passed on by another file', "import { ChatHeader } from './kit'", 'ChatHeader']
  ])('fails, asking for names, when the kit %s', async (_name, line, expression) => {
    const id = (source: string) => source.replace('KIT', '@quirky/plugin-sdk/chat-view')
    await project()
    await write('src/chat-view/board.css', 'section {}\n')
    await write('src/chat-view/kit.ts', "export * from '@quirky/plugin-sdk/chat-view'\n")
    await write(
      'src/chat-view/board.tsx',
      `${id(line)}
import './board.css'

export const chatViewKit = 1
export function ChatView() {
  return <section>{String(${id(expression)})}</section>
}
`
    )

    await expect(buildPlugin(root, HOST)).rejects.toThrow('Import them by name')
  })

  it.each([
    ['a React subpath Quirky does not supply', "import 'react-dom/client'"],
    ['React reached by path', "import '../../node_modules/react/index.js'"]
  ])('fails when the bundle would carry %s', async (_name, line) => {
    await project()
    await write('node_modules/react/index.js', 'globalThis.ownReact = 1\n')
    await write('node_modules/react-dom/client.js', 'globalThis.ownDom = 1\n')
    await write('src/chat-view/board.css', 'section {}\n')
    await write('src/chat-view/board.tsx', `${line}\n${VIEW}`)

    await expect(buildPlugin(root, HOST)).rejects.toThrow('bundles its own copy of React')
  })

  it('refuses two views in one folder, which would share one requires list', async () => {
    const view = { id: 'board', title: 'Board', entry: 'view/a.mjs', defaultFor: [] }

    await expect(
      buildPluginChatViews({
        root,
        stage: join(root, 'stage'),
        views: [view, { ...view, id: 'other', entry: 'view/b.mjs' }],
        build
      })
    ).rejects.toThrow('its own folder')
  })

  it('packs a plugin with agents and no worker, with the icon and program it bundles', async () => {
    await project({ view: false, agent: true })
    await write('icon.svg', '<svg/>')
    await write('bin/agent', '#!/bin/sh\n')

    const result = await buildPlugin(root, HOST)

    expect((await readdir(result.path)).sort()).toEqual(['bin', 'icon.svg', 'quirky-plugin.json'])
  })
})
