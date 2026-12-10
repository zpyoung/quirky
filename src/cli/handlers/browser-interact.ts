import type {
  BrowserCheckResult,
  BrowserClearResult,
  BrowserClickResult,
  BrowserDragResult,
  BrowserFillResult,
  BrowserFocusResult,
  BrowserHoverResult,
  BrowserKeypressResult,
  BrowserSelectAllResult,
  BrowserSelectResult,
  BrowserTypeResult,
  BrowserUploadResult
} from '../../shared/runtime-types'
import type { CommandHandler } from '../dispatch'
import { resolveRepoPathArgument } from '../repo-path-arguments'
import { printResult } from '../format'
import {
  getOptionalMouseButtonFlag,
  getOptionalNumberFlag,
  getOptionalStringFlag,
  getRequiredFiniteNumber,
  getRequiredStringFlag,
  getRequiredStringFlagAllowingEmpty
} from '../flags'
import { getBrowserCommandTarget } from './browser-command-target'
import { getFlagOrStdinPayload } from '../flag-or-stdin-payload'
import { RuntimeClientError } from '../runtime-client'
import { BROWSER_ATOMIC_POINTER_RUNTIME_CAPABILITY } from '../../shared/browser-runtime-capabilities'

function elementTarget(flags: Parameters<CommandHandler>[0]['flags'], required: true): string
function elementTarget(
  flags: Parameters<CommandHandler>[0]['flags'],
  required: false
): string | undefined
function elementTarget(
  flags: Parameters<CommandHandler>[0]['flags'],
  required: boolean
): string | undefined {
  if (flags.has('element') && flags.has('selector')) {
    throw new RuntimeClientError('invalid_argument', 'Use either --element or --selector, not both')
  }
  const flag = flags.has('element') ? 'element' : 'selector'
  const target = flags.has(flag) ? getRequiredStringFlag(flags, flag) : undefined
  if (target?.startsWith('-')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Element selector cannot start with "-". Use a ref, CSS selector, or xpath=//...'
    )
  }
  if (required && target === undefined) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --element or --selector')
  }
  return target
}

function mousePosition(
  flags: Parameters<CommandHandler>[0]['flags']
): { x: number; y: number } | undefined {
  if (!flags.has('x') && !flags.has('y')) {
    return undefined
  }
  if (!flags.has('x') || !flags.has('y')) {
    throw new RuntimeClientError('invalid_argument', 'Mouse position requires both --x and --y')
  }
  return { x: getRequiredFiniteNumber(flags, 'x'), y: getRequiredFiniteNumber(flags, 'y') }
}

const mouseButtonHandler =
  (method: 'browser.mouseDown' | 'browser.mouseUp', verb: 'pressed' | 'released'): CommandHandler =>
  async ({ flags, client, cwd, json }) => {
    const position = mousePosition(flags)
    const button = getOptionalMouseButtonFlag(flags, 'button')
    const target = await getBrowserCommandTarget(
      flags,
      cwd,
      client,
      position && BROWSER_ATOMIC_POINTER_RUNTIME_CAPABILITY
    )
    const result = await client.call<unknown>(method, { button, ...position, ...target })
    printResult(
      result,
      json,
      () =>
        `Mouse button ${button ?? 'left'} ${verb}${position ? ` at ${position.x},${position.y}` : ''}`
    )
  }

const checkHandler =
  (checked: boolean): CommandHandler =>
  async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserCheckResult>('browser.check', {
      element,
      checked,
      ...target
    })
    printResult(result, json, (v) => (v.checked ? `Checked ${element}` : `Unchecked ${element}`))
  }

