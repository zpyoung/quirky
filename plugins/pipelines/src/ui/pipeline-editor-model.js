// Pure helpers for the visual pipeline editor: defaults, stage factories and the same
// validation the saved definition gets on the host, so the canvas can refuse a save
// the host would reject. No DOM here; the views stay thin.

export const PE_LIMITS_DEFAULT = {
  softMinutes: 30,
  hardMinutes: 60,
  idleMinutes: 10,
  noProgressMinutes: 20,
  relaunches: 2
}

export const PE_PIPELINE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/

export const PE_CAST_RULES = [
  { value: 'different-family', label: 'Different model family from every author' },
  { value: 'cheap-tier', label: 'Cheap tier' },
  { value: 'strong-tier', label: 'Strong tier' },
  { value: 'any', label: 'Any enabled agent' }
]

export const PE_EFFORTS = ['low', 'medium', 'high', 'xhigh']

export const PE_GATE_KINDS = [
  { value: 'evidence', label: 'Evidence check' },
  { value: 'approval', label: 'Your approval' },
  { value: 'reviewer', label: 'Reviewer verdict' },
  { value: 'orchestrator', label: "Orchestrator's word" }
]

export const PE_EVIDENCE_CHECKS = [
  { value: 'test-fails-now', label: 'Test fails now' },
  { value: 'fails-at-base-passes-now', label: 'Fails at base, passes now' },
  { value: 'tests-pass', label: 'Tests pass' },
  { value: 'draft-pr-open', label: 'Draft PR open' },
  { value: 'shell', label: 'Custom shell command' }
]

export const PE_SKIP_KINDS = [
  { value: 'diff-lines-lt', label: 'Diff lines under' },
  { value: 'changed-files-match', label: 'Changed files match glob' },
  { value: 'workspace-kind', label: 'Workspace kind is folder' },
  { value: 'shell', label: 'Shell command exits 0' }
]

export const PE_HANDOFF_POLICIES = ['continue', 'handoff', 'evidence-only', 'clean', 'adaptive']

// Mirrors the host's issue kinds; unknown saved values still render as removable chips.
export const PE_ISSUE_KINDS = ['bug', 'task', 'test_gap', 'idea']

export function peClone(value) {
  if (value === null || value === undefined) {
    return value
  }
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value))
}

export function peIsValidPipelineId(id) {
  return typeof id === 'string' && PE_PIPELINE_ID.test(id)
}

