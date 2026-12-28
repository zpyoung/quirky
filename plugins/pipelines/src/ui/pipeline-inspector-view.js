import {
  PE_CAST_RULES,
  PE_EFFORTS,
  PE_EVIDENCE_CHECKS,
  PE_GATE_KINDS,
  PE_HANDOFF_POLICIES,
  PE_SKIP_KINDS,
  peEmptyRoundSide
} from './pipeline-editor-model.js'

// Stage inspector: the seven tabs from the native editor. Text fields update the draft
// silently on `input` and re-render on `change`, so typing never loses focus or caret;
// selects, checkboxes and buttons re-render at once.

let piSeq = 0
function piListId(prefix) {
  piSeq += 1
  return `${prefix}-${piSeq}`
}

function piAgents(catalog) {
  return ((catalog && catalog.agents) || [])
    .map((entry) => (typeof entry === 'string' ? { agent: entry } : entry))
    .filter((entry) => entry && entry.agent)
}

function piAgentEntry(catalog, agent) {
  return piAgents(catalog).find((entry) => entry.agent === agent) || null
}

function piDatalist(el, id, values) {
  return el(
    'datalist',
    { id },
    [...new Set(values.filter(Boolean))].map((v) => el('option', { value: String(v) }))
  )
}

function piIssuesBox(el, issues) {
  if (!issues || issues.length === 0) {
    return null
  }
  return el('p', {
    className: 'pi-issues',
    role: 'alert',
    text: issues.map((i) => i.message).join(' ')
  })
}

function piField(el, label, control, hint) {
  return el('label', { className: 'pi-field' }, [
    el('span', { className: 'pi-field-label', text: label }),
    control,
    hint ? el('span', { className: 'pi-field-hint', text: hint }) : null
  ])
}

function piText(el, opts) {
  const control = el(opts.area ? 'textarea' : 'input', {
    ...(opts.area ? { rows: opts.rows || 4 } : { type: opts.type || 'text' }),
    'aria-label': opts.ariaLabel || opts.label,
    placeholder: opts.placeholder || undefined,
    disabled: opts.disabled || undefined,
    className: opts.className || undefined
  })
  control.value = opts.value ?? ''
  control.addEventListener('input', () => opts.onValue(control.value, false))
  control.addEventListener('change', () => opts.onValue(control.value, true))
  return control
}

function piNumber(el, opts) {
  const control = el('input', {
    type: 'number',
    'aria-label': opts.ariaLabel || opts.label,
    disabled: opts.disabled || undefined,
    className: 'pi-number'
  })
  control.value = String(opts.value ?? '')
  const read = () => {
    const n = Number.parseInt(control.value, 10)
    return Number.isFinite(n) ? n : 0
  }
  control.addEventListener('input', () => opts.onValue(read(), false))
  control.addEventListener('change', () => opts.onValue(read(), true))
  return piField(el, opts.label, control, opts.hint)
}

function piSelect(el, opts) {
  const select = el(
    'select',
    {
      'aria-label': opts.ariaLabel || opts.label,
      disabled: opts.disabled || undefined,
      onChange: () => opts.onValue(select.value)
    },
    opts.options.map((o) => el('option', { value: o.value, text: o.label }))
  )
  select.value = opts.value ?? ''
  return opts.noLabel ? select : piField(el, opts.label, select, opts.hint)
}

function piCheck(el, opts) {
  const box = el('input', {
    type: 'checkbox',
    'aria-label': opts.label,
    disabled: opts.disabled || undefined,
    onChange: () => opts.onValue(box.checked)
  })
  box.checked = Boolean(opts.checked)
  return el('label', { className: 'pi-check' }, [
    box,
    el('span', {}, [
      el('span', { className: 'pi-field-label', text: opts.label }),
      opts.description ? el('span', { className: 'pi-field-hint', text: opts.description }) : null
    ])
  ])
}

