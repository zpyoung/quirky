// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTerminalDocument } from './create-terminal-document'
import {
  inertDocumentHost,
  nextFrames,
  plantDocumentHost,
  scaledCell,
  terminalDocumentDouble,
  terminalGridDouble
} from './document-terminal-double.test-support'

function startDocumentIn(host: HTMLElement) {
  const engine = terminalDocumentDouble()
  const posted: Array<Record<string, unknown>> = []
  const started = createTerminalDocument(
    inertDocumentHost({
      root: host,
      postToHost: (message) => posted.push(message),
      createTerminal: () => engine.terminal
    })
  )
  started.send({ type: 'init', cols: 80, rows: 24, initialData: '', preserveScroll: false })
  return { started, openedOn: engine.openedOn, posted }
}

/** One finger on the screen: the surface it is on, and the id it keeps for its lifetime. */
type PlantedFinger = { surface: HTMLElement; identifier: number; x?: number; y?: number }

/**
 * A touch with every finger on the screen, dispatched on `document`: the dispatcher's listeners are
 * document-level, which is how a touch in one host reaches the other host's document at all.
 */
function fireTouch(type: string, fingers: PlantedFinger[], target: HTMLElement) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'touches', {
    value: fingers.map((finger) => ({
      identifier: finger.identifier,
      clientX: finger.x ?? 10,
      clientY: finger.y ?? 10,
      target: finger.surface
    }))
  })
  Object.defineProperty(event, 'target', { value: target })
  document.dispatchEvent(event)
}

function fireTwoFingerTouchStart(surface: HTMLElement) {
  fireTouch(
    'touchstart',
    [
      { surface, identifier: 0, x: 10 },
      { surface, identifier: 1, x: 30 }
    ],
    surface
  )
}

function elementOf(host: HTMLElement, id: string) {
  const element = host.querySelector<HTMLElement>(`#${id}`)
  if (element === null) {
    throw new Error(`${host.id} carries no #${id}`)
  }
  return element
}

const surfaceOf = (host: HTMLElement) => elementOf(host, 'terminal-surface')

/** Two hosts carrying the same element ids, and a started document in each. */
function startTwoDocuments() {
  const first = plantDocumentHost('first-host')
  const second = plantDocumentHost('second-host')
  return { first, second, one: startDocumentIn(first), two: startDocumentIn(second) }
}

/** Puts documents in select mode, discarding what they posted getting there. */
function selectAllIn(...documents: Array<ReturnType<typeof startDocumentIn>>) {
  for (const { started, posted } of documents) {
    started.send({ type: 'do-select-all' })
    expect(posted.map((message) => message.type)).toContain('set-select-mode')
    posted.length = 0
  }
}

const pinchCancels = (posted: Array<Record<string, unknown>>) =>
  posted.filter((message) => message.type === 'mobile-clip-cancel-by-pinch')

// Expo-router keeps the outgoing screen mounted through a stack transition, so two live documents
// share a page. Which surface a document drives is read off `term.open`.
describe('two terminal documents on one page', () => {
  const stops: Array<() => void> = []

  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    stops.splice(0).forEach((stop) => stop())
  })

  function twoDocuments() {
    const documents = startTwoDocuments()
    stops.push(documents.one.started.stop, documents.two.started.stop)
    return documents
  }

  it('opens each engine on the surface inside its own host', () => {
    const { first, second, one, two } = twoDocuments()

    // Both hosts carry a surface under the same id, the shape that made a page-wide read wrong.
    expect(first.querySelector('#terminal-surface')).not.toBe(null)
    expect(second.querySelector('#terminal-surface')).not.toBe(null)
    expect(first.contains(one.openedOn() ?? null)).toBe(true)
    expect(second.contains(two.openedOn() ?? null)).toBe(true)
  })

  it('leaves the other document alone when two fingers land in that other host', () => {
    const { second, one, two } = twoDocuments()
    selectAllIn(one, two)

    fireTwoFingerTouchStart(surfaceOf(second))

    expect(pinchCancels(one.posted)).toHaveLength(0)
    expect(one.posted).toEqual([])
    expect(pinchCancels(two.posted)).toHaveLength(1)
  })

  // The control: without it the case above passes for a dispatcher that ignores every touch.
  it('cancels its own selection when the two fingers land in its own host', () => {
    const { first, one, two } = twoDocuments()
    selectAllIn(one, two)

    fireTwoFingerTouchStart(surfaceOf(first))

    expect(pinchCancels(one.posted)).toHaveLength(1)
    expect(pinchCancels(two.posted)).toHaveLength(0)
  })

  // `e.touches` counts every finger on the screen, not only this document's.
  it("does not read another host's finger as its own second one", () => {
    const { first, second, one, two } = twoDocuments()
    selectAllIn(two)
    const held = { surface: surfaceOf(first), identifier: 0 }
    // The overlay, because a single finger on the surface itself dismisses a selection by design.
    const pill = elementOf(second, 'selection-overlay')

    fireTouch('touchstart', [held], held.surface)
    one.posted.length = 0
    two.posted.length = 0
    fireTouch('touchstart', [held, { surface: pill, identifier: 1 }], pill)

    expect(pinchCancels(two.posted)).toHaveLength(0)
    expect(two.posted).toEqual([])
  })

  it('fires its own surface tap while the other host still has a finger down', () => {
    const { first, second, two } = twoDocuments()
    const held = { surface: surfaceOf(first), identifier: 0 }
    const tapping = { surface: surfaceOf(second), identifier: 1, x: 20, y: 5 }

    fireTouch('touchstart', [held], held.surface)
    fireTouch('touchstart', [held, tapping], tapping.surface)
    two.posted.length = 0
    fireTouch('touchend', [held], tapping.surface)

    expect(two.posted.map((message) => message.type)).toContain('terminal-tap')
  })
})

