import {
  peCastShortLabel,
  peEmptyRoundSide,
  peGateShortLabel,
  peRetryLabel,
  peSkipLabel
} from './pipeline-editor-model.js'
// Horizontal pipeline canvas: Brief, one panel per stage with its work node and gate
// diamond, then Done. Real buttons throughout so it works with touch and keyboard and
// scrolls sideways on a phone instead of needing pan/zoom geometry.

let pcZoom = 1
function pcClampZoom(next) {
  return Math.min(1.75, Math.max(0.6, Math.round(next * 20) / 20))
}

function pcButton(el, attrs, children) {
  return el('button', { type: 'button', ...attrs }, children)
}

function pcWorkNode(view, stage, kind, topLabel, bottomLabel, tab) {
  const { el, disabled, onSelectStage } = view
  return pcButton(
    el,
    {
      className: `pipeline-node pipeline-node-${kind}`,
      'aria-label': `${stage.name} ${kind} node`,
      disabled: disabled || undefined,
      onClick: () => onSelectStage(stage.id, tab)
    },
    [
      el('span', { className: 'pipeline-node-top', text: topLabel }),
      el('span', { className: 'pipeline-node-bottom', text: bottomLabel })
    ]
  )
}

/** Renders the canvas plus its toolbar and legend. `view.issuesByStage` maps stageId to issues. */
export function renderPipelineCanvas(view) {
  const {
    el,
    stages,
    selectedStageId,
    issuesByStage,
    busy,
    disabled,
    onAddStage,
    onMoveStage,
    onRemoveStage
  } = view
  const selectedIndex = stages.findIndex((s) => s.id === selectedStageId)
  const toolbar = [
    pcButton(
      el,
      {
        className: 'pipeline-toolbar-btn',
        text: '+ Stage',
        'aria-label': 'Add stage',
        disabled: disabled || busy || undefined,
        onClick: onAddStage
      },
      undefined
    )
  ]
  if (selectedStageId) {
    toolbar.push(
      el('span', { className: 'pipeline-selected-tools' }, [
        pcButton(
          el,
          {
            'aria-label': 'Move stage earlier',
            text: '\u2190',
            disabled: disabled || busy || selectedIndex === 0 || undefined,
            onClick: () => onMoveStage(-1)
          },
          undefined
        ),
        pcButton(
          el,
          {
            'aria-label': 'Move stage later',
            text: '\u2192',
            disabled:
              disabled ||
              busy ||
              stages.length === 0 ||
              selectedIndex >= stages.length - 1 ||
              undefined,
            onClick: () => onMoveStage(1)
          },
          undefined
        ),
        pcButton(
          el,
          {
            'aria-label': 'Remove selected stage',
            className: 'destructive-action',
            text: 'Remove stage',
            disabled: disabled || busy || stages.length === 1 || undefined,
            onClick: onRemoveStage
          },
          undefined
        )
      ])
    )
  }
  const legend = el('div', { className: 'pipeline-legend', 'aria-label': 'Canvas legend' }, [
    el('span', {}, [el('i', { className: 'legend-swatch legend-work' }), 'Work']),
    el('span', {}, [el('i', { className: 'legend-swatch legend-check' }), 'Check']),
    el('span', {}, [el('i', { className: 'legend-swatch legend-fix' }), 'Fix']),
    el('span', {}, [el('i', { className: 'legend-diamond legend-evidence' }), 'Evidence']),
    el('span', {}, [el('i', { className: 'legend-diamond legend-approval' }), 'You']),
    el('span', {}, [el('i', { className: 'legend-diamond legend-reviewer' }), 'Reviewer']),
    el('span', {}, [el('i', { className: 'legend-diamond legend-orchestrator' }), 'Orchestrator'])
  ])

  const flow = [el('span', { className: 'pipeline-pill', text: 'Brief' })]
  stages.forEach((stage, index) => {
    flow.push(el('span', { className: 'pipeline-arrow', 'aria-hidden': 'true', text: '\u2192' }))
    flow.push(
      pcStagePanel(view, stage, index, issuesByStage ? issuesByStage.get(stage.id) || [] : [])
    )
  })
  flow.push(el('span', { className: 'pipeline-arrow', 'aria-hidden': 'true', text: '\u2192' }))
  flow.push(el('span', { className: 'pipeline-pill', text: 'Done' }))

  const flowEl = el(
    'div',
    {
      className: 'pipeline-flow',
      role: 'group',
      tabindex: '0',
      'aria-label':
        'Pipeline stages from left to right; each gate is a diamond with Yes and No exits. Arrow keys scroll, plus and minus zoom.',
      style: pcZoom === 1 ? undefined : `zoom:${pcZoom}`
    },
    flow
  )
  const zoomLabel = el('span', {
    className: 'pipeline-zoom-label',
    text: `${Math.round(pcZoom * 100)}%`
  })
  const setZoom = (next) => {
    pcZoom = pcClampZoom(next)
    flowEl.style.zoom = String(pcZoom)
    zoomLabel.textContent = `${Math.round(pcZoom * 100)}%`
  }
  flowEl.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') {
      flowEl.scrollBy({ left: 160 })
      event.preventDefault()
    } else if (event.key === 'ArrowLeft') {
      flowEl.scrollBy({ left: -160 })
      event.preventDefault()
    } else if (event.key === '+' || event.key === '=') {
      setZoom(pcZoom + 0.1)
      event.preventDefault()
    } else if (event.key === '-') {
      setZoom(pcZoom - 0.1)
      event.preventDefault()
    } else if (event.key === '0' || event.key === 'Home') {
      setZoom(1)
      flowEl.scrollTo({ left: 0 })
      event.preventDefault()
    }
  })
  flowEl.addEventListener(
    'wheel',
    (event) => {
      if (event.ctrlKey) {
        event.preventDefault()
        setZoom(pcZoom + (0 > event.deltaY ? 0.1 : -0.1))
      }
    },
    { passive: false }
  )
  const zoomTools = el('span', { className: 'pipeline-selected-tools pipeline-zoom-tools' }, [
    pcButton(
      el,
      { 'aria-label': 'Zoom out', text: '\u2212', onClick: () => setZoom(pcZoom - 0.1) },
      undefined
    ),
    zoomLabel,
    pcButton(
      el,
      { 'aria-label': 'Zoom in', text: '+', onClick: () => setZoom(pcZoom + 0.1) },
      undefined
    ),
    pcButton(
      el,
      {
        'aria-label': 'Reset zoom',
        text: 'Reset',
        onClick: () => {
          setZoom(1)
          flowEl.scrollTo({ left: 0 })
        }
      },
      undefined
    )
  ])
  return el('div', { className: 'pipeline-canvas' }, [
    el('div', { className: 'pipeline-canvas-toolbar' }, [...toolbar, zoomTools, legend]),
    flowEl,
    el('p', {
      className: 'pipeline-hint',
      text: 'Scroll sideways, use arrow keys on the canvas, or Ctrl+scroll to zoom. Click a stage, gate, or skip path to edit it.'
    })
  ])
}

