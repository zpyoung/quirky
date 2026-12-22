// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { terminalDocumentBundle } from '../../../scripts/build-terminal-document-script.mjs'
import { createTerminalDocument } from './create-terminal-document'
import { TERMINAL_DOCUMENT_SCRIPT } from '../terminal-webview-document-script.generated'
import { TERMINAL_DOCUMENT_MARKUP } from '../terminal-webview-html'
import {
  inertDocumentHost,
  plantDocumentHost,
  terminalDocumentDouble
} from './document-terminal-double.test-support'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import {
  bundleDigestBuiltFrom,
  machinePathCommentsIn
} from '../../test-support/webview-document-bundle-digest'

/**
 * The phone's script is an esbuild bundle of these modules, so it is checked by executing it exactly
 * as the WebView does and driving it through the WebView's own transport.
 */
function engineDouble() {
  const opened: HTMLElement[] = []
  const written: string[] = []
  function Terminal() {
    return {
      ...terminalDocumentDouble().terminal,
      write(data: string, callback?: () => void) {
        written.push(data)
        callback?.()
      },
      open(element: HTMLElement) {
        opened.push(element)
      }
    }
  }
  return { Terminal, opened, written }
}

/** The bridge the WebView's HTML declares; returns what the document posts through it. */
function installBridge() {
  const posted: Record<string, unknown>[] = []
  Object.assign(globalThis, {
    ReactNativeWebView: {
      postMessage: (message: string) => posted.push(JSON.parse(message))
    },
    __engineErrors: []
  })
  return posted
}

/** The markup, bridge and engine the WebView's HTML provides before the script runs. */
function installPage() {
  document.body.innerHTML = TERMINAL_DOCUMENT_MARKUP
  const engine = engineDouble()
  const posted = installBridge()
  Object.assign(globalThis, { Terminal: engine.Terminal })
  return { ...engine, posted }
}

/** The frames the shell posts, as the shell posts them. */
function post(message: Record<string, unknown>) {
  window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
}

const INIT = { type: 'init', cols: 80, rows: 24, initialData: '', preserveScroll: false }

/**
 * The `message` listeners one evaluation installs: `window` for the injected bridge, `document` for
 * Android's dispatch. The WebView never stops its document, so each case takes them off again.
 */
function recordMessageListeners(run: () => void) {
  const added: string[] = []
  const removals: Array<() => void> = []
  const windowAdd = window.addEventListener
  const documentAdd = document.addEventListener
  const record = (
    target: Window | Document,
    name: string,
    args: Parameters<typeof window.addEventListener>
  ) => {
    if (args[0] === 'message') {
      added.push(name)
      removals.push(() => target.removeEventListener(args[0], args[1], args[2]))
    }
  }
  window.addEventListener = (...args: Parameters<typeof window.addEventListener>) => {
    record(window, 'window', args)
    return windowAdd.apply(window, args)
  }
  document.addEventListener = (...args: Parameters<typeof document.addEventListener>) => {
    record(document, 'document', args)
    return documentAdd.apply(document, args)
  }
  try {
    run()
  } finally {
    window.addEventListener = windowAdd
    document.addEventListener = documentAdd
  }
  return { added, removals }
}

const liveListeners: Array<() => void> = []

afterEach(() => {
  while (liveListeners.length > 0) {
    liveListeners.pop()!()
  }
})

function evaluateBundle() {
  const { added, removals } = recordMessageListeners(() => {
    new Function(TERMINAL_DOCUMENT_SCRIPT)()
  })
  liveListeners.push(...removals)
  return added
}

describe('the bundled native document', () => {
  it('starts, reports itself ready, and opens the engine on an init frame', () => {
    const { posted, opened } = installPage()

    evaluateBundle()

    expect(posted.map((message) => message.type)).toContain('web-ready')

    // The transport it installed for itself carries a host frame into the router.
    post(INIT)
    expect(opened).toHaveLength(1)
    expect(document.getElementById('terminal-surface')?.contains(opened[0]!)).toBe(true)
  })

  it('answers a ping through the bridge, which is what native readiness reads', () => {
    const { posted } = installPage()
    evaluateBundle()

    post({ type: 'ping', id: 9 })
    expect(posted).toContainEqual({ type: 'pong', pingId: 9 })
  })

  it('takes a theme and a write before init, and init is what decides they are stale', async () => {
    const { posted, opened, written } = installPage()
    evaluateBundle()

    post({ type: 'set-theme', terminalTheme: { theme: { background: 'rgb(1, 2, 3)' } } })
    expect(document.documentElement.style.background).toBe('rgb(1, 2, 3)')
    post({ type: 'write', data: 'early chunk' })
    expect(posted.map((message) => message.type)).not.toContain('error')

    post({
      ...INIT,
      initialData: 'replayed',
      terminalTheme: { theme: { background: 'rgb(4, 5, 6)' } }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(opened).toHaveLength(1)
    expect(document.documentElement.style.background).toBe('rgb(4, 5, 6)')
    expect(written.join('')).toContain('replayed')
    expect(written.join('')).not.toContain('early chunk')
    post({ type: 'ping', id: 4 })
    expect(posted).toContainEqual({ type: 'pong', pingId: 4 })
  })

  it('keeps the transport it installed, where the page installs none', () => {
    installPage()

    expect(evaluateBundle()).toEqual(['window', 'document'])
    // Nothing stopped it, so a frame posted now still routes.
    const posted = installBridge()
    post({ type: 'ping', id: 7 })
    expect(posted).toContainEqual({ type: 'pong', pingId: 7 })

    const host = plantDocumentHost()
    const { added: pageListeners } = recordMessageListeners(() => {
      createTerminalDocument(
        inertDocumentHost({ root: host, capturedEngineErrors: () => [] })
      ).stop()
    })
    expect(pageListeners).toEqual([])
  })

  it('is the same bytes wherever its generator was run from', () => {
    // The committed artifact is built from whatever directory the installer ran in, so the build
    // must not depend on cwd.
    const generator = join(
      import.meta.dirname,
      '../../../scripts/build-terminal-document-script.mjs'
    )
    const here = createHash('sha256').update(TERMINAL_DOCUMENT_SCRIPT).digest('hex')
    expect(bundleDigestBuiltFrom(tmpdir(), generator, 'terminalDocumentBundle')).toBe(here)
    expect(machinePathCommentsIn(TERMINAL_DOCUMENT_SCRIPT)).toEqual([])
  }, 30_000)

  it('carries the document and nothing else: no dependency rides into the WebView', async () => {
    const { script, inputs } = await terminalDocumentBundle()
    expect(inputs.filter((input) => input.includes('node_modules'))).toEqual([])
    expect(script).not.toContain('__commonJS')
    // `__esm` wrappers mean a cycle, which would run a module's top level at first import.
    expect(script).not.toContain('__esm(')
    expect(TERMINAL_DOCUMENT_SCRIPT).toBe(script)
  }, 30_000)

  it('reports a missing engine rather than starting without one', () => {
    document.body.innerHTML = TERMINAL_DOCUMENT_MARKUP
    const posted = installBridge()
    // What a script tag that failed to load leaves behind.
    Reflect.deleteProperty(globalThis, 'Terminal')

    evaluateBundle()

    expect(posted.map((message) => message.type)).not.toContain('web-ready')
    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'error',
        fatal: true,
        message: expect.stringContaining('terminal engine missing')
      })
    )
  })
})