/** A started document over a measured grid whose cells scale with the font, as xterm's do. */
function startMeasuredDocument() {
  document.body.innerHTML = ''
  const host = plantDocumentHost('pinch-host')
  const parsedWrites: Array<() => void> = []
  const grid = terminalGridDouble({ cols: 80, rows: 24 }, scaledCell({ width: 7.5, height: 15 }))
  grid.onWriteParsed = (listener: () => void) => {
    parsedWrites.push(listener)
    return { dispose() {} }
  }
  const posted: Array<Record<string, unknown>> = []
  const started = createTerminalDocument(
    inertDocumentHost({
      root: host,
      postToHost: (message) => posted.push(message),
      viewportRect: () => ({ left: 0, top: 0, width: 412, height: 600 }),
      createTerminal: () => grid
    })
  )
  // The app's init carries the frame it laid out.
  started.send({
    type: 'init',
    cols: 80,
    rows: 24,
    initialData: '',
    preserveScroll: false,
    frame: { width: 412, height: 600 }
  })
  const write = () => parsedWrites.forEach((listener) => listener())
  return { started, posted, surface: surfaceOf(host), write }
}

const settle = () => nextFrames(10)

const metricsOf = (posted: Array<Record<string, unknown>>) =>
  posted.filter((message) => message.type === 'keyboard-avoidance-metrics')

/** A touch on the surface itself, where the pinch listeners are; `fireTouch` reaches only `document`. */
function fireSurfaceTouch(type: string, surface: HTMLElement, xs: number[]) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'touches', {
    value: xs.map((x, identifier) => ({ identifier, clientX: x, clientY: 10, target: surface }))
  })
  surface.dispatchEvent(event)
}

/** Two fingers 20px apart, spread to `spread`px, a parsed write mid-gesture, then both lift. */
function pinchTo(doc: ReturnType<typeof startMeasuredDocument>, spread: number, write = true) {
  fireSurfaceTouch('touchstart', doc.surface, [10, 30])
  fireSurfaceTouch('touchmove', doc.surface, [10, 10 + spread])
  if (write) {
    doc.write()
  }
  fireSurfaceTouch('touchend', doc.surface, [])
}

/**
 * The lift's row pitch is read off the scale as drawn, and a pinch moves that scale with no fit
 * to report it. A write mid-gesture emits the transient pitch; the release must replace it.
 */
describe('keyboard-avoidance metrics across a pinch', () => {
  it('reports the at-rest pitch after a pinch that rounds to the same font size', async () => {
    const doc = startMeasuredDocument()
    await settle()
    const atRest = metricsOf(doc.posted).at(-1)?.rowPitch
    expect(atRest).toBeGreaterThan(0)

    pinchTo(doc, 20.5)
    await settle()

    const metrics = metricsOf(doc.posted)
    expect(metrics.at(-1)?.rowPitch).toBe(atRest)
    doc.started.stop()
  })

  it('reports a release that changes the preset once, through the refit', async () => {
    const doc = startMeasuredDocument()
    await settle()
    const before = metricsOf(doc.posted).length

    pinchTo(doc, 30)
    const afterWrite = metricsOf(doc.posted).length
    await settle()

    expect(afterWrite).toBe(before + 1)
    expect(metricsOf(doc.posted).length).toBe(afterWrite + 1)
    doc.started.stop()
  })

  it('never reports the pre-refit pitch when a release lands while a refit is pending', async () => {
    const doc = startMeasuredDocument()
    await settle()
    const before = metricsOf(doc.posted).length

    // The settings change sets the new font now and refits a frame later; the pinch releases
    // onto that same preset in between.
    doc.started.send({ type: 'set-font-scale', fontScale: 1.5 })
    pinchTo(doc, 20, false)
    await settle()

    const reported = metricsOf(doc.posted).slice(before)
    expect(reported.map((message) => message.rowPitch)).toEqual([reported.at(-1)?.rowPitch])
    expect(reported.at(-1)?.rowPitch).toBeGreaterThan(20)
    doc.started.stop()
  })
})