function piButton(el, attrs, text) {
  return el('button', { type: 'button', 'aria-label': text, text, ...attrs })
}
function piSelectorRow(view, selector, index, total, commit) {
  const { el, catalog, disabled } = view
  const agents = piAgents(catalog)
  const entry = selector.kind === 'agent' ? piAgentEntry(catalog, selector.agent) : null
  const modelListId = piListId('cast-models')
  const agentListId = piListId('cast-agents')
  const effortListId = piListId('cast-efforts')
  const set = (patch) => commit(index, { ...selector, ...patch })
  const clean = (next) => {
    const out = { kind: next.kind }
    if (next.kind === 'agent') {
      out.agent = next.agent || ''
      if (next.model) {
        out.model = next.model
      }
      if (next.effort) {
        out.effort = next.effort
      }
    } else {
      out.rule = next.rule || 'any'
    }
    return out
  }
  const children = [
    el('span', { className: 'pi-cast-index', text: String(index + 1) }),
    piSelect(el, {
      label: 'Kind',
      ariaLabel: `Cast ${index + 1} kind`,
      disabled,
      value: selector.kind,
      options: [
        { value: 'agent', label: 'Agent' },
        { value: 'rule', label: 'Rule' }
      ],
      onValue: (kind) =>
        commit(
          index,
          clean(
            kind === 'rule'
              ? { kind: 'rule', rule: 'different-family' }
              : { kind: 'agent', agent: agents[0] ? agents[0].agent : '' }
          )
        )
    })
  ]
  if (selector.kind === 'agent') {
    const agentInput = piText(el, {
      label: 'Agent',
      ariaLabel: `Cast ${index + 1} agent`,
      disabled,
      value: selector.agent || '',
      placeholder: 'Agent name',
      onValue: (v, rerender) => commit(index, clean({ ...selector, agent: v.trim() }), rerender)
    })
    const modelInput = piText(el, {
      label: 'Model',
      ariaLabel: `Cast ${index + 1} model`,
      disabled,
      value: selector.model || '',
      placeholder: 'Agent default',
      onValue: (v, rerender) =>
        commit(index, clean({ ...selector, model: v.trim() || undefined }), rerender)
    })
    const effortInput = piText(el, {
      label: 'Effort',
      ariaLabel: `Cast ${index + 1} effort`,
      disabled,
      value: selector.effort || '',
      placeholder: 'Default',
      onValue: (v, rerender) =>
        commit(index, clean({ ...selector, effort: v.trim() || undefined }), rerender)
    })
    children.push(
      piDatalist(
        el,
        agentListId,
        agents.map((a) => a.agent)
      ),
      piDatalist(el, modelListId, [entry && entry.defaultModel, selector.model]),
      piDatalist(el, effortListId, [...PE_EFFORTS, selector.effort]),
      piField(el, 'Agent', withList(agentInput, agentListId)),
      piField(el, 'Model', withList(modelInput, modelListId)),
      piField(el, 'Effort', withList(effortInput, effortListId))
    )
  } else {
    children.push(
      piSelect(el, {
        label: 'Rule',
        ariaLabel: `Cast ${index + 1} rule`,
        disabled,
        value: selector.rule,
        options: PE_CAST_RULES,
        onValue: (rule) => set({ rule })
      })
    )
  }
  const tools = []
  if (total > 1) {
    tools.push(
      piButton(
        el,
        {
          'aria-label': `Move cast ${index + 1} up`,
          disabled: disabled || index === 0 || undefined,
          onClick: () => view.onMoveCast(index, -1)
        },
        '\u2191'
      )
    )
    tools.push(
      piButton(
        el,
        {
          'aria-label': `Move cast ${index + 1} down`,
          disabled: disabled || index >= total - 1 || undefined,
          onClick: () => view.onMoveCast(index, 1)
        },
        '\u2193'
      )
    )
  }
  tools.push(
    piButton(
      el,
      {
        'aria-label': `Remove cast ${index + 1}`,
        className: 'pi-icon-btn',
        disabled,
        onClick: () => view.onRemoveCast(index)
      },
      '\u00d7'
    )
  )
  children.push(el('span', { className: 'pi-cast-tools' }, tools))
  return el('div', { className: 'pi-cast-row', 'data-cast-row': String(index) }, children)
}

function withList(input, listId) {
  input.setAttribute('list', listId)
  return input
}

