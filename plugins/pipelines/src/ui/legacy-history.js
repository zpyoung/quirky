/**
 * Imported legacy pipeline history: a separate, read-only section beside Run
 * History. Owns all of its state and handlers; the host only calls
 * `render(projectKey, paired)` and appends the returned element as a sibling.
 *
 * Guarantees: collapsible and collapsed by default; nothing loads until first
 * expanded; redraws happen only on this module's own state changes (the host
 * may re-render freely); no control here can start, resume, or stop anything;
 * import needs an explicit labelled confirmation (no window.confirm) and is
 * hidden entirely for paired devices. Part files over 32 KiB are refused
 * client-side (the panel bridge caps one message at 64 KiB).
 */

export const MAX_LEGACY_PART_BYTES = 32 * 1024
const BANNER =
  'Imported legacy history — read-only records from the old native store. They are not live runs and cannot be resumed, stopped, or started again.'
const CONFIRM_LABEL =
  'I understand: importing only adds read-only history records to this project. Nothing will run or resume, and the legacy database itself is never opened by the plugin.'

export function legacyRunKey(run) {
  return JSON.stringify([run.ownerHostId, run.workstreamId, run.runId])
}

export function shortId(value) {
  const text = String(value ?? '')
  return text.length <= 18 ? text : `${text.slice(0, 8)}…${text.slice(-4)}`
}

export function formatLegacyCost(cost) {
  if (!cost || cost.quality === 'unavailable') {
    return 'cost unavailable'
  }
  if (cost.micros === null) {
    return 'cost mixed currency'
  }
  const quality = { reported: 'reported', estimated: 'estimated', partial: 'partial' }[cost.quality]
  return `${cost.currency || 'USD'} ${(Number(cost.micros) / 1_000_000).toFixed(4)} (${quality || cost.quality})`
}

function friendlyError(error) {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('stale_legacy_history') || message.includes('stale_legacy_cursor')) {
    return 'This imported history changed since it was loaded. The list has been refreshed.'
  }
  if (message.includes('legacy_export_too_large')) {
    return 'That part is too large to send. Re-export with smaller parts (at most 32 KiB each).'
  }
  if (message.includes('legacy_export_invalid')) {
    return 'That file is not a legacy history export part.'
  }
  if (message.includes('legacy_import_not_confirmed')) {
    return 'Import was not confirmed.'
  }
  if (message.includes('legacy_run_not_found')) {
    return 'That imported run is no longer available.'
  }
  if (message.includes('scope_denied')) {
    return 'Quirky could not authorize this. Reopen Pipelines in the desktop app and try again.'
  }
  return 'Legacy history could not be loaded. Try collapsing and reopening this section.'
}

