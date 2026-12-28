import { PE_EFFORTS, PE_ISSUE_KINDS } from './pipeline-editor-model.js'

// Library-level views: pipeline metadata, the New pipeline dialog, and tier overrides.
// Text fields update drafts silently on `input` and re-render on `change` (see inspector).

let lvSeq = 0
function lvListId(prefix) {
  lvSeq += 1
  return `${prefix}-${lvSeq}`
}

function lvText(el, opts) {
  const control = el('input', {
    type: opts.type || 'text',
    'aria-label': opts.ariaLabel,
    placeholder: opts.placeholder || undefined,
    disabled: opts.disabled || undefined,
    className: opts.className || undefined
  })
  control.value = opts.value ?? ''
  if (opts.listId) {
    control.setAttribute('list', opts.listId)
  }
  control.addEventListener('input', () => opts.onValue(control.value, false))
  control.addEventListener('change', () => opts.onValue(control.value, true))
  return control
}

function lvDatalist(el, id, values) {
  return el(
    'datalist',
    { id },
    [...new Set(values.filter(Boolean).map(String))].map((v) => el('option', { value: v }))
  )
}

function lvCatalogAgents(catalog) {
  return ((catalog && catalog.agents) || [])
    .map((e) => (typeof e === 'string' ? { agent: e } : e))
    .filter((e) => e && e.agent)
}

/** Name, default-for issue kinds, description and file name. */
export function renderPipelineMetadata(view) {
  const { el, definition, disabled } = view
  const kinds = [...new Set([...PE_ISSUE_KINDS, ...(definition.defaultFor || [])])]
  const toggle = (kind) => {
    const active = (definition.defaultFor || []).includes(kind)
    view.onChange(
      {
        ...definition,
        defaultFor: active
          ? definition.defaultFor.filter((k) => k !== kind)
          : [...definition.defaultFor, kind]
      },
      true
    )
  }
  return el('div', { className: 'pipeline-meta', 'data-slot': 'pipeline-meta' }, [
    el('label', { className: 'pi-field' }, [
      el('span', { className: 'pi-field-label', text: 'Name' }),
      lvText(el, {
        ariaLabel: 'Name',
        disabled,
        value: definition.name,
        placeholder: 'e.g. Hotfix',
        onValue: (v, rerender) => view.onChange({ ...definition, name: v }, rerender)
      }),
      el('span', {
        className: 'pipeline-meta-file',
        text: view.fileName || `${definition.id}.yaml`
      })
    ]),
    el('div', { className: 'pi-field' }, [
      el('span', { className: 'pi-field-label', text: 'Default for issue kinds' }),
      el(
        'div',
        { className: 'pi-chips' },
        kinds.map((kind) => {
          const active = (definition.defaultFor || []).includes(kind)
          return el('button', {
            type: 'button',
            className: 'pi-chip',
            text: kind,
            'aria-pressed': active ? 'true' : 'false',
            'data-issue-kind': kind,
            disabled: disabled || undefined,
            onClick: () => toggle(kind)
          })
        })
      ),
      el('span', {
        className: 'pi-field-hint',
        text: 'Preselected in New workstream for these kinds. One pipeline per kind.'
      })
    ]),
    el('label', { className: 'pi-field pipeline-meta-wide' }, [
      el('span', { className: 'pi-field-label', text: 'Description' }),
      lvText(el, {
        ariaLabel: 'Description',
        disabled,
        value: definition.description || '',
        placeholder: 'Short summary of when to use this pipeline',
        onValue: (v, rerender) => view.onChange({ ...definition, description: v }, rerender)
      })
    ])
  ])
}
export const LV_STARTERS = [
  {
    kind: 'feature',
    title: 'Feature',
    description: 'Discovery, tech spec, implement, simplify, review, draft PR',
    defaultName: 'Feature copy'
  },
  {
    kind: 'bug-fix',
    title: 'Bug fix',
    description: 'Reproduce, fix, simplify, review, draft PR',
    defaultName: 'Bug fix copy'
  },
  { kind: 'blank', title: 'Blank', description: 'One empty stage', defaultName: 'Custom' }
]