/** Agent/model/effort or rule with ordered fallbacks. Free text with catalog suggestions; never invents an agent. */
export function renderCastField(view) {
  const { el, cast, disabled } = view
  const head = el('div', { className: 'pi-cast-head' }, [
    el('span', { className: 'pi-field-label', text: view.label || 'Cast' }),
    cast
      ? piButton(
          el,
          { className: 'pi-link-btn', disabled, onClick: () => view.onChange(null, true) },
          'Use default'
        )
      : null
  ])
  if (!cast) {
    return el('div', { className: 'pi-cast' }, [
      head,
      el('div', { className: 'pi-cast-empty' }, [
        el('span', { text: 'Workstream default worker agent' }),
        piButton(
          el,
          {
            'aria-label': 'Customize cast',
            disabled,
            onClick: () =>
              view.onChange(
                {
                  primary: { kind: 'agent', agent: piAgents(view.catalog)[0]?.agent || '' },
                  fallbacks: []
                },
                true
              )
          },
          'Customize cast'
        )
      ])
    ])
  }
  const selectors = [cast.primary, ...(cast.fallbacks || [])]
  const commit = (rowIndex, next, rerender = true) => {
    const updated = selectors.map((s, i) => (i === rowIndex ? next : s))
    view.onChange({ primary: updated[0], fallbacks: updated.slice(1) }, rerender)
  }
  const rows = selectors.map((selector, i) =>
    piSelectorRow(
      {
        ...view,
        onMoveCast: (rowIndex, dir) => {
          const updated = [...selectors]
          const target = rowIndex + dir
          if (target >= 0 && updated.length > target) {
            const moving = updated[rowIndex]
            updated[rowIndex] = updated[target]
            updated[target] = moving
            view.onChange({ primary: updated[0], fallbacks: updated.slice(1) }, true)
          }
        },
        onRemoveCast: (rowIndex) => {
          const updated = selectors.filter((_, i) => i !== rowIndex)
          view.onChange(
            updated.length === 0 ? null : { primary: updated[0], fallbacks: updated.slice(1) },
            true
          )
        }
      },
      selector,
      i,
      selectors.length,
      commit
    )
  )
  return el('div', { className: 'pi-cast' }, [
    head,
    el('p', {
      className: 'pi-field-hint',
      text: view.description || 'Agent, model and effort, or a rule with ordered fallbacks.'
    }),
    ...rows,
    el('div', { className: 'pi-cast-add' }, [
      piButton(
        el,
        {
          disabled: disabled || (cast.fallbacks || []).length >= 8 || undefined,
          onClick: () =>
            view.onChange(
              {
                primary: cast.primary,
                fallbacks: [
                  ...(cast.fallbacks || []),
                  { kind: 'agent', agent: piAgents(view.catalog)[0]?.agent || '' }
                ]
              },
              true
            )
        },
        '+ Add fallback'
      ),
      el('span', {
        className: 'pi-field-hint',
        text: 'Tried in order; if none fits, Quirky asks you.'
      })
    ])
  ])
}
function piSkillField(view, label, ariaLabel, value, onValue) {
  const { el, catalog, disabled } = view
  const listId = piListId('skills')
  const skills = [...new Set([...((catalog && catalog.skills) || []), ...(value ? [value] : [])])]
  const input = piText(el, {
    label,
    ariaLabel,
    disabled,
    value: value || '',
    placeholder: 'None (prompt only)',
    onValue: (v, rerender) => onValue(v.trim() ? v.trim() : null, rerender)
  })
  input.setAttribute('list', listId)
  return el('label', { className: 'pi-field' }, [
    el('span', { className: 'pi-field-label', text: label }),
    piDatalist(el, listId, skills),
    input
  ])
}

function piCastFor(view, cast, onChange, label) {
  return renderCastField({ ...view, cast: cast || null, onChange, label: label || 'Cast' })
}

function piInstructionsTab(view) {
  const { el, stage, disabled, issues } = view
  const edit = (patch, rerender = true) => view.onChange({ ...stage, ...patch }, rerender)
  const children = [
    piIssuesBox(
      el,
      issues.filter((i) => i.tab === 'instructions')
    )
  ]
  children.push(
    piSkillField(view, 'Skill', 'Skill', stage.skill, (skill, rerender) =>
      edit({ skill }, rerender)
    )
  )
  children.push(
    piField(
      el,
      'Prompt',
      piText(el, {
        area: true,
        rows: 4,
        label: 'Prompt',
        ariaLabel: 'Prompt',
        disabled,
        value: stage.prompt || '',
        placeholder: 'Instructions appended after the skill, or used alone.',
        onValue: (v, rerender) => edit({ prompt: v.length > 0 ? v : null }, rerender)
      })
    )
  )
  children.push(
    piCheck(el, {
      label: 'Interactive',
      description: 'You work directly in the session (such as Discovery).',
      checked: stage.interactive,
      disabled,
      onValue: (v) => edit({ interactive: v })
    })
  )
  if (!stage.rounds) {
    children.push(piCastFor(view, stage.cast, (cast, rerender) => edit({ cast }, rerender)))
    children.push(
      piCheck(el, {
        label: 'Continue previous session',
        description: "Reuse the previous stage's session when it uses the same agent.",
        checked: stage.continueSession,
        disabled,
        onValue: (v) => edit({ continueSession: v })
      })
    )
  } else {
    children.push(
      el('p', {
        className: 'pi-note',
        text: 'This stage runs in rounds, so cast and session continuation are configured on the Rounds tab.'
      })
    )
  }
  return el('div', { className: 'pi-tab' }, children)
}

