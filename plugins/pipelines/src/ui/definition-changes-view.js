import { fillText } from './test-commands-view.js'

const PROBLEMS = {
  revision_conflict: 'definitionChanged',
  external_edit_conflict: 'definitionFileChanged',
  already_exists: 'definitionExists'
}

export function definitionProblem(t, error) {
  const message = error instanceof Error ? error.message : String(error)
  const code = Object.keys(PROBLEMS).find((key) => message.includes(`${key}:`))
  if (code) {
    return t[PROBLEMS[code]]
  }
  const invalid = /invalid_definition: (.*)$/s.exec(message)
  return invalid ? fillText(t.definitionInvalid, { reason: invalid[1] }) : t.definitionFailed
}

/** Keeps typed YAML on the revision it started from, so a later save can't hide a newer edit. */
export function followDefinition(draft, selected) {
  if (draft?.id === selected.id && draft.text !== draft.base) {
    return draft
  }
  return {
    id: selected.id,
    revision: selected.revision,
    base: selected.rawYaml,
    text: selected.rawYaml
  }
}

function diffBlock({ el, t }, diff) {
  return diff.split('\n').some((line) => /^[+-]/.test(line))
    ? el('pre', { className: 'diff-view', text: diff })
    : el('p', { text: t.diffUnchanged })
}

function actionButton({ el, busy }, text, onClick, disabled = false) {
  return el('button', { type: 'button', text, onClick, disabled: busy || disabled || undefined })
}

export function renderFileEdit(view) {
  const { el, t, selected, comparison, onCompareFile, onResolveFile } = view
  if (!selected.externalEditDetected) {
    return null
  }
  const revision = { revision: selected.revision }
  const reviewed = comparison?.kind === 'file' ? comparison : null
  return el('div', { className: 'notice-banner', role: 'status' }, [
    el('p', { text: fillText(t.fileChanged, revision) }),
    ...(reviewed
      ? [
          el('p', { text: t.fileChanges }),
          diffBlock(view, reviewed.diff),
          el('div', { className: 'row-actions' }, [
            actionButton(view, t.fileUse, () => onResolveFile(reviewed.rawYaml, reviewed.digest)),
            actionButton(view, fillText(t.fileReplace, revision), () =>
              onResolveFile(selected.rawYaml, reviewed.digest)
            )
          ])
        ]
      : [actionButton(view, t.fileShowChanges, onCompareFile)])
  ])
}

export function renderStaleDraft(view) {
  const { el, t, selected, draft, onKeepDraft, onDiscardDraft } = view
  if (draft.revision === selected.revision) {
    return null
  }
  return el('div', { className: 'notice-banner', role: 'status' }, [
    el('p', {
      text: fillText(t.draftStale, { revision: selected.revision, base: draft.revision })
    }),
    el('div', { className: 'row-actions' }, [
      actionButton(view, t.draftKeep, onKeepDraft),
      actionButton(view, t.draftDiscard, onDiscardDraft)
    ])
  ])
}

export function renderRevisions(view) {
  const { el, t, selected, revisions, comparison, onCompare, onRestore } = view
  if (revisions.length === 0) {
    return null
  }
  const shown = comparison?.kind === 'revision' ? comparison : null
  return el('div', { className: 'card' }, [
    el('strong', { text: t.revisions }),
    ...revisions.map((rev) =>
      el('div', { className: 'row-actions' }, [
        el('span', { text: `r${rev.revision} (${rev.action}) · ${rev.summary}` }),
        rev.revision === selected.revision
          ? null
          : actionButton(view, fillText(t.compareRevision, { revision: rev.revision }), () =>
              onCompare(rev.revision)
            )
      ])
    ),
    shown
      ? el('div', { role: 'group', 'aria-label': t.restore }, [
          el('p', { text: fillText(t.restoreChanges, { revision: shown.revision }) }),
          diffBlock(view, shown.diff),
          selected.archivedAt ? el('p', { text: t.restoreUnarchives }) : null,
          actionButton(
            view,
            t.restore,
            () => onRestore(shown.revision),
            selected.externalEditDetected
          )
        ])
      : null
  ])
}