export function peSlugifyPipelineId(name) {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

export function peUniqueStageId(base, stages) {
  const used = new Set((stages || []).map((s) => s.id))
  const wanted = String(base || 'stage').trim() || 'stage'
  if (!used.has(wanted)) {
    return wanted
  }
  let suffix = 2
  while (used.has(`${wanted}-${suffix}`)) {
    suffix += 1
  }
  return `${wanted}-${suffix}`
}

export function peCreateEmptyStage(existing) {
  let index = (existing?.length || 0) + 1
  const used = new Set((existing || []).map((s) => s.id))
  let candidate = `stage-${index}`
  while (used.has(candidate)) {
    index += 1
    candidate = `stage-${index}`
  }
  return {
    id: candidate,
    name: `Stage ${index}`,
    skill: null,
    prompt: 'Describe what this stage should do.',
    interactive: false,
    cast: null,
    continueSession: false,
    gate: { kind: 'orchestrator' },
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: { ...PE_LIMITS_DEFAULT }
  }
}

/** Fills the defaults the host schema applies, keeping every other field (referee, recheck, handoff) as saved. */
export function peNormalizeStage(stage) {
  const s = stage || {}
  return {
    ...s,
    id: typeof s.id === 'string' ? s.id : '',
    name: typeof s.name === 'string' ? s.name : '',
    skill: s.skill ?? null,
    prompt: s.prompt ?? null,
    interactive: Boolean(s.interactive),
    cast: s.cast ?? null,
    continueSession: Boolean(s.continueSession),
    gate: s.gate || { kind: 'orchestrator' },
    rounds: s.rounds ?? null,
    inputs: Array.isArray(s.inputs) ? s.inputs : [],
    outputs: Array.isArray(s.outputs) ? s.outputs : [],
    handoffTemplate: s.handoffTemplate ?? null,
    handoffApproval: Boolean(s.handoffApproval),
    skipConditions: Array.isArray(s.skipConditions) ? s.skipConditions : [],
    required: Boolean(s.required),
    limits: { ...PE_LIMITS_DEFAULT, ...s.limits }
  }
}

export function peNormalizeDefinition(definition) {
  if (!definition) {
    return null
  }
  return {
    ...definition,
    id: definition.id || '',
    name: definition.name || '',
    description: definition.description || '',
    defaultFor: Array.isArray(definition.defaultFor) ? [...definition.defaultFor] : [],
    stages: (definition.stages || []).map(peNormalizeStage)
  }
}

export function peEmptyRoundSide() {
  return { cast: null, skill: null, prompt: null }
}

function peHasInstructions(side) {
  return Boolean(side && (String(side.skill || '').trim() || String(side.prompt || '').trim()))
}

function peBindsMemberContent(gate) {
  if (!gate) {
    return false
  }
  if (gate.kind === 'reviewer') {
    return true
  }
  return (
    gate.kind === 'evidence' && gate.check !== 'test-fails-now' && gate.check !== 'draft-pr-open'
  )
}

/**
 * Mirrors validatePipelineDefinition on the host, plus the guards the save schema would
 * enforce (output key/path, skip values, numeric ranges) so Save is never enabled for a
 * definition the host would refuse. `others` optionally carries the rest of the library
 * for the one-default-per-kind rule.
 */
export function peValidateDefinition(definition, others = []) {
  const issues = []
  if (!definition) {
    return [
      { tab: 'meta', code: 'missing_definition', message: 'This pipeline has no readable form.' }
    ]
  }
  const push = (tab, field, code, message, stageId) =>
    issues.push({ tab, field, code, message, ...(stageId ? { stageId } : {}) })

  if (!peIsValidPipelineId(definition.id)) {
    push(
      'meta',
      'id',
      'invalid_id',
      `Pipeline id "${definition.id}" must be lowercase kebab/snake case.`
    )
  }
  if (!String(definition.name || '').trim()) {
    push('meta', 'name', 'empty_name', 'Pipeline name must not be empty.')
  }
  if (!definition.stages?.length) {
    push('meta', 'stages', 'empty_stages', 'A pipeline needs at least one stage.')
  }
  for (const kind of definition.defaultFor || []) {
    const owner = (others || []).find(
      (entry) =>
        entry && entry.id !== definition.id && (entry.definition?.defaultFor || []).includes(kind)
    )
    if (owner) {
      push(
        'meta',
        'defaultFor',
        'duplicate_default',
        `Default issue kind "${kind}" is claimed by multiple pipelines (${definition.id}, ${owner.id}).`
      )
    }
  }

  const seenIds = new Set()
  const outputsByStage = new Map()
  for (const rawStage of definition.stages || []) {
    const stage = peNormalizeStage(rawStage)
    const at = (tab, field, code, message) => push(tab, field, code, message, stage.id || undefined)
    if (!stage.id.trim()) {
      at('instructions', 'id', 'empty_stage_id', 'Stage id must not be empty.')
    }
    if (seenIds.has(stage.id)) {
      at('instructions', 'id', 'duplicate_stage_id', `Duplicate stage id "${stage.id}".`)
    } else {
      seenIds.add(stage.id)
    }
    if (!stage.name.trim()) {
      at('instructions', 'name', 'empty_name', 'Stage name must not be empty.')
    }

    if (!stage.rounds) {
      if (!peHasInstructions(stage)) {
        at(
          'instructions',
          'prompt',
          'missing_instructions',
          'Stage must specify a skill or prompt.'
        )
      }
    } else if (stage.rounds.mode === 'check-then-fix') {
      if (!peHasInstructions(stage.rounds.check) && !peHasInstructions(stage.rounds.fix)) {
        at(
          'rounds',
          'check',
          'missing_round_instructions',
          'check-then-fix rounds require instructions on check or fix.'
        )
      }
    } else if (!peHasInstructions(stage.rounds.agent)) {
      at(
        'rounds',
        'agent',
        'missing_round_instructions',
        'single-agent rounds require instructions on agent.'
      )
    }
    if (stage.rounds && peBadCount(stage.rounds.max, 1, 10)) {
      at('rounds', 'max', 'bad_rounds_max', 'Rounds max must be between 1 and 10.')
    }
    const gate = stage.gate || {}
    if (gate.kind === 'evidence') {
      if (gate.check === 'shell' && !String(gate.command || '').trim()) {
        at('gate', 'command', 'missing_gate_command', 'Evidence gate requires a non-empty command.')
      }
      if (gate.failedTestPattern) {
        try {
          new RegExp(gate.failedTestPattern)
        } catch (error) {
          at(
            'gate',
            'failedTestPattern',
            'invalid_failed_test_pattern',
            error instanceof Error ? error.message : 'Invalid regex'
          )
        }
      }
      if (peBadCount(gate.attempts, 1, 10)) {
        at('gate', 'attempts', 'bad_attempts', 'Attempts must be between 1 and 10.')
      }
      if (peBadCount(gate.timeoutSeconds, 1, 3600)) {
        at('gate', 'timeoutSeconds', 'bad_timeout', 'Timeout must be between 1 and 3600 seconds.')
      }
    }
    if (stage.recheck && (gate.kind !== 'evidence' || !peBindsMemberContent(gate))) {
      at(
        'gate',
        'recheck',
        'recheck_without_check',
        'recheck needs a check that reads the work: tests-pass, fails-at-base-passes-now or shell.'
      )
    } else if (stage.recheck && !stage.required) {
      at(
        'gate',
        'recheck',
        'recheck_not_required',
        'recheck needs required: true, because later stages rest only on required stages.'
      )
    }
    const lim = stage.limits || PE_LIMITS_DEFAULT
    if (!(lim.softMinutes >= 1) || !(lim.hardMinutes >= 1) || lim.softMinutes >= lim.hardMinutes) {
      at(
        'limits',
        'softMinutes',
        'invalid_limit_order',
        'limits.softMinutes must be strictly less than limits.hardMinutes.'
      )
    }
    if (peBadCount(lim.relaunches, 0, 10)) {
      at('limits', 'relaunches', 'bad_relaunches', 'Relaunches must be between 0 and 10.')
    }
    for (const inputRef of stage.inputs || []) {
      const prior = outputsByStage.get(inputRef.stageId)
      if (!prior || !prior.has(inputRef.output)) {
        at(
          'io',
          'inputs',
          'missing_stage_input',
          `Input "${inputRef.stageId}.${inputRef.output}" must reference an output of an earlier stage.`
        )
      }
    }
    const keys = new Set()
    for (const out of stage.outputs || []) {
      if (!String(out.key || '').trim() || !String(out.path || '').trim()) {
        at('io', 'outputs', 'empty_output', 'Each declared output needs a key and a path.')
      }
      if (keys.has(out.key)) {
        at('io', 'outputs', 'duplicate_output_key', `Duplicate output key "${out.key}".`)
      } else {
        keys.add(out.key)
      }
    }
    outputsByStage.set(stage.id, keys)
    for (const cond of stage.skipConditions || []) {
      if (cond.kind === 'diff-lines-lt' && peBadCount(cond.lines, 1, 100000)) {
        at('skip', 'lines', 'bad_skip_lines', 'Skip diff-lines must be a positive number.')
      }
      if (cond.kind === 'changed-files-match' && !String(cond.glob || '').trim()) {
        at('skip', 'glob', 'empty_skip_glob', 'Skip glob must not be empty.')
      }
      if (cond.kind === 'shell' && !String(cond.command || '').trim()) {
        at('skip', 'command', 'empty_skip_command', 'Skip shell command must not be empty.')
      }
    }
    if (stage.cast && Array.isArray(stage.cast.fallbacks) && stage.cast.fallbacks.length > 8) {
      at('instructions', 'cast', 'too_many_fallbacks', 'A stage cast allows at most 8 fallbacks.')
    }
    const castSides = [stage.cast]
    if (stage.rounds && stage.rounds.mode === 'check-then-fix') {
      castSides.push(
        stage.rounds.check && stage.rounds.check.cast,
        stage.rounds.fix && stage.rounds.fix.cast
      )
    } else if (stage.rounds && stage.rounds.mode === 'single-agent') {
      castSides.push(stage.rounds.agent && stage.rounds.agent.cast)
    }
    for (const cast of castSides) {
      if (!cast) {
        continue
      }
      for (const selector of [cast.primary, ...(cast.fallbacks || [])]) {
        if (selector && selector.kind === 'agent' && !String(selector.agent || '').trim()) {
          at('instructions', 'cast', 'empty_cast_agent', 'A cast agent must not be empty.')
        }
      }
    }
  }
  return issues
}

function peBadCount(value, min, max) {
  return !(Number.isInteger(value) && value >= min && max >= value)
}

export function peCastShortLabel(cast) {
  if (!cast) {
    return 'DEFAULT AGENT'
  }
  const suffix = cast.fallbacks && cast.fallbacks.length > 0 ? ` +${cast.fallbacks.length}` : ''
  if (cast.primary && cast.primary.kind === 'rule') {
    return `RULE: ${String(cast.primary.rule).toUpperCase()}${suffix}`
  }
  const modelPart = cast.primary && cast.primary.model ? ` ${cast.primary.model}` : ''
  return (
    String((cast.primary && cast.primary.agent) || '').toUpperCase() +
    modelPart.toUpperCase() +
    suffix
  )
}

export function peGateShortLabel(gate) {
  if (!gate) {
    return ''
  }
  if (gate.kind === 'evidence') {
    const labels = {
      'test-fails-now': 'Fails now?',
      'fails-at-base-passes-now': 'Fails at base?',
      'tests-pass': 'Tests pass?',
      'draft-pr-open': 'Draft PR open?',
      shell: 'Shell passes?'
    }
    return labels[gate.check] || 'Evidence?'
  }
  const labels = { approval: 'You approve?', reviewer: 'Verdict PASS?', orchestrator: 'Says done?' }
  return labels[gate.kind] || gate.kind
}

export function peSkipLabel(condition) {
  if (condition.kind === 'diff-lines-lt') {
    return `diff < ${condition.lines} lines`
  }
  if (condition.kind === 'changed-files-match') {
    return `only ${condition.glob}`
  }
  if (condition.kind === 'workspace-kind') {
    return 'folder workspace'
  }
  return 'shell exits 0'
}

export function peRetryLabel(stage) {
  if (stage.rounds) {
    return `No ×${stage.rounds.max}`
  }
  if (stage.gate && stage.gate.kind === 'evidence') {
    return `No ×${stage.gate.attempts}`
  }
  return 'No \u00b7 retry'
}

/** Drops blank candidates and empty tiers so saving tiers never stores inert rows. */
export function peCleanTierOverrides(overrides) {
  const clean = {}
  for (const tier of ['cheap', 'strong']) {
    const rows = (overrides && overrides[tier]) || []
    const kept = []
    for (const row of rows) {
      const agent = String(row.agent || '').trim()
      if (!agent) {
        continue
      }
      const out = { agent }
      const model = String(row.model || '').trim()
      if (model) {
        out.model = model
      }
      const effort = String(row.effort || '').trim()
      if (effort) {
        out.effort = effort
      }
      kept.push(out)
    }
    if (kept.length > 0) {
      clean[tier] = kept
    }
  }
  return clean
}

export function peTierDraftsEqual(a, b) {
  return (
    JSON.stringify(peCleanTierOverrides(a || {})) === JSON.stringify(peCleanTierOverrides(b || {}))
  )
}

export function peIssuesByStage(issues) {
  const map = new Map()
  for (const issue of issues || []) {
    if (!issue.stageId) {
      continue
    }
    const list = map.get(issue.stageId) || []
    list.push(issue)
    map.set(issue.stageId, list)
  }
  return map
}