function piGateTab(view) {
  const { el, stage, disabled, issues } = view
  const gateIssues = issues.filter((i) => i.tab === 'gate')
  const editGate = (gate, rerender = true) => view.onChange({ ...stage, gate }, rerender)
  const children = [piIssuesBox(el, gateIssues)]
  children.push(
    piSelect(el, {
      label: 'Gate kind',
      ariaLabel: 'Gate kind',
      disabled,
      value: stage.gate.kind,
      options: PE_GATE_KINDS,
      onValue: (kind) => {
        if (kind === 'evidence') {
          editGate({ kind: 'evidence', check: 'tests-pass', timeoutSeconds: 600, attempts: 3 })
        } else {
          editGate({ kind })
        }
      }
    })
  )
  if (stage.gate.kind === 'evidence') {
    const gate = stage.gate
    children.push(
      piSelect(el, {
        label: 'Built-in check',
        ariaLabel: 'Built-in check',
        disabled,
        value: gate.check,
        options: PE_EVIDENCE_CHECKS,
        onValue: (check) => editGate({ ...gate, check })
      })
    )
    if (gate.check !== 'draft-pr-open') {
      children.push(
        piField(
          el,
          'Command',
          piText(el, {
            label: 'Command',
            ariaLabel: 'Command',
            disabled,
            value: gate.command || '',
            placeholder:
              gate.check === 'shell' || gate.check === 'tests-pass'
                ? 'pnpm test'
                : 'Optional command override',
            onValue: (v, rerender) =>
              editGate({ ...gate, command: v.length > 0 ? v : undefined }, rerender)
          })
        )
      )
    }
    children.push(
      piNumber(el, {
        label: 'Timeout (seconds)',
        ariaLabel: 'Timeout',
        disabled,
        value: gate.timeoutSeconds,
        hint: 'Maximum seconds per member check.',
        onValue: (v, rerender) => editGate({ ...gate, timeoutSeconds: v }, rerender)
      })
    )
    children.push(
      piNumber(el, {
        label: 'Attempts before asking you',
        ariaLabel: 'Attempts',
        disabled: disabled || Boolean(stage.rounds),
        value: gate.attempts,
        hint: stage.rounds
          ? 'Rounds stages use the round cap instead.'
          : 'Allowed gate retries (1-10).',
        onValue: (v, rerender) => editGate({ ...gate, attempts: v }, rerender)
      })
    )
    children.push(
      piField(
        el,
        'Failed test pattern',
        piText(el, {
          label: 'Failed test pattern',
          ariaLabel: 'Failed test pattern',
          disabled,
          value: gate.failedTestPattern || '',
          placeholder: 'Optional regex (e.g. FAIL\\s+)',
          onValue: (v, rerender) =>
            editGate({ ...gate, failedTestPattern: v.length > 0 ? v : undefined }, rerender)
        }),
        'Regex to identify a failing test run in custom runner output.'
      )
    )
  } else {
    const text =
      {
        approval:
          'Becomes a decision in the workstream. The liaison may settle it from your standing rules unless the stage is required.',
        reviewer: 'Passes when a check session that is not an author records PASS.',
        orchestrator:
          'Passes when the orchestrator asks to advance. Use for low-stakes stages only.'
      }[stage.gate.kind] || ''
    children.push(el('p', { className: 'pi-note', text }))
  }
  return el('div', { className: 'pi-tab' }, children)
}
function piSideEditor(view, title, side, patchSide, opts = {}) {
  const { el, disabled } = view
  const current = side || peEmptyRoundSide()
  const children = [
    el('h5', { className: 'pi-side-title', text: title }),
    piCastFor(
      view,
      current.cast,
      (cast, rerender) => patchSide({ ...current, cast }, rerender),
      `${title} cast`
    ),
    piSkillField(view, `${title} skill`, `${title} skill`, current.skill, (skill, rerender) =>
      patchSide({ ...current, skill }, rerender)
    ),
    piField(
      el,
      `${title} prompt`,
      piText(el, {
        area: true,
        rows: 3,
        label: `${title} prompt`,
        ariaLabel: `${title} prompt`,
        disabled,
        value: current.prompt || '',
        placeholder: 'Instructions for this role\u2026',
        onValue: (v, rerender) =>
          patchSide({ ...current, prompt: v.length > 0 ? v : null }, rerender)
      })
    )
  ]
  if (opts.continueSession !== undefined) {
    children.push(
      piCheck(el, {
        label: 'Continue previous fix session',
        description: 'Reuse the prior fix session when it uses the same agent.',
        checked: Boolean(opts.continueSession),
        disabled,
        onValue: (v) => patchSide({ ...current, continueSession: v })
      })
    )
  }
  return el('div', { className: 'pi-side' }, children)
}

