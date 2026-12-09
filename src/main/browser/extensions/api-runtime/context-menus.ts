import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { redactKagiSessionToken } from '../../../../shared/browser-url'
import { AtomicSnapshotWriter } from '../../../persistence/atomic-snapshot-writer'
import { compileExtensionUrlPattern, type ExtensionUrlMatch } from './chromium-pattern'

const MAX_ITEMS = 128
const idSchema = z.union([z.string().min(1).max(256), z.number().int().nonnegative()])
const context = z.enum([
  'all',
  'page',
  'frame',
  'selection',
  'link',
  'editable',
  'image',
  'video',
  'audio',
  'action',
  'browser_action',
  'page_action',
  'launcher'
])
const patterns = z.array(z.string().max(2048)).max(32)
const properties = z.strictObject({
  type: z.enum(['normal', 'checkbox', 'radio', 'separator']).optional(),
  title: z.string().max(512).optional(),
  checked: z.boolean().optional(),
  enabled: z.boolean().optional(),
  visible: z.boolean().optional(),
  parentId: idSchema.optional(),
  contexts: z.array(context).max(16).optional(),
  documentUrlPatterns: patterns.optional(),
  targetUrlPatterns: patterns.optional()
})
const createProperties = properties.extend({ id: idSchema })
export const contextMenuCalls = [
  z.strictObject({ method: z.literal('contextMenus.create'), args: z.tuple([createProperties]) }),
  z.strictObject({
    method: z.literal('contextMenus.update'),
    args: z.tuple([idSchema, properties])
  }),
  z.strictObject({ method: z.literal('contextMenus.remove'), args: z.tuple([idSchema]) }),
  z.strictObject({ method: z.literal('contextMenus.removeAll'), args: z.tuple([]) })
] as const

type Context = z.infer<typeof context>
type MenuId = z.infer<typeof idSchema>
type Properties = z.infer<typeof createProperties>
type MenuCall = z.infer<(typeof contextMenuCalls)[number]>
type MenuItem = {
  properties: Properties
  document?: ExtensionUrlMatch[]
  target?: ExtensionUrlMatch[]
}
export type ContextMenuTarget = {
  contexts: ReadonlySet<Context>
  document: URL
  targets: (URL | undefined)[]
  info: {
    pageUrl: string
    frameUrl?: string
    frameId: number
    linkUrl?: string
    srcUrl?: string
    mediaType?: 'image' | 'audio' | 'video'
    selectionText?: string
    editable: boolean
  }
}
export type VisibleExtensionMenu = {
  item: MenuItem
  title: string
  type: NonNullable<Properties['type']>
  checked: boolean
  enabled: boolean
  children: VisibleExtensionMenu[]
}

export class ContextMenuError extends Error {}

function networkUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return undefined
    }
    url.username = ''
    url.password = ''
    const redacted = redactKagiSessionToken(url.href)
    return redacted === url.href ? url : new URL(redacted)
  } catch {
    return undefined
  }
}

export function readContextMenuTarget(
  params: Pick<
    Electron.ContextMenuParams,
    | 'frameURL'
    | 'linkURL'
    | 'srcURL'
    | 'mediaType'
    | 'formControlType'
    | 'selectionText'
    | 'isEditable'
  >,
  pageUrl: string,
  frameId: number
): ContextMenuTarget | undefined {
  const page = networkUrl(pageUrl)
  const document = networkUrl(params.frameURL || (frameId === 0 ? pageUrl : ''))
  if (
    !page ||
    !document ||
    params.formControlType === 'input-password' ||
    params.formControlType === 'input-file'
  ) {
    return undefined
  }
  const contexts = new Set<Context>()
  const link = networkUrl(params.linkURL)
  const src = networkUrl(params.srcURL)
  const mediaType =
    params.mediaType === 'image' || params.mediaType === 'audio' || params.mediaType === 'video'
      ? params.mediaType
      : undefined
  const selection = params.selectionText.slice(0, 4096)
  if (params.linkURL) {
    contexts.add('link')
  }
  if (selection) {
    contexts.add('selection')
  }
  if (params.isEditable) {
    contexts.add('editable')
  }
  if (mediaType) {
    contexts.add(mediaType)
  }
  if (!contexts.size) {
    contexts.add('page')
  }
  if (frameId !== 0) {
    contexts.add('frame')
  }
  return {
    contexts,
    document,
    targets: [...(params.linkURL ? [link] : []), ...(params.srcURL ? [src] : [])],
    info: {
      pageUrl: page.href,
      frameId,
      editable: params.isEditable,
      ...(frameId !== 0 ? { frameUrl: document.href } : {}),
      ...(link ? { linkUrl: link.href } : {}),
      ...(src ? { srcUrl: src.href } : {}),
      ...(selection ? { selectionText: selection } : {}),
      ...(mediaType ? { mediaType } : {})
    }
  }
}