/** Blank / Feature / Bug fix starters, or an opt-in imported YAML file that must validate first. */
export function renderNewPipelineDialog(view) {
  const { el, draft, busy } = view
  const fileInput = el('input', {
    type: 'file',
    accept: '.yaml,.yml,text/yaml,text/plain',
    'aria-label': 'Import a YAML file',
    disabled: busy || undefined,
    onChange: () => {
      const file = fileInput.files && fileInput.files[0]
      if (file) {
        view.onFile(file)
      }
    }
  })
  const importBlock = draft.importedText
    ? el('div', { className: 'new-pipeline-import' }, [
        el('p', {
          className: 'pi-field-hint',
          text: `Imported ${draft.importedName || 'YAML file'}.`
        }),
        draft.importIssues && draft.importIssues.length > 0
          ? el(
              'ul',
              { className: 'new-pipeline-import-issues' },
              draft.importIssues.map((i) => el('li', { text: i.message, role: 'alert' }))
            )
          : el('p', {
              className: 'pi-field-hint',
              role: 'status',
              text: draft.importValid
                ? 'YAML valid. Creating uses this file.'
                : 'Validate this file before creating.'
            })
      ])
    : null
  return el('div', { className: 'new-pipeline-backdrop' }, [
    el(
      'div',
      {
        className: 'new-pipeline-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'New pipeline'
      },
      [
        el('h2', { text: 'New pipeline' }),
        el('p', {
          className: 'pi-field-hint',
          text: 'Start from a built-in template or a blank stage.'
        }),
        el('span', { className: 'pi-field-label', text: 'Start from' }),
        el(
          'div',
          { className: 'new-pipeline-starters' },
          LV_STARTERS.map((starter) =>
            el(
              'button',
              {
                type: 'button',
                className: 'new-pipeline-starter',
                'aria-pressed':
                  draft.starter === starter.kind && !draft.importedText ? 'true' : 'false',
                'data-starter': starter.kind,
                disabled: busy || undefined,
                onClick: () => view.onStarter(starter.kind)
              },
              [
                el('span', { className: 'new-pipeline-starter-title', text: starter.title }),
                el('span', { className: 'pi-field-hint', text: starter.description })
              ]
            )
          )
        ),
        el('div', { className: 'new-pipeline-names' }, [
          el('label', { className: 'pi-field' }, [
            el('span', { className: 'pi-field-label', text: 'Name' }),
            lvText(el, {
              ariaLabel: 'Name',
              disabled: busy,
              value: draft.name,
              onValue: (v, rerender) => view.onName(v, rerender)
            })
          ]),
          el('label', { className: 'pi-field' }, [
            el('span', { className: 'pi-field-label', text: 'File ID' }),
            lvText(el, {
              ariaLabel: 'File ID',
              disabled: busy,
              value: draft.id,
              onValue: (v, rerender) => view.onId(v, rerender)
            }),
            el('span', {
              className: 'pipeline-meta-file',
              text: draft.id.trim() ? `${draft.id.trim()}.yaml` : 'untitled.yaml'
            })
          ])
        ]),
        el('label', { className: 'pi-field' }, [
          el('span', { className: 'pi-field-label', text: 'Import YAML file (optional)' }),
          fileInput,
          el('span', {
            className: 'pi-field-hint',
            text: 'Only a file you choose is read, and it is validated before anything is created.'
          })
        ]),
        importBlock,
        draft.error ? el('p', { role: 'alert', className: 'pi-issues', text: draft.error }) : null,
        el('div', { className: 'row-actions new-pipeline-actions' }, [
          el('button', {
            type: 'button',
            text: 'Cancel',
            disabled: busy || undefined,
            onClick: view.onCancel
          }),
          el('button', {
            type: 'button',
            className: 'primary-action',
            text: busy ? 'Creating\u2026' : 'Create pipeline',
            disabled: busy || undefined,
            onClick: view.onCreate
          })
        ])
      ]
    )
  ])
}
function lvTierRow(view, tier, row, index) {
  const { el, catalog, disabled, tiers } = view
  const agents = lvCatalogAgents(catalog)
  const entry = agents.find((a) => a.agent === row.agent) || null
  const agentListId = lvListId('tier-agents')
  const modelListId = lvListId('tier-models')
  const effortListId = lvListId('tier-efforts')
  const patch = (next, rerender = true) => {
    const all = { ...tiers }
    const list = [...(all[tier] || [])]
    list[index] = next
    all[tier] = list
    view.onChange(all, rerender)
  }
  const remove = () => {
    const all = { ...tiers }
    all[tier] = (all[tier] || []).filter((_, i) => i !== index)
    view.onChange(all, true)
  }
  const agentInput = lvText(el, {
    ariaLabel: `${tier} candidate ${index + 1} agent`,
    disabled,
    value: row.agent || '',
    placeholder: 'Agent',
    listId: agentListId,
    onValue: (v, rerender) => patch({ ...row, agent: v }, rerender)
  })
  const modelInput = lvText(el, {
    ariaLabel: `${tier} candidate ${index + 1} model`,
    disabled,
    value: row.model || '',
    placeholder: 'Agent default',
    listId: modelListId,
    onValue: (v, rerender) => patch({ ...row, model: v }, rerender)
  })
  const effortInput = lvText(el, {
    ariaLabel: `${tier} candidate ${index + 1} effort`,
    disabled,
    value: row.effort || '',
    placeholder: 'Default',
    listId: effortListId,
    onValue: (v, rerender) => patch({ ...row, effort: v }, rerender)
  })
  return el('div', { className: 'tier-row' }, [
    lvDatalist(
      el,
      agentListId,
      agents.map((a) => a.agent)
    ),
    lvDatalist(el, modelListId, [entry && entry.defaultModel, row.model]),
    lvDatalist(el, effortListId, [...PE_EFFORTS, row.effort]),
    el('span', { className: 'pi-cast-index', text: String(index + 1) }),
    agentInput,
    modelInput,
    effortInput,
    el(
      'button',
      {
        type: 'button',
        'aria-label': `Remove ${tier} candidate ${index + 1}`,
        disabled: disabled || undefined,
        onClick: remove
      },
      '\u00d7'
    )
  ])
}