export const BROWSER_INTERACT_HANDLERS: Record<string, CommandHandler> = {
  click: async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserClickResult>('browser.click', { element, ...target })
    printResult(result, json, (v) => `Clicked ${v.clicked}`)
  },
  dblclick: async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.dblclick', { element, ...target })
    printResult(result, json, () => `Double-clicked ${element}`)
  },
  fill: async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const value = await getFlagOrStdinPayload(flags, 'value', { trimTrailingNewline: true })
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserFillResult>('browser.fill', {
      element,
      value,
      ...target
    })
    printResult(result, json, (v) => `Filled ${v.filled}`)
  },
  type: async ({ flags, client, cwd, json }) => {
    const input = getRequiredStringFlag(flags, 'input')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserTypeResult>('browser.type', { input, ...target })
    printResult(result, json, () => 'Typed input')
  },
  select: async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const value = getRequiredStringFlagAllowingEmpty(flags, 'value')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserSelectResult>('browser.select', {
      element,
      value,
      ...target
    })
    printResult(result, json, (v) => `Selected ${v.selected}`)
  },
  check: checkHandler(true),
  uncheck: checkHandler(false),
  focus: async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserFocusResult>('browser.focus', { element, ...target })
    printResult(result, json, (v) => `Focused ${v.focused}`)
  },
  clear: async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserClearResult>('browser.clear', { element, ...target })
    printResult(result, json, (v) => `Cleared ${v.cleared}`)
  },
  'select-all': async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserSelectAllResult>('browser.selectAll', {
      element,
      ...target
    })
    printResult(result, json, (v) => `Selected all in ${v.selected}`)
  },
  keypress: async ({ flags, client, cwd, json }) => {
    const key = getRequiredStringFlag(flags, 'key')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserKeypressResult>('browser.keypress', {
      key,
      ...target
    })
    printResult(result, json, (v) => `Pressed ${v.pressed}`)
  },
  hover: async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserHoverResult>('browser.hover', { element, ...target })
    printResult(result, json, (v) => `Hovered ${v.hovered}`)
  },
  drag: async ({ flags, client, cwd, json }) => {
    const from = getRequiredStringFlag(flags, 'from')
    const to = getRequiredStringFlag(flags, 'to')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserDragResult>('browser.drag', { from, to, ...target })
    printResult(result, json, (v) => `Dragged ${v.dragged.from} → ${v.dragged.to}`)
  },
  upload: async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const filesStr = getRequiredStringFlag(flags, 'files')
    const files = filesStr.split(',').map((f) => f.trim())
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserUploadResult>('browser.upload', {
      element,
      files,
      ...target
    })
    printResult(
      result,
      json,
      (v) =>
        `Uploaded ${v.uploaded} file(s)${v.frameUrl ? ` to a file input in ${v.frameUrl}` : ''}`
    )
  },
  scrollintoview: async ({ flags, client, cwd, json }) => {
    const element = elementTarget(flags, true)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.scrollIntoView', { element, ...target })
    printResult(result, json, () => `Scrolled ${element} into view`)
  },
  get: async ({ flags, client, cwd, json }) => {
    const what = getRequiredStringFlag(flags, 'what')
    const element = elementTarget(flags, false)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.get', {
      what,
      selector: element,
      ...target
    })
    printResult(result, json, (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2)))
  },
  is: async ({ flags, client, cwd, json }) => {
    const what = getRequiredStringFlag(flags, 'what')
    const element = elementTarget(flags, true)
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.is', {
      what,
      selector: element,
      ...target
    })
    printResult(result, json, (v) => String(v))
  },
  inserttext: async ({ flags, client, cwd, json }) => {
    const text = getRequiredStringFlag(flags, 'text')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.keyboardInsertText', { text, ...target })
    printResult(result, json, () => 'Text inserted')
  },
  'mouse move': async ({ flags, client, cwd, json }) => {
    const x = getRequiredFiniteNumber(flags, 'x')
    const y = getRequiredFiniteNumber(flags, 'y')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.mouseMove', { x, y, ...target })
    printResult(result, json, () => `Mouse moved to ${x},${y}`)
  },
  'mouse click': async ({ flags, client, cwd, json }) => {
    const x = getRequiredFiniteNumber(flags, 'x')
    const y = getRequiredFiniteNumber(flags, 'y')
    const button = getOptionalStringFlag(flags, 'button')?.toLowerCase()
    if (button !== undefined && button !== 'left' && button !== 'right' && button !== 'middle') {
      throw new RuntimeClientError(
        'invalid_argument',
        '--button must be one of: left, right, middle'
      )
    }
    const target = await getBrowserCommandTarget(
      flags,
      cwd,
      client,
      BROWSER_ATOMIC_POINTER_RUNTIME_CAPABILITY
    )
    const result = await client.call<unknown>('browser.mouseClick', {
      x,
      y,
      button,
      atomic: true,
      ...target
    })
    printResult(result, json, () => `Clicked ${x},${y} (${button ?? 'left'})`)
  },
  'mouse down': mouseButtonHandler('browser.mouseDown', 'pressed'),
  'mouse up': mouseButtonHandler('browser.mouseUp', 'released'),
  'mouse wheel': async ({ flags, client, cwd, json }) => {
    const dy = getRequiredFiniteNumber(flags, 'dy')
    const dx = getOptionalNumberFlag(flags, 'dx')
    const position = mousePosition(flags)
    const target = await getBrowserCommandTarget(
      flags,
      cwd,
      client,
      position && BROWSER_ATOMIC_POINTER_RUNTIME_CAPABILITY
    )
    const result = await client.call<unknown>('browser.mouseWheel', {
      dy,
      dx,
      ...position,
      ...target
    })
    printResult(result, json, () => `Mouse wheel scrolled dy=${dy}${dx != null ? ` dx=${dx}` : ''}`)
  },
  find: async ({ flags, client, cwd, json }) => {
    const locator = getRequiredStringFlag(flags, 'locator')
    const value = getRequiredStringFlag(flags, 'value')
    const action = getRequiredStringFlag(flags, 'action')
    const text = getOptionalStringFlag(flags, 'text')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.find', {
      locator,
      value,
      action,
      text,
      ...target
    })
    // Effects print under the result, so the JSON body leaves them out.
    printResult(result, json, (v) =>
      JSON.stringify(v, (key, value: unknown) => (key === 'effects' ? undefined : value), 2)
    )
  },
  download: async ({ flags, client, cwd, json }) => {
    const selector = getRequiredStringFlag(flags, 'selector')
    const path = resolveRepoPathArgument(
      getRequiredStringFlag(flags, 'path'),
      cwd,
      client.isRemote,
      'Remote browser download'
    )
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.download', { selector, path, ...target })
    printResult(result, json, () => `Downloaded to ${path}`)
  },
  highlight: async ({ flags, client, cwd, json }) => {
    const selector = getRequiredStringFlag(flags, 'selector')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.highlight', { selector, ...target })
    printResult(result, json, () => `Highlighted ${selector}`)
  }
}