function compilePatterns(raw?: string[]): ExtensionUrlMatch[] | undefined {
  return raw?.length
    ? raw.map((value) => {
        const compiled = compileExtensionUrlPattern(value, 'query')
        if (!compiled) {
          throw new ContextMenuError('Invalid context menu URL pattern')
        }
        return compiled
      })
    : undefined
}

function makeItem(p: Properties): MenuItem {
  if (p.type !== 'separator' && !p.title) {
    throw new ContextMenuError('Title missing.')
  }
  return {
    properties: p,
    document: compilePatterns(p.documentUrlPatterns),
    target: compilePatterns(p.targetUrlPatterns)
  }
}

function applies(item: MenuItem, target: ContextMenuTarget): boolean {
  const p = item.properties
  const targetPatterns = item.target
  const contexts = p.contexts?.length ? p.contexts : (['page'] as const)
  return (
    p.visible !== false &&
    contexts.some((value) => value === 'all' || target.contexts.has(value)) &&
    (!item.document || item.document.some((matches) => matches(target.document))) &&
    (!targetPatterns ||
      (target.targets.length > 0 &&
        target.targets.every((url) => url && targetPatterns.some((matches) => matches(url)))))
  )
}

export class ExtensionContextMenus {
  private readonly items = new Map<MenuId, MenuItem>()
  private readonly writer?: AtomicSnapshotWriter

  private constructor(file?: string) {
    if (file) {
      this.writer = new AtomicSnapshotWriter(() => file, { fileMode: 0o600, directoryMode: 0o700 })
    }
  }