/** Cheap/strong tier candidates. Free text with catalog suggestions; blanks are dropped on save. */
export function renderTierOverridesEditor(view) {
  const { el, tiers, disabled } = view
  const sections = ['cheap', 'strong'].map((tier) => {
    const rows = (tiers && tiers[tier]) || []
    return el('div', { className: 'tier-group' }, [
      el('strong', { text: tier === 'cheap' ? 'Cheap tier' : 'Strong tier' }),
      el('p', {
        className: 'pi-field-hint',
        text:
          tier === 'cheap'
            ? 'Tried first for cheap-tier casts.'
            : 'Tried first for strong-tier casts.'
      }),
      ...rows.map((row, i) => lvTierRow(view, tier, row, i)),
      el('button', {
        type: 'button',
        text: `+ Add ${tier} candidate`,
        disabled: disabled || undefined,
        onClick: () => view.onChange({ ...tiers, [tier]: [...rows, { agent: '' }] }, true)
      })
    ])
  })
  return el('div', { className: 'tier-editor' }, [
    el('strong', { text: 'Model Tier Overrides (plugin-owned)' }),
    el('p', {
      className: 'pi-field-hint',
      text: 'Ordered candidates Quirky tries for a tier before falling back to its built-in defaults. Leave a tier empty to use the defaults.'
    }),
    ...sections,
    el('div', { className: 'row-actions' }, [
      el('button', {
        type: 'button',
        className: 'primary-action',
        text: 'Save tier overrides',
        disabled: disabled || view.saveDisabled || undefined,
        onClick: view.onSave
      })
    ])
  ])
}