export function refreshCanvasStage(view, index, stage, issues) {
  const current = view.canvas.querySelectorAll('.pipeline-stage-slot')[index]
  current.replaceWith(pcStagePanel({ ...view, selectedStageId: stage.id }, stage, index, issues))
}

function pcStagePanel(view, stage, index, issues) {
  const { el, selectedStageId, disabled, onSelectStage } = view
  const rounds = stage.rounds
  let work
  if (rounds && rounds.mode === 'check-then-fix') {
    const check = rounds.check || peEmptyRoundSide()
    const fix = rounds.fix || peEmptyRoundSide()
    work = el('div', { className: 'pipeline-nodes' }, [
      pcButton(
        el,
        {
          className: 'pipeline-rounds-pill',
          'aria-label': `${stage.name} rounds ×${rounds.max}`,
          disabled: disabled || undefined,
          onClick: () => onSelectStage(stage.id, 'rounds')
        },
        [
          el('span', {
            text: `×${rounds.max}${rounds.stopOnNoProgress ? ' \u00b7 stop on no progress' : ''}`
          })
        ]
      ),
      pcWorkNode(
        view,
        stage,
        'check',
        peCastShortLabel(check.cast || null),
        check.skill ? `Check · ${check.skill}` : 'Check',
        'rounds'
      ),
      el('span', { className: 'pipeline-arrow', 'aria-hidden': 'true', text: '\u2192' }),
      pcWorkNode(
        view,
        stage,
        'fix',
        peCastShortLabel(fix.cast || null),
        fix.continueSession ? 'Fix \u00b7 continues' : 'Fix',
        'rounds'
      )
    ])
  } else if (rounds && rounds.mode === 'single-agent') {
    const agent = rounds.agent || peEmptyRoundSide()
    work = el('div', { className: 'pipeline-nodes' }, [
      pcButton(
        el,
        {
          className: 'pipeline-rounds-pill',
          'aria-label': `${stage.name} rounds ×${rounds.max}`,
          disabled: disabled || undefined,
          onClick: () => onSelectStage(stage.id, 'rounds')
        },
        [el('span', { text: `×${rounds.max}` })]
      ),
      pcWorkNode(
        view,
        stage,
        'single-agent',
        peCastShortLabel(agent.cast || null),
        agent.skill || stage.name,
        'rounds'
      )
    ])
  } else {
    work = pcWorkNode(
      view,
      stage,
      'work',
      stage.interactive ? 'INTERACTIVE' : peCastShortLabel(stage.cast || null),
      stage.skill || stage.name,
      'instructions'
    )
  }
  const errorBadge =
    issues.length > 0
      ? el('span', {
          className: 'pipeline-error-badge',
          text: issues.length + (issues.length === 1 ? ' error' : ' errors')
        })
      : null
  const skipText =
    (stage.skipConditions || []).length > 0
      ? `skip if ${stage.skipConditions.map(peSkipLabel).join(' or ')}`
      : null
  const children = []
  if (skipText) {
    children.push(
      pcButton(
        el,
        {
          className: 'pipeline-skip-path',
          'aria-label': `${stage.name} skip condition: ${skipText}`,
          disabled: disabled || undefined,
          onClick: () => onSelectStage(stage.id, 'skip')
        },
        [el('span', { text: skipText })]
      )
    )
  }
  children.push(
    el(
      'div',
      {
        className: 'pipeline-stage-panel',
        'data-stage-id': stage.id,
        'data-selected': stage.id === selectedStageId ? 'true' : 'false',
        'data-invalid': issues.length > 0 ? 'true' : 'false',
        onClick: (event) => {
          if (!disabled && event.target === event.currentTarget) {
            onSelectStage(stage.id, 'instructions')
          }
        }
      },
      [
        pcButton(
          el,
          {
            className: 'pipeline-stage-title',
            disabled: disabled || undefined,
            'aria-label': `${index + 1} · ${stage.name || stage.id}${issues.length > 0 ? `, ${issues.length} errors` : ''}`,
            onClick: () => onSelectStage(stage.id, 'instructions')
          },
          [
            el('span', { text: `${index + 1} · ${stage.name || stage.id}` }),
            el('span', {
              className: 'pipeline-stage-kind',
              text: stage.required ? 'required' : 'optional'
            })
          ]
        ),
        work,
        errorBadge
      ]
    ),
    el('span', { className: 'pipeline-arrow', 'aria-hidden': 'true', text: '\u2192' }),
    pcButton(
      el,
      {
        className: `pipeline-gate pipeline-gate-${stage.gate.kind}`,
        'data-gate-stage-id': stage.id,
        'aria-label': `${stage.name} gate: ${peGateShortLabel(stage.gate)}`,
        disabled: disabled || undefined,
        onClick: () => onSelectStage(stage.id, 'gate')
      },
      [el('span', { text: peGateShortLabel(stage.gate) })]
    ),
    el('span', { className: 'pipeline-exit-labels', 'aria-hidden': 'true' }, [
      el('span', { text: stage.handoffApproval ? 'Yes \u00b7 handoff approval' : 'Yes' }),
      el('span', { className: 'pipeline-retry', text: peRetryLabel(stage) })
    ])
  )
  return el('div', { className: 'pipeline-stage-slot' }, children)
}