  static async open(file?: string): Promise<ExtensionContextMenus> {
    const menus = new ExtensionContextMenus(file)
    if (!file) {
      return menus
    }
    try {
      const raw = await readFile(file, 'utf8')
      for (const item of createProperties.array().max(MAX_ITEMS).parse(JSON.parse(raw))) {
        if (menus.items.has(item.id)) {
          throw new ContextMenuError('Duplicate menu id.')
        }
        menus.items.set(item.id, makeItem(item))
      }
      for (const item of menus.items.values()) {
        menus.assertParent(item.properties)
      }
      menus.settleRadios()
    } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) {
        menus.items.clear()
      }
    }
    return menus
  }

  private assertParent(p: Properties, changed?: Properties): void {
    let depth = 0
    for (let id = p.parentId; id !== undefined;) {
      const parent = changed?.id === id ? changed : this.items.get(id)?.properties
      if (!parent || (parent.type && parent.type !== 'normal')) {
        throw new ContextMenuError('Parent must be a normal menu item.')
      }
      if (id === p.id || ++depth > 8) {
        throw new ContextMenuError('Invalid menu hierarchy.')
      }
      id = parent.parentId
    }
  }

  private put(p: Properties): void {
    const item = makeItem(p)
    this.assertParent(p)
    if (this.items.has(p.id)) {
      for (const candidate of this.items.values()) {
        if (candidate.properties.id !== p.id) {
          this.assertParent(candidate.properties, p)
        }
      }
    }
    const old = this.items.get(p.id)
    if (old && old.properties.parentId !== p.parentId) {
      this.items.delete(p.id)
    }
    this.items.set(p.id, item)
    this.settleRadios(p.type === 'radio' && p.checked ? item : undefined)
  }

  private settleRadios(selected?: MenuItem): void {
    const runs = new Map<MenuId | undefined, MenuItem[]>()
    const settle = (run: MenuItem[]): void => {
      const winner =
        selected && run.includes(selected)
          ? selected
          : (run.findLast((item) => item.properties.checked) ?? run[0])
      for (const item of run) {
        item.properties.checked = item === winner
      }
    }
    for (const item of this.items.values()) {
      const { parentId, type } = item.properties
      const run = runs.get(parentId)
      if (type === 'radio') {
        if (run) {
          run.push(item)
        } else {
          runs.set(parentId, [item])
        }
      } else if (run) {
        settle(run)
        runs.delete(parentId)
      }
    }
    for (const run of runs.values()) {
      settle(run)
    }
  }

  private persist(): Promise<void> {
    return (
      this.writer?.write(() =>
        JSON.stringify([...this.items.values()].map((item) => item.properties))
      ) ?? Promise.resolve()
    )
  }

  flush(): Promise<void> {
    return this.writer?.waitForPendingWrite() ?? Promise.resolve()
  }

  async invoke(call: MenuCall): Promise<unknown> {
    const { method, args } = call
    switch (method) {
      case 'contextMenus.create':
        if (this.items.has(args[0].id)) {
          throw new ContextMenuError('Duplicate menu id.')
        }
        if (this.items.size >= MAX_ITEMS) {
          throw new ContextMenuError('Too many context menu items.')
        }
        this.put(args[0])
        await this.persist()
        return args[0].id
      case 'contextMenus.update': {
        const item = this.items.get(args[0])
        if (!item) {
          throw new ContextMenuError('Unknown menu id.')
        }
        const next = { ...item.properties, ...args[1] }
        if (
          next.type === 'radio' &&
          item.properties.type === 'radio' &&
          args[1].checked === false
        ) {
          next.checked = item.properties.checked
        }
        this.put(next)
        break
      }
      case 'contextMenus.remove': {
        if (!this.items.has(args[0])) {
          throw new ContextMenuError('Unknown menu id.')
        }
        const removed = new Set<MenuId>([args[0]])
        for (const item of removed) {
          for (const [id, candidate] of this.items) {
            if (candidate.properties.parentId === item) {
              removed.add(id)
            }
          }
          this.items.delete(item)
        }
        this.settleRadios()
        break
      }
      case 'contextMenus.removeAll':
        this.items.clear()
        break
    }
    await this.persist()
    return undefined
  }

  visible(target: ContextMenuTarget): VisibleExtensionMenu[] {
    const byParent = new Map<MenuId | undefined, MenuItem[]>()
    for (const item of this.items.values()) {
      const siblings = byParent.get(item.properties.parentId)
      if (siblings) {
        siblings.push(item)
      } else {
        byParent.set(item.properties.parentId, [item])
      }
    }
    const selected = target.info.selectionText ?? ''
    const selection = selected.length > 50 ? `${selected.slice(0, 50)}…` : selected
    const render = (siblings: MenuItem[]): VisibleExtensionMenu[] => {
      const rows: VisibleExtensionMenu[] = []
      for (const item of siblings) {
        if (!applies(item, target)) {
          continue
        }
        const p = item.properties
        const nested = byParent.get(p.id)
        const children = nested ? render(nested) : []
        if (nested && !children.length) {
          continue
        }
        const type = p.type ?? 'normal'
        if (type === 'separator' && (!rows.length || rows.at(-1)?.type === 'separator')) {
          continue
        }
        const title = (p.title ?? '')
          .replace(/&(&?)/g, '$1')
          .replaceAll('%s', () => selection)
          .slice(0, 512)
        rows.push({
          item,
          title,
          type,
          checked: p.checked === true,
          enabled: p.enabled !== false,
          children
        })
      }
      if (rows.at(-1)?.type === 'separator') {
        rows.pop()
      }
      return rows
    }
    return render(byParent.get(undefined) ?? [])
  }

  click(item: MenuItem, target: ContextMenuTarget): Record<string, unknown> | undefined {
    const p = item.properties
    if (
      this.items.get(p.id) !== item ||
      p.enabled === false ||
      p.type === 'separator' ||
      !applies(item, target) ||
      [...this.items.values()].some((entry) => entry.properties.parentId === p.id)
    ) {
      return undefined
    }
    for (let id = p.parentId; id !== undefined;) {
      const parent = this.items.get(id)
      if (!parent || parent.properties.enabled === false || !applies(parent, target)) {
        return undefined
      }
      id = parent.properties.parentId
    }
    const info: Record<string, unknown> = {
      menuItemId: p.id,
      ...target.info,
      ...(p.parentId !== undefined ? { parentMenuItemId: p.parentId } : {})
    }
    if (p.type === 'checkbox' || p.type === 'radio') {
      info.wasChecked = p.checked === true
      p.checked = p.type === 'radio' || !p.checked
      info.checked = p.checked
      if (p.type === 'radio') {
        this.settleRadios(item)
      }
      void this.persist().catch(() => {})
    }
    return info
  }
}