function piRoundsTab(view) {
  const { el, stage, disabled, issues } = view
  const children = [
    piIssuesBox(
      el,
      issues.filter((i) => i.tab === 'rounds')
    )
  ]
  const setRounds = (rounds, rerender = true) => view.onChange({ ...stage, rounds }, rerender)
  children.push(
    piCheck(el, {
      label: 'Run in rounds',
      description: 'Repeat check-then-fix pairs or single-agent iterations up to the cap.',
      checked: Boolean(stage.rounds),
      disabled,
      onValue: (on) => {
        if (!on) {
          setRounds(null)
        } else {
          setRounds({
            mode: 'check-then-fix',
            max: 3,
            stopOnNoProgress: true,
            check: {
              cast: { primary: { kind: 'rule', rule: 'different-family' }, fallbacks: [] },
              skill: stage.skill,
              prompt: stage.prompt
            },
            fix: { ...peEmptyRoundSide(), continueSession: true }
          })
        }
      }
    })
  )
  if (stage.rounds) {
    const rounds = stage.rounds
    const setMode = (mode) => {
      if (rounds.mode === mode) {
        return
      }
      if (mode === 'single-agent') {
        setRounds({
          mode,
          max: rounds.max,
          stopOnNoProgress: rounds.stopOnNoProgress,
          agent: rounds.agent ||
            rounds.check || { cast: stage.cast, skill: stage.skill, prompt: stage.prompt }
        })
      } else {
        setRounds({
          mode,
          max: rounds.max,
          stopOnNoProgress: rounds.stopOnNoProgress,
          check: rounds.check ||
            rounds.agent || {
              cast: { primary: { kind: 'rule', rule: 'different-family' }, fallbacks: [] },
              skill: stage.skill,
              prompt: stage.prompt
            },
          fix: rounds.fix || { ...peEmptyRoundSide(), continueSession: true }
        })
      }
    }
    children.push(
      piSelect(el, {
        label: 'Round mode',
        ariaLabel: 'Round mode',
        disabled,
        value: rounds.mode,
        options: [
          { value: 'check-then-fix', label: 'Check then fix' },
          { value: 'single-agent', label: 'Single agent' }
        ],
        onValue: setMode
      })
    )
    children.push(
      piNumber(el, {
        label: 'Max rounds',
        ariaLabel: 'Max rounds',
        disabled,
        value: rounds.max,
        hint: 'Round cap (1-10).',
        onValue: (v, rerender) => setRounds({ ...rounds, max: v }, rerender)
      })
    )
    children.push(
      piCheck(el, {
        label: 'Stop on no progress',
        description: 'End rounds early when a round changes nothing or repeats the same findings.',
        checked: Boolean(rounds.stopOnNoProgress),
        disabled,
        onValue: (v) => setRounds({ ...rounds, stopOnNoProgress: v })
      })
    )
    if (rounds.mode === 'check-then-fix') {
      children.push(
        piSideEditor(view, 'Check', rounds.check, (side, rerender) =>
          setRounds({ ...rounds, check: side }, rerender)
        )
      )
      children.push(
        piSideEditor(view, 'Fix', rounds.fix, (side, rerender) => {
          const prev = (rounds.fix || {}).continueSession
          setRounds({ ...rounds, fix: { ...side, continueSession: prev } }, rerender)
        })
      )
      // Continue-session lives on the fix side itself so a side edit never drops it.
      const fixSide = children.at(-1)
      fixSide.appendChild(
        piCheck(el, {
          label: 'Continue previous fix session',
          description: 'Reuse the prior fix session when it uses the same agent.',
          checked: Boolean(rounds.fix && rounds.fix.continueSession),
          disabled,
          onValue: (v) =>
            setRounds({
              ...rounds,
              fix: { ...(rounds.fix || peEmptyRoundSide()), continueSession: v }
            })
        })
      )
    } else {
      children.push(
        piSideEditor(view, 'Agent', rounds.agent, (side, rerender) =>
          setRounds({ ...rounds, agent: side }, rerender)
        )
      )
    }
  }
  return el('div', { className: 'pi-tab' }, children)
}

