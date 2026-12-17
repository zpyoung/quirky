function plannedStyles(snapshot) {
  const styles = new Map()
  const direct = new Map()
  for (const { id, kind, url, styleUrl, imports = [] } of snapshot.modules) {
    if (kind === 'style' && id.startsWith('local-assets/')) {
      styles.set(id, { id, url, replace: true, sources: imports.map(({ key }) => key) })
    } else if (styleUrl) {
      const entry = {
        id,
        url: styleUrl,
        users: new Set(),
        replace: false,
        standalone: kind === 'style'
      }
      if (entry.standalone) {
        direct.set(id, entry)
      } else {
        entry.users.add(id)
        styles.set(id, entry)
      }
    }
  }
  if (!direct.size) {
    return styles
  }
  const importers = snapshot.modules.filter(
    ({ kind }) => kind !== 'style' && kind !== 'asset' && kind !== 'worker'
  )
  importers.sort((a, b) => a.id.localeCompare(b.id))
  for (const { id, imports = [] } of importers) {
    for (const { key, lazy } of imports) {
      const entry = direct.get(key)
      if (entry) {
        entry.users.add(lazy ? key : id)
        styles.set(key, entry)
      }
    }
  }
  return styles
}

function stageLink(document, id, url, signal, before) {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.media = 'not all'
  link.href = url
  link.dataset.quirkyLocalStyle = id
  const ready = new Promise((resolve, reject) => {
    function done(error) {
      link.removeEventListener('load', loaded)
      link.removeEventListener('error', failed)
      signal.removeEventListener('abort', aborted)
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    }
    const loaded = () => done()
    const failed = () =>
      done(Object.assign(new Error(`Could not load local stylesheet: ${id}`), { failedId: id }))
    const aborted = () => done(signal.reason)
    if (signal.aborted) {
      aborted()
    } else {
      link.addEventListener('load', loaded)
      link.addEventListener('error', failed)
      signal.addEventListener('abort', aborted, { once: true })
      document.head.insertBefore(link, before ?? null)
    }
  })
  return { link, ready }
}

export function createStyleRuntime(document, coverage = {}) {
  const loaded = new Set()
  const fromOverlay = new Set()
  const installed = new Map(
    Object.entries(coverage).map(([path, sources]) => [
      new URL(path, document.baseURI).href,
      sources
    ])
  )
  let current = new Map()
  let overlayIds = new Set()
  let observer

  function hasLoaded(users) {
    for (const id of users) {
      if (loaded.has(id) || fromOverlay.has(id)) {
        return true
      }
    }
    return false
  }

  function restore(entry) {
    const anchor = entry.anchor
    if (anchor) {
      if (anchor.media === null) {
        anchor.node.removeAttribute('media')
      } else {
        anchor.node.media = anchor.media
      }
      entry.anchor = undefined
    }
  }

  function originalLinks() {
    return new Map(
      [
        ...document.head.querySelectorAll('link[rel="stylesheet"]:not([data-quirky-local-style])')
      ].map((link) => [link.href, link])
    )
  }

  function synchronize() {
    if (!current.size) {
      return
    }
    const links = originalLinks()
    const coverage = new Map()
    for (const entry of current.values()) {
      if (!entry.replace) {
        continue
      }
      const href = new URL(entry.id, document.baseURI).href
      coverage.set(href, entry.sources)
      const original = links.get(href)
      if (entry.anchor?.node !== original) {
        restore(entry)
        if (original) {
          entry.anchor = { node: original, media: original.getAttribute('media') }
          original.media = 'not all'
        }
      }
      if (original && entry.link.nextSibling !== original) {
        document.head.moveBefore(entry.link, original)
      }
      const media = original ? (entry.anchor.media ?? 'all') : 'not all'
      if (entry.link.media !== media) {
        entry.link.media = media
      }
    }

    const covered = new Set()
    for (const href of links.keys()) {
      for (const id of coverage.get(href) ?? installed.get(href) ?? []) {
        covered.add(id)
      }
    }
    let after = null
    const entries = [...current.values()]
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index]
      if (entry.replace) {
        continue
      }
      const enabled = !(entry.standalone && covered.has(entry.id)) && hasLoaded(entry.users)
      const media = enabled ? 'all' : 'not all'
      if (entry.link.nextSibling !== after) {
        document.head.moveBefore(entry.link, after)
      }
      if (entry.link.media !== media) {
        entry.link.media = media
      }
      after = entry.link
    }
  }

  function observe() {
    if (current.size && !observer) {
      observer = new document.defaultView.MutationObserver(synchronize)
      observer.observe(document.head, { childList: true })
    } else if (!current.size && observer) {
      observer.disconnect()
      observer = undefined
    }
  }

  async function stageStyles(snapshot, _previous, signal) {
    const next = plannedStyles(snapshot)
    const base = current
    const abort = new AbortController()
    const lifetime = signal ? AbortSignal.any([abort.signal, signal]) : abort.signal
    const staged = []
    const links = originalLinks()
    try {
      for (const entry of next.values()) {
        const existing = base.get(entry.id)
        if (existing?.url === entry.url) {
          entry.link = existing.link
        } else {
          const original = entry.replace
            ? links.get(new URL(entry.id, document.baseURI).href)
            : existing?.link
          const pending = stageLink(document, entry.id, entry.url, lifetime, original)
          entry.link = pending.link
          staged.push(pending)
        }
      }
      await Promise.all(staged.map(({ ready }) => ready))
      lifetime.throwIfAborted()
    } catch (error) {
      abort.abort(error)
      for (const { link } of staged) {
        link.remove()
      }
      throw error
    }
    let pending = true
    const discard = () => {
      if (!pending) {
        return
      }
      pending = false
      for (const { link } of staged) {
        link.remove()
      }
    }
    return {
      commit() {
        if (!pending || lifetime.aborted || current !== base) {
          discard()
          return
        }
        pending = false
        for (const entry of base.values()) {
          const replacement = next.get(entry.id)
          if (replacement?.link === entry.link) {
            replacement.anchor = entry.anchor
          } else {
            restore(entry)
            entry.link.remove()
          }
        }
        current = next
        overlayIds = new Set(snapshot.modules.map(({ id }) => id))
        for (const id of fromOverlay) {
          if (!overlayIds.has(id)) {
            fromOverlay.delete(id)
          }
        }
        synchronize()
        observe()
      },
      discard
    }
  }

  function activateModuleStyles(id, overlay = false) {
    if (loaded.has(id) || (overlay && (!overlayIds.has(id) || fromOverlay.has(id)))) {
      return
    }
    if (overlay) {
      fromOverlay.add(id)
    } else {
      loaded.add(id)
      fromOverlay.delete(id)
    }
    for (const entry of current.values()) {
      if (entry.users?.has(id)) {
        synchronize()
        break
      }
    }
  }

  return { stageStyles, activateModuleStyles }
}

let rendererStyles
export function installStyleCoverage(coverage) {
  rendererStyles = createStyleRuntime(document, coverage)
}

function rendererStyleRuntime() {
  rendererStyles ??= createStyleRuntime(document)
  return rendererStyles
}

export function stageStyles(snapshot, previous, signal) {
  return rendererStyleRuntime().stageStyles(snapshot, previous, signal)
}

export function activateModuleStyles(id, overlay) {
  rendererStyleRuntime().activateModuleStyles(id, overlay)
}
