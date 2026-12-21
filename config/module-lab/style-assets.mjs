const MARKER =
  /:not\(\*\)\[data-quirky-css="[^"]+"\]\s*\{\s*--quirky-local-(open|close|import)\s*:\s*"([^"]+)"\s*;?\s*\}/g
const ASSET = /url\("quirky-local-ref:([^"#]+)(#[^"\\\r\n]*)?"\)/g

function marker(kind, key) {
  return `:not(*)[data-quirky-css="${kind}:${key}"] { --quirky-local-${kind}: "${key}"; }`
}

export function markStyleSource(id, body) {
  const key = encodeURIComponent(id)
  return `${marker('open', key)}\n${body}\n${marker('close', key)}`
}

export function markStyleImport(id) {
  return marker('import', encodeURIComponent(id))
}

export function markStyleAsset(id, fragment = '') {
  return `url("quirky-local-ref:${encodeURIComponent(id)}${fragment}")`
}

/** @param {string} body */
export function styleModuleIds(body) {
  const ids = new Set()
  for (const [, kind, key] of body.matchAll(MARKER)) {
    if (kind === 'open' || kind === 'import') {
      ids.add(decodeURIComponent(key))
    }
  }
  return ids
}

/** @param {string} body */
export function styleSources(body) {
  const sources = new Map()
  const pending = []
  for (const match of body.matchAll(MARKER)) {
    const [, kind, key] = match
    const id = decodeURIComponent(key)
    if (kind === 'open') {
      pending.push({ id, start: match.index + match[0].length })
    } else if (kind === 'close') {
      const opening = pending.pop()
      if (opening?.id !== id) {
        throw new Error(`Unpaired local CSS source: ${id}`)
      }
      sources.set(id, body.slice(opening.start, match.index))
    }
  }
  if (pending.length) {
    throw new Error(`Unclosed local CSS source: ${pending.at(-1).id}`)
  }
  return sources
}

/**
 * @param {string} body
 * @param {{style(id: string): string | undefined, asset(id: string): string, changed(id: string): boolean}} graph
 * @param {number} maxCharacters
 * @returns {{body: string, active: Set<string>, sources: Set<string>}}
 */
export function assembleStyle(body, graph, maxCharacters = 32 * 1024 * 1024) {
  const active = new Set()
  const sources = new Set()
  const importing = new Set()
  const output = []
  let length = 0
  let operations = 0

  function visitMarker() {
    if (++operations > 32_768) {
      throw new Error('Local stylesheet exceeds the import expansion limit')
    }
  }

  function push(text) {
    length += text.length
    if (length > maxCharacters) {
      throw new Error('Local stylesheet exceeds the artifact size limit')
    }
    output.push(text)
  }

  function assemble(css, nesting = 0) {
    if (nesting > 128) {
      throw new Error('Local stylesheet import nesting is too deep')
    }
    const markers = css.matchAll(MARKER)
    let cursor = 0

    function append(end) {
      if (cursor === end) {
        return
      }
      const text = css.slice(cursor, end)
      let start = 0
      for (const match of text.matchAll(ASSET)) {
        const [token, key, fragment] = match
        const index = match.index
        const id = decodeURIComponent(key)
        if (graph.changed(id)) {
          active.add(id)
        }
        push(text.slice(start, index))
        push(`url("${graph.asset(id)}${fragment ?? ''}")`)
        start = index + token.length
      }
      push(text.slice(start))
    }

    for (const match of markers) {
      visitMarker()
      const [token, kind, key] = match
      const id = decodeURIComponent(key)
      append(match.index)
      cursor = match.index + token.length
      if (kind === 'close') {
        continue
      }
      sources.add(id)
      const touched = graph.changed(id)
      if (kind === 'open' && !touched) {
        continue
      }
      const replacement = graph.style(id)
      if (replacement === undefined) {
        throw new Error(`Unresolved local stylesheet import: ${id}`)
      }
      if (kind === 'open') {
        let depth = 1
        for (let next = markers.next(); !next.done; next = markers.next()) {
          visitMarker()
          const end = next.value
          if (end[1] === 'open') {
            depth++
          } else if (end[1] === 'close' && --depth === 0) {
            if (end[2] !== key) {
              throw new Error(`Unpaired local CSS source: ${id}`)
            }
            cursor = end.index + end[0].length
            break
          }
        }
        if (depth !== 0) {
          throw new Error(`Unclosed local CSS source: ${id}`)
        }
      }
      if (importing.has(id)) {
        throw new Error(`Local stylesheet import cycle: ${[...importing, id].join(' → ')}`)
      }
      if (touched) {
        active.add(id)
      }
      importing.add(id)
      try {
        assemble(replacement, nesting + 1)
      } finally {
        importing.delete(id)
      }
    }
    append(css.length)
  }

  assemble(body)
  return { body: output.join(''), active, sources }
}

/**
 * @param {string} body
 * @returns {{styles: Set<string>, assets: Set<string>}}
 */
export function styleReferences(body) {
  const styles = new Set()
  const assets = new Set()
  for (const [, kind, key] of body.matchAll(MARKER)) {
    if (kind === 'import') {
      styles.add(decodeURIComponent(key))
    }
  }
  for (const [, key] of body.matchAll(ASSET)) {
    assets.add(decodeURIComponent(key))
  }
  return { styles, assets }
}