function piIoTab(view) {
  const { el, stage, earlierStages, disabled, issues } = view
  const edit = (patch, rerender = true) => view.onChange({ ...stage, ...patch }, rerender)
  const available = []
  for (const earlier of earlierStages || []) {
    for (const out of earlier.outputs || []) {
      if (String(out.key || '').trim()) {
        available.push({ stageId: earlier.id, stageName: earlier.name, output: out.key })
      }
    }
  }
  const toggle = (stageId, output) => {
    const exists = (stage.inputs || []).some((e) => e.stageId === stageId && e.output === output)
    edit({
      inputs: exists
        ? stage.inputs.filter((e) => !(e.stageId === stageId && e.output === output))
        : [...stage.inputs, { stageId, output }]
    })
  }
  const inputChips = []
  if (available.length === 0 && (stage.inputs || []).length === 0) {
    inputChips.push(
      el('p', { className: 'pi-field-hint', text: 'No earlier stages declare named outputs yet.' })
    )
  }
  for (const item of available) {
    const selected = (stage.inputs || []).some(
      (e) => e.stageId === item.stageId && e.output === item.output
    )
    inputChips.push(
      piButton(
        el,
        {
          className: 'pi-chip',
          'aria-pressed': selected ? 'true' : 'false',
          disabled,
          onClick: () => toggle(item.stageId, item.output)
        },
        `${item.stageId}.${item.output}`
      )
    )
  }
  for (const stale of stage.inputs || []) {
    if (available.some((a) => a.stageId === stale.stageId && a.output === stale.output)) {
      continue
    }
    inputChips.push(
      el('span', { className: 'pi-chip pi-chip-stale' }, [
        itemText(el, `${stale.stageId}.${stale.output}`),
        piButton(
          el,
          {
            'aria-label': `Remove ${stale.stageId}.${stale.output}`,
            disabled,
            onClick: () => toggle(stale.stageId, stale.output)
          },
          '\u00d7'
        )
      ])
    )
  }
  const outputRows =
    (stage.outputs || []).length === 0
      ? [
          el('p', {
            className: 'pi-field-hint',
            text: 'No required files besides the handoff note.'
          })
        ]
      : stage.outputs.map((out, idx) =>
          el('div', { className: 'pi-output-row' }, [
            piText(el, {
              label: 'key',
              ariaLabel: `Output ${idx + 1} key`,
              disabled,
              value: out.key,
              placeholder: 'key',
              onValue: (v, rerender) => {
                const next = [...stage.outputs]
                next[idx] = { ...out, key: v }
                edit({ outputs: next }, rerender)
              }
            }),
            piText(el, {
              label: 'path',
              ariaLabel: `Output ${idx + 1} path`,
              disabled,
              value: out.path,
              placeholder: 'logic.md',
              className: 'pi-grow',
              onValue: (v, rerender) => {
                const next = [...stage.outputs]
                next[idx] = { ...out, path: v }
                edit({ outputs: next }, rerender)
              }
            }),
            piButton(
              el,
              {
                'aria-label': `Remove output ${idx + 1}`,
                disabled,
                onClick: () => edit({ outputs: stage.outputs.filter((_, i) => i !== idx) })
              },
              '\u00d7'
            )
          ])
        )
  return el('div', { className: 'pi-tab' }, [
    piIssuesBox(
      el,
      issues.filter((i) => i.tab === 'io')
    ),
    el('div', {}, [
      el('span', { className: 'pi-field-label', text: 'Inputs from earlier stages' }),
      el('div', { className: 'pi-chips' }, inputChips)
    ]),
    el('div', {}, [
      el('div', { className: 'pi-row-head' }, [
        el('span', { className: 'pi-field-label', text: 'Declared outputs' }),
        piButton(
          el,
          { disabled, onClick: () => edit({ outputs: [...stage.outputs, { key: '', path: '' }] }) },
          '+ Add output'
        )
      ]),
      ...outputRows
    ])
  ])
}

function itemText(el, text) {
  return el('span', { text })
}
function piWithHandoff(obj, handoff) {
  const next = { ...obj }
  if (handoff === undefined) {
    delete next.handoff
  } else {
    next.handoff = handoff
  }
  return next
}

function piHandoffSides(stage) {
  const sides = [
    {
      label: stage.name ? `${stage.name}: stage` : 'Stage',
      read: (s) => s.handoff,
      write: (s, handoff) => piWithHandoff(s, handoff)
    }
  ]
  if (stage.rounds && stage.rounds.mode === 'single-agent') {
    sides.push({
      label: 'Agent',
      read: (s) => s.rounds.agent && s.rounds.agent.handoff,
      write: (s, handoff) => ({
        ...s,
        rounds: { ...s.rounds, agent: piWithHandoff(s.rounds.agent, handoff) }
      })
    })
  } else if (stage.rounds && stage.rounds.mode === 'check-then-fix') {
    sides.push({
      label: 'Check',
      read: (s) => s.rounds.check && s.rounds.check.handoff,
      write: (s, handoff) => ({
        ...s,
        rounds: { ...s.rounds, check: piWithHandoff(s.rounds.check, handoff) }
      })
    })
    sides.push({
      label: 'Fix',
      read: (s) => s.rounds.fix && s.rounds.fix.handoff,
      write: (s, handoff) => ({
        ...s,
        rounds: { ...s.rounds, fix: piWithHandoff(s.rounds.fix, handoff) }
      })
    })
  }
  return sides
}