export function createLegacyHistory({ el, invoke }) {
  if (typeof el !== 'function' || typeof invoke !== 'function') {
    throw new Error('createLegacyHistory requires { el, invoke }')
  }
  const root = el('section', {
    className: 'card legacy-history',
    'aria-label': 'Imported legacy history'
  })
  let projectKey = ''
  let paired = false
  let expanded = false
  let listVersion = 0
  let detailVersion = 0

  const freshState = () => ({
    loading: false,
    error: '',
    runs: [],
    nextCursor: null,
    digest: null,
    degraded: false,
    loadedFor: null,
    selected: null,
    pendingFiles: [],
    confirmChecked: false,
    importing: false,
    importSummary: ''
  })
  let state = freshState()

  const redraw = () => {
    root.replaceChildren(...body())
  }

  async function loadList(cursor = null) {
    const version = ++listVersion
    const forProject = projectKey
    state.loading = true
    state.error = ''
    redraw()
    try {
      const page = await invoke('panel.read', {
        projectKey: forProject,
        view: 'legacy-runs',
        legacyCursor: cursor ?? undefined
      })
      if (version !== listVersion || forProject !== projectKey) {
        return
      }
      state.runs = cursor ? [...state.runs, ...(page.runs ?? [])] : (page.runs ?? [])
      state.nextCursor = page.nextCursor ?? null
      state.digest = page.digest ?? null
      state.degraded = Boolean(page.degraded)
      state.loadedFor = forProject
      if (!cursor) {
        state.selected = null
      }
    } catch (error) {
      if (version !== listVersion || forProject !== projectKey) {
        return
      }
      if (String(error).includes('stale_legacy_cursor') && cursor) {
        state.runs = []
        state.nextCursor = null
        state.loadedFor = null
        state.error = friendlyError(error)
        redraw()
        void loadList()
        return
      }
      state.error = friendlyError(error)
    } finally {
      if (version === listVersion && forProject === projectKey) {
        state.loading = false
        redraw()
      }
    }
  }

  async function openRun(run) {
    const version = ++detailVersion
    const forProject = projectKey
    state.error = ''
    try {
      const detail = await invoke('panel.read', {
        projectKey: forProject,
        view: 'legacy-run',
        ownerHostId: run.ownerHostId,
        workstreamId: run.workstreamId,
        runId: run.runId,
        legacyDigest: run.sourceDigest
      })
      if (version !== detailVersion || forProject !== projectKey) {
        return
      }
      state.selected = detail
    } catch (error) {
      if (version !== detailVersion || forProject !== projectKey) {
        return
      }
      state.selected = null
      state.error = friendlyError(error)
      if (String(error).includes('stale_legacy_history')) {
        redraw()
        void loadList()
        return
      }
    }
    redraw()
  }

  async function loadMoreStages() {
    const detail = state.selected
    if (!detail?.nextStageCursor) {
      return
    }
    const version = ++detailVersion
    const forProject = projectKey
    try {
      const more = await invoke('panel.read', {
        projectKey: forProject,
        view: 'legacy-run',
        ownerHostId: detail.run.ownerHostId,
        workstreamId: detail.run.workstreamId,
        runId: detail.run.runId,
        legacyDigest: detail.sourceDigest,
        legacyStageCursor: detail.nextStageCursor
      })
      if (version !== detailVersion || forProject !== projectKey) {
        return
      }
      state.selected = { ...more, stages: [...detail.stages, ...(more.stages ?? [])] }
    } catch (error) {
      if (version !== detailVersion || forProject !== projectKey) {
        return
      }
      state.error = friendlyError(error)
      state.selected = null
      redraw()
      void loadList()
      return
    }
    redraw()
  }

  async function onFilesChosen(event) {
    const files = [...(event.target?.files ?? [])]
    state.pendingFiles = []
    state.error = ''
    state.importSummary = ''
    for (const file of files) {
      if (file.size > MAX_LEGACY_PART_BYTES) {
        state.error = `"${file.name}" is ${file.size} bytes; parts must be at most ${MAX_LEGACY_PART_BYTES} bytes. Re-export with the offline exporter’s part-size option.`
        continue
      }
      try {
        state.pendingFiles.push({ name: file.name, text: await file.text() })
      } catch {
        state.error = `Could not read "${file.name}".`
      }
    }
    state.confirmChecked = false
    redraw()
  }

  async function importPending() {
    if (paired || !state.confirmChecked || !state.pendingFiles.length || state.importing) {
      return
    }
    const version = ++listVersion
    const forProject = projectKey
    state.importing = true
    state.error = ''
    redraw()
    let accepted = 0
    let unchanged = 0
    let skipped = 0
    try {
      for (const file of state.pendingFiles) {
        const summary = await invoke('panel.action', {
          projectKey: forProject,
          action: 'legacyHistory.import',
          payload: { exportText: file.text, confirmed: true }
        })
        accepted += summary?.ledgersAccepted ?? 0
        unchanged += summary?.ledgersUnchanged ?? 0
        skipped += summary?.ledgersSkipped ?? 0
        if (version !== listVersion || forProject !== projectKey) {
          return
        }
      }
      state.pendingFiles = []
      state.confirmChecked = false
      state.importSummary = `Imported ${accepted} ledger(s), ${unchanged} unchanged, ${skipped} skipped.`
      state.loadedFor = null
      state.selected = null
    } catch (error) {
      state.error = friendlyError(error)
    } finally {
      if (version === listVersion && forProject === projectKey) {
        state.importing = false
        redraw()
        if (!state.error) {
          void loadList()
        }
      }
    }
  }

  function stageNode(stage) {
    const span = stage.openedAt
      ? `${new Date(stage.openedAt).toLocaleString()} – ${stage.finishedAt ? new Date(stage.finishedAt).toLocaleString() : '…'}`
      : ''
    return el('div', { className: 'stage-pill run-stage' }, [
      el('div', {
        text: `${shortId(stage.stageId)} · ${stage.status} · attempts: ${stage.attempts} · ${formatLegacyCost(stage.cost)}`
      }),
      span ? el('div', { text: span }) : null,
      ...(stage.sessions ?? []).map((session) =>
        el('div', { className: 'run-session' }, [
          el('span', {
            text: [
              `[${session.role}] ${session.agent}${session.model ? ` / ${session.model}` : ''}`,
              session.outcome,
              formatLegacyCost(session.cost)
            ]
              .filter(Boolean)
              .join(' · ')
          }),
          el('span', { text: `session ${shortId(session.sessionId)}` })
        ])
      ),
      ...(stage.checks ?? []).map((check) =>
        el('div', { text: `[${check.outcome}] ${check.diagnostic}` })
      ),
      ...(stage.decisions ?? []).map((decision) =>
        el('div', {
          text: [decision.kind, decision.optionId ?? decision.state, decision.by]
            .filter(Boolean)
            .join(' · ')
        })
      )
    ])
  }

  function detailNode() {
    const detail = state.selected
    const run = detail.run
    return el('div', {}, [
      el('div', { className: 'row-actions' }, [
        el('button', {
          type: 'button',
          text: 'Back to imported runs',
          onClick: () => {
            detailVersion++
            state.selected = null
            redraw()
          }
        })
      ]),
      el('div', {
        text: `${run.status} · started ${new Date(run.startedAt).toLocaleString()} · ${formatLegacyCost(run.cost)}`
      }),
      el('p', {
        text: `Source: legacy import · host ${shortId(detail.stream.ownerHostId)} · workstream ${shortId(detail.stream.workstreamId)} · imported ${detail.stream.importedAt} · coverage: ${run.coverage} · definition ${run.definitionId}`
      }),
      ...(detail.stages ?? []).map(stageNode),
      detail.nextStageCursor
        ? el('button', {
            type: 'button',
            text: 'Load more stages',
            onClick: () => void loadMoreStages()
          })
        : null
    ])
  }

  function importNode() {
    const pending = state.pendingFiles
    return el('div', {}, [
      el('strong', { text: 'Import legacy history parts' }),
      el('p', {
        text: 'Choose the .json part files produced by the offline exporter (legacy-history-export.ts). Each part is sent separately; parts may be imported in any order.'
      }),
      el('input', {
        type: 'file',
        accept: '.json,application/json',
        multiple: true,
        disabled: state.importing || undefined,
        onChange: (event) => void onFilesChosen(event)
      }),
      pending.length
        ? el('div', {}, [
            el('p', {
              text: `${pending.length} part(s) ready: ${pending.map((f) => f.name).join(', ')}`
            }),
            el('label', { className: 'checkbox-label' }, [
              el('input', {
                type: 'checkbox',
                checked: state.confirmChecked || undefined,
                disabled: state.importing || undefined,
                onChange: (event) => {
                  state.confirmChecked = Boolean(event.target?.checked)
                  redraw()
                }
              }),
              CONFIRM_LABEL
            ]),
            el('div', { className: 'row-actions' }, [
              el('button', {
                type: 'button',
                text: state.importing ? 'Importing…' : 'Import legacy history',
                disabled: !state.confirmChecked || state.importing || undefined,
                onClick: () => void importPending()
              })
            ])
          ])
        : null
    ])
  }

  function body() {
    const children = [
      el('div', { className: 'row-actions' }, [
        el('button', {
          type: 'button',
          'aria-expanded': expanded ? 'true' : 'false',
          text: expanded ? 'Legacy history — imported (collapse)' : 'Legacy history — imported',
          onClick: () => {
            expanded = !expanded
            if (expanded && state.loadedFor !== projectKey && !state.loading) {
              void loadList()
            }
            redraw()
          }
        }),
        el('span', { text: 'read-only' })
      ])
    ]
    if (!expanded) {
      return children
    }
    children.push(el('p', { role: 'status', text: BANNER }))
    if (state.error) {
      children.push(el('p', { role: 'alert', text: state.error }))
    }
    if (state.importSummary) {
      children.push(el('p', { role: 'status', text: state.importSummary }))
    }
    if (state.degraded) {
      children.push(
        el('p', { text: 'Some stored imported records could not be read and were left out.' })
      )
    }
    if (state.selected) {
      children.push(detailNode())
    } else {
      if (state.loading && !state.runs.length) {
        children.push(el('p', { text: 'Loading imported history…' }))
      }
      if (!state.loading && state.loadedFor === projectKey && !state.runs.length) {
        children.push(
          el('p', {
            text: paired
              ? 'No imported legacy runs in this project.'
              : 'No imported legacy runs yet. Run the offline exporter on the old native history database, then import its part files below.'
          })
        )
      }
      for (const run of state.runs) {
        children.push(
          el('button', {
            type: 'button',
            className: 'list-item',
            'aria-current':
              state.selected && legacyRunKey(state.selected.run) === legacyRunKey(run)
                ? 'true'
                : 'false',
            text: `${run.status} · ${new Date(run.startedAt).toLocaleString()} · ${run.stageCount} stage(s) · ${formatLegacyCost(run.cost)} · imported ${run.importedAt}`,
            onClick: () => void openRun(run)
          })
        )
      }
      if (state.nextCursor) {
        children.push(
          el('button', {
            type: 'button',
            text: state.loading ? 'Loading…' : 'Load more imported runs',
            disabled: state.loading || undefined,
            onClick: () => void loadList(state.nextCursor)
          })
        )
      }
    }
    if (!paired) {
      children.push(importNode())
    }
    return children
  }

  function render(nextProjectKey, nextPaired = false) {
    if (nextProjectKey !== projectKey) {
      projectKey = nextProjectKey
      expanded = false
      state = freshState()
      listVersion++
      detailVersion++
    }
    paired = Boolean(nextPaired)
    if (paired) {
      state.pendingFiles = []
      state.confirmChecked = false
    }
    redraw()
    return root
  }

  function refresh() {
    if (!expanded) {
      return
    }
    state.loadedFor = null
    void loadList()
  }

  return { render, refresh }
}
