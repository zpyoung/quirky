import { onPanelHidden, onPanelResync, onPanelShown } from '@quirky/plugin-sdk/panel'
import { liveBindingOf } from '../live-binding'
import { runContent, viewContent } from './live-content.js'
import { createLiveRun } from './live-run'
import { coverageNotes, phaseText, reasonText, revisionNote, viewNotes } from './live-status.js'
import { createLiveView } from './live-view'
import { button, element } from './panel-element.js'
import { nameOf } from './resource-name.js'

const SETTLED = ['loading', 'live']
const KINDS = {
  run: { contentOf: runContent, notesOf: coverageNotes },
  view: { contentOf: viewContent, notesOf: viewNotes }
}

/**
 * The current state of the pins that have one. Only a pin that is on screen is followed, and
 * nothing that it shows outlives the pin, the project or its grant. `scope` tells the controls of two
 * lists in one part of the panel apart.
 */
export function createLivePins({ t, language, state }, { at, isOn, scope = '' }) {
  const words = { t, language, at }
  /** `{kind, key, node, source, isSeen, isRunning, draw}` by the pin's ID. */
  const held = new Map()
  let isPanelShown = true

  const watcher = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const pin = [...held.values()].find(({ node }) => node === target)
      if (pin) {
        pin.isSeen = isIntersecting
        update(pin)
      }
    }
  })

  function update(pin) {
    const isRunning =
      pin.isSeen && isPanelShown && document.visibilityState !== 'hidden' && pin.source !== null
    if (isRunning === pin.isRunning) {
      return
    }
    pin.isRunning = isRunning
    if (isRunning) {
      pin.source.start(isOn())
    } else {
      pin.source.pause()
    }
  }
  const updateAll = () => held.forEach(update)
  const running = () => [...held.values()].filter((pin) => pin.isRunning)

  function drawing(kind, { content, notes, again, node }, source) {
    const { contentOf, notesOf } = KINDS[kind]
    let drawn = null
    return () => {
      const shown = source.shown()
      const { phase, view, checkedAt, followed } = shown
      node.setAttribute('data-live', phase)
      // Most answers only confirm what is there, and redrawing it would lose the reader's selection.
      if (view !== drawn) {
        drawn = view
        content.replaceChildren(...(view ? contentOf(view, words).filter(Boolean) : []))
      }
      const status = [
        t(phaseText(shown, isOn())),
        view && checkedAt ? t('Checked {time}', { time: at(checkedAt) }) : null
      ]
      const details = view ? [revisionNote(followed, words), ...notesOf(view, words)] : []
      notes.replaceChildren(
        element('p', { class: 'meta', 'data-status': '' }, status.filter(Boolean).join(' · ')),
        ...details.filter(Boolean)
      )
      again.hidden = SETTLED.includes(phase)
    }
  }

  function add(entry, binding, key) {
    const content = element('div', { class: 'live-content' })
    const notes = element('div', {})
    const again = button(
      t('Refresh'),
      `${scope}live:${entry.id}`,
      () => held.get(entry.id)?.source.refresh(isOn()),
      { class: 'quiet', 'aria-label': t('Refresh {name}', { name: nameOf(entry) }) }
    )
    const node = element('div', { class: 'live' }, content, notes, again)
    const pin = {
      kind: binding.kind,
      key,
      node,
      source: null,
      isSeen: false,
      isRunning: false,
      draw: () => {}
    }
    held.set(entry.id, pin)
    if (binding.kind === 'unsupported') {
      node.setAttribute('data-live', 'unavailable')
      again.hidden = true
      notes.append(
        element('p', { class: 'meta', 'data-status': '' }, t(reasonText('unsupported_version')))
      )
      return pin
    }
    const wanted = { projectKey: state.key, changed: () => pin.draw() }
    pin.source =
      binding.kind === 'run'
        ? createLiveRun({ ...wanted, resource: binding.resource })
        : createLiveView({ ...wanted, id: entry.id })
    pin.draw = drawing(binding.kind, { content, notes, again, node }, pin.source)
    pin.draw()
    watcher.observe(node)
    return pin
  }

  function drop(id) {
    const { source, node } = held.get(id)
    held.delete(id)
    watcher.unobserve(node)
    source?.close()
    node.replaceChildren()
  }

  /** Keeps these pins and lets go of every other one. */
  function keep(pins) {
    const ids = new Set(pins.map(({ entry }) => entry.id))
    ;[...held.keys()].filter((id) => !ids.has(id)).forEach(drop)
  }

  const show = (shown) => () => {
    isPanelShown = shown
    updateAll()
  }
  onPanelHidden(show(false))
  onPanelShown(show(true))
  onPanelResync(() => running().forEach(({ source }) => source.start(isOn())))
  document.addEventListener('visibilitychange', updateAll)

  return {
    keep,
    /** The same node every time, so a redraw of the list doesn't end what the pin follows. */
    nodeOf({ entry }) {
      const binding = liveBindingOf(entry.source)
      if (!binding) {
        return null
      }
      const key = JSON.stringify([state.key, binding, entry.binding.revision])
      if (held.has(entry.id) && held.get(entry.id).key !== key) {
        drop(entry.id)
      }
      return (held.get(entry.id) ?? add(entry, binding, key)).node
    },
    /** Asks again about everything that isn't live. Nothing tells when a view itself was removed. */
    refresh: () =>
      running()
        .filter(({ kind, source }) => {
          const { phase } = source.shown()
          return !SETTLED.includes(phase) || (kind === 'view' && phase === 'live')
        })
        .forEach(({ source }) => source.refresh(isOn())),
    /** After someone turned the updates on or off. */
    restart: () => running().forEach(({ source }) => source.start(isOn()))
  }
}