function piHandoffTab(view) {
  const { el, stage, disabled } = view
  const children = []
  for (const side of piHandoffSides(stage)) {
    const own = side.read(stage)
    const resources = (own && own.resources) || []
    const options = [
      { value: '', label: 'Not set' },
      ...PE_HANDOFF_POLICIES.map((p) => ({ value: p, label: p }))
    ]
    children.push(
      el('div', { className: 'pi-side' }, [
        piSelect(el, {
          label: `${side.label} handoff policy`,
          ariaLabel: `${side.label} handoff policy`,
          disabled,
          value: own ? own.policy : '',
          options,
          onValue: (policy) => {
            if (!policy) {
              const cleared = { ...stage }
              view.onChange(side.write(cleared, undefined), true)
            } else {
              view.onChange(
                side.write(stage, {
                  ...own,
                  policy,
                  ...(resources.length > 0 ? { resources } : {})
                }),
                true
              )
            }
          }
        }),
        resources.length > 0
          ? el('p', {
              className: 'pi-field-hint',
              text: `${resources.length} exact ${resources.length === 1 ? 'copy' : 'copies'} kept with this policy: ${resources.map((r) => `${r.provider}/${r.id}`).join(', ')}`
            })
          : el('p', {
              className: 'pi-field-hint',
              text: 'Exact copies for new sessions are chosen in "What new agent sessions inherit" below the canvas; changing the policy here keeps them.'
            })
      ])
    )
  }
  children.push(
    piField(
      el,
      'Handoff template',
      piText(el, {
        area: true,
        rows: 5,
        label: 'Handoff template',
        ariaLabel: 'Handoff template',
        disabled,
        value: stage.handoffTemplate || '',
        placeholder: 'e.g. Summary of changes, open questions, what to watch.',
        onValue: (v, rerender) =>
          view.onChange({ ...stage, handoffTemplate: v.length > 0 ? v : null }, rerender)
      })
    )
  )
  children.push(
    piCheck(el, {
      label: 'Require handoff approval',
      description: 'Ask for your approval of the handoff note before the next stage opens.',
      checked: Boolean(stage.handoffApproval),
      disabled,
      onValue: (v) => view.onChange({ ...stage, handoffApproval: v })
    })
  )
  return el('div', { className: 'pi-tab' }, children)
}

function piSkipTab(view) {
  const { el, stage, disabled } = view
  const edit = (patch) => view.onChange({ ...stage, ...patch })
  const rows = (stage.skipConditions || []).map((cond, idx) => {
    const setCond = (next) => {
      const all = [...stage.skipConditions]
      all[idx] = next
      edit({ skipConditions: all })
    }
    const valueControl =
      cond.kind === 'diff-lines-lt'
        ? piNumber(el, {
            label: 'lines',
            ariaLabel: `Skip condition ${idx + 1} lines`,
            disabled,
            value: cond.lines,
            onValue: (v) => setCond({ kind: 'diff-lines-lt', lines: v })
          })
        : cond.kind === 'changed-files-match'
          ? piField(
              el,
              'glob',
              piText(el, {
                label: 'glob',
                ariaLabel: `Skip condition ${idx + 1} glob`,
                disabled,
                value: cond.glob,
                placeholder: '**/*.md',
                onValue: (v) => setCond({ kind: 'changed-files-match', glob: v })
              })
            )
          : cond.kind === 'workspace-kind'
            ? el('span', { className: 'pi-field-hint', text: 'folder' })
            : piField(
                el,
                'command',
                piText(el, {
                  label: 'command',
                  ariaLabel: `Skip condition ${idx + 1} command`,
                  disabled,
                  value: cond.command,
                  placeholder: 'git diff --quiet',
                  onValue: (v) => setCond({ kind: 'shell', command: v })
                })
              )
    return el('div', { className: 'pi-output-row' }, [
      piSelect(el, {
        label: 'kind',
        ariaLabel: `Skip condition ${idx + 1} kind`,
        disabled,
        value: cond.kind,
        options: PE_SKIP_KINDS,
        onValue: (kind) => {
          if (kind === 'diff-lines-lt') {
            setCond({ kind, lines: 20 })
          } else if (kind === 'changed-files-match') {
            setCond({ kind, glob: '**/*.md' })
          } else if (kind === 'workspace-kind') {
            setCond({ kind, value: 'folder' })
          } else {
            setCond({ kind, command: '' })
          }
        }
      }),
      valueControl,
      piButton(
        el,
        {
          'aria-label': `Remove skip condition ${idx + 1}`,
          disabled,
          onClick: () => edit({ skipConditions: stage.skipConditions.filter((_, i) => i !== idx) })
        },
        '\u00d7'
      )
    ])
  })
  return el('div', { className: 'pi-tab' }, [
    el('div', { className: 'pi-row-head' }, [
      el('span', { className: 'pi-field-label', text: 'Skip conditions' }),
      piButton(
        el,
        {
          disabled,
          onClick: () =>
            edit({
              skipConditions: [...stage.skipConditions, { kind: 'diff-lines-lt', lines: 20 }]
            })
        },
        '+ Add condition'
      )
    ]),
    (stage.skipConditions || []).length === 0
      ? el('p', {
          className: 'pi-field-hint',
          text: 'No automatic skip conditions. The orchestrator can still request a skip as a decision.'
        })
      : el('div', {}, rows),
    piCheck(el, {
      label: 'Required stage',
      description: 'Only you can skip this stage or pass it without its gate.',
      checked: Boolean(stage.required),
      disabled,
      onValue: (v) => edit({ required: v })
    })
  ])
}

function piLimitsTab(view) {
  const { el, stage, disabled, issues } = view
  const specs = [
    [
      'softMinutes',
      'Soft limit (minutes)',
      'When Quirky tells the orchestrator a session is running long.'
    ],
    [
      'hardMinutes',
      'Hard limit (minutes)',
      'When Quirky interrupts the turn and asks you (must exceed soft limit).'
    ],
    [
      'idleMinutes',
      'Idle limit (minutes)',
      'Minutes of inactivity while working before notifying the orchestrator.'
    ],
    [
      'noProgressMinutes',
      'No-progress window (minutes)',
      'Minutes without a file change on editing roles.'
    ],
    ['relaunches', 'Relaunches', 'Automatic session relaunches after crash or stall (0-10).']
  ]
  return el('div', { className: 'pi-tab' }, [
    piIssuesBox(
      el,
      issues.filter((i) => i.tab === 'limits')
    ),
    ...specs.map(([key, label, hint]) =>
      piNumber(el, {
        label,
        ariaLabel: label,
        disabled,
        value: stage.limits[key],
        hint,
        onValue: (v, rerender) =>
          view.onChange({ ...stage, limits: { ...stage.limits, [key]: v } }, rerender)
      })
    )
  ])
}
export const PI_TABS = [
  { id: 'instructions', label: 'Instructions' },
  { id: 'gate', label: 'Gate' },
  { id: 'rounds', label: 'Rounds' },
  { id: 'io', label: 'Inputs & outputs' },
  { id: 'handoff', label: 'Handoff' },
  { id: 'skip', label: 'Skip' },
  { id: 'limits', label: 'Limits' }
]

/** The stage popover as a docked panel under the canvas: name/id, stage tools, seven tabs. */
export function renderStageInspector(view) {
  const { el, stage, stageIndex, totalStages, issues, activeTab, disabled } = view
  if (!stage) {
    return null
  }
  const byTab = new Map()
  for (const issue of issues || []) {
    const list = byTab.get(issue.tab) || []
    list.push(issue)
    byTab.set(issue.tab, list)
  }
  const tabs = el(
    'div',
    { className: 'pi-tabs', role: 'tablist', 'aria-label': 'Stage settings sections' },
    PI_TABS.map((tab) => {
      const hasError = (byTab.get(tab.id) || []).length > 0
      return el('button', {
        type: 'button',
        role: 'tab',
        text: tab.label,
        'aria-selected': activeTab === tab.id ? 'true' : 'false',
        'data-error': hasError ? 'true' : undefined,
        'aria-label': hasError ? `${tab.label} has an error` : undefined,
        onClick: () => view.onTabChange(tab.id)
      })
    })
  )
  const nameInput = piText(el, {
    label: 'Stage name',
    ariaLabel: 'Stage name',
    disabled,
    value: stage.name,
    className: 'pi-name',
    onValue: (v, rerender) => view.onChange({ ...stage, name: v }, rerender)
  })
  const idInput = piText(el, {
    label: 'Stage id',
    ariaLabel: 'Stage id',
    disabled,
    value: stage.id,
    className: 'pi-id',
    onValue: (v, rerender) => view.onChange({ ...stage, id: v.trim() }, rerender)
  })
  const tools = el('div', { className: 'pi-tools' }, [
    piButton(
      el,
      {
        'aria-label': 'Move stage earlier',
        disabled: disabled || stageIndex === 0 || undefined,
        onClick: () => view.onMove(-1)
      },
      '\u2190'
    ),
    piButton(
      el,
      {
        'aria-label': 'Move stage later',
        disabled: disabled || stageIndex >= totalStages - 1 || undefined,
        onClick: () => view.onMove(1)
      },
      '\u2192'
    ),
    piButton(
      el,
      { 'aria-label': 'Duplicate stage', disabled, onClick: view.onDuplicate },
      'Duplicate'
    ),
    piButton(
      el,
      {
        'aria-label': 'Delete stage',
        className: 'destructive-action',
        disabled: disabled || totalStages === 1 || undefined,
        onClick: view.onDelete
      },
      'Delete'
    ),
    piButton(el, { 'aria-label': 'Close', onClick: view.onClose }, '\u00d7')
  ])
  const content =
    activeTab === 'gate'
      ? piGateTab(view)
      : activeTab === 'rounds'
        ? piRoundsTab(view)
        : activeTab === 'io'
          ? piIoTab(view)
          : activeTab === 'handoff'
            ? piHandoffTab(view)
            : activeTab === 'skip'
              ? piSkipTab(view)
              : activeTab === 'limits'
                ? piLimitsTab(view)
                : piInstructionsTab(view)
  return el('section', { className: 'stage-inspector', 'aria-label': 'Stage settings' }, [
    el('div', { className: 'pi-head' }, [
      el('span', { className: 'pi-step', text: String(stageIndex + 1) }),
      nameInput,
      idInput,
      tools
    ]),
    tabs,
    content
  ])
}
