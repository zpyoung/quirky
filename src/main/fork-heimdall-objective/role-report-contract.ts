import {
  OBJECTIVE_CHECK_COMMAND_MAX_LENGTH,
  OBJECTIVE_CRITERION_BODY_MAX_LENGTH,
  OBJECTIVE_CRITERION_NOTE_MAX_LENGTH,
  OBJECTIVE_DISPATCH_TASK_SNAPSHOT_MAX_BYTES,
  OBJECTIVE_PATH_MAX_LENGTH,
  OBJECTIVE_REPORT_SUMMARY_MAX_LENGTH,
  OBJECTIVE_TASK_KEY_MAX_LENGTH,
  OBJECTIVE_TASK_SPEC_MAX_LENGTH,
  OBJECTIVE_TASK_TITLE_MAX_LENGTH,
  OBJECTIVE_TERRITORY_MAX_ENTRIES,
  type ObjectiveRole
} from '../../shared/fork-heimdall-objective/contract-types'
import {
  OBJECTIVE_PLAN_ASSUMPTIONS_MAX_ENTRIES,
  OBJECTIVE_PLAN_MAX_TASKS,
  OBJECTIVE_PLAN_REVIEW_TEXT_MAX_LENGTH,
  OBJECTIVE_REPORT_MAX_FILES,
  OBJECTIVE_TASK_MAX_CRITERIA
} from '../../shared/fork-heimdall-objective/plan-schema'

const STRING_UNIT_NOTE =
  'String maxima below use JavaScript UTF-16 code units (`string.length`), not UTF-8 bytes.'

/** Task-shape limits shared by the full-plan and repair report contracts. */
function plannerTaskLimitLines(): string[] {
  return [
    `taskKey has max ${OBJECTIVE_TASK_KEY_MAX_LENGTH}; title max ${OBJECTIVE_TASK_TITLE_MAX_LENGTH}; spec max ${OBJECTIVE_TASK_SPEC_MAX_LENGTH}. Summarize context and cite existing files or artifacts instead of pasting unlimited verbatim output.`,
    `The whole task — taskKey, title, spec, deps, criteria, territory and declaredPaths together — must serialize to under ${OBJECTIVE_DISPATCH_TASK_SNAPSHOT_MAX_BYTES} bytes of JSON; a task over that limit can never dispatch, so split it instead of maximizing every field.`,
    `deps has max ${OBJECTIVE_PLAN_MAX_TASKS} task keys. criteria has 1-${OBJECTIVE_TASK_MAX_CRITERIA} entries.`,
    `Each criterion is {body,shellCheckable,checkCommand}; body has max ${OBJECTIVE_CRITERION_BODY_MAX_LENGTH}; checkCommand is null exactly when shellCheckable is false, otherwise non-empty with max ${OBJECTIVE_CHECK_COMMAND_MAX_LENGTH}.`,
    `territory is required on every task: 1-${OBJECTIVE_TERRITORY_MAX_ENTRIES} globs inside write territory naming what it will modify.`,
    `When known, declaredPaths contains at most ${OBJECTIVE_REPORT_MAX_FILES} concrete workspace-relative file paths, each with max ${OBJECTIVE_PATH_MAX_LENGTH}, inside write territory.`,
    'Never use globs or copy write-territory patterns into declaredPaths; omit declaredPaths when exact files are unknown.',
    `assumptions is a required array (use [] when none), max ${OBJECTIVE_PLAN_ASSUMPTIONS_MAX_ENTRIES} entries, each {claim,dependentTaskKeys,evidence?} naming the task keys whose validity depends on the claim.`,
    'When you verified an assumption yourself, set evidence:{command,observed} to the command you ran and what it showed, so the reviewer can spot-check it instead of re-running everything; omit evidence for an assumption you did not verify.'
  ]
}

function plannerFullReportContract(): string {
  return [
    STRING_UNIT_NOTE,
    'Write one strict JSON object: {"plan":[task,...],"assumptions":[assumption,...]}.',
    `plan contains 1-${OBJECTIVE_PLAN_MAX_TASKS} tasks. Each task is {taskKey,title,spec,deps,criteria,declaresDependencyChange,territory,declaredPaths?}.`,
    ...plannerTaskLimitLines(),
    'Task keys are unique, dependencies name other tasks, and the graph is acyclic.'
  ].join('\n')
}

function plannerRepairReportContract(): string {
  return [
    STRING_UNIT_NOTE,
    'Write only open tasks: one strict JSON object {"repair":{"upsertTasks":[task,...],"dropTaskKeys":[taskKey,...]},"assumptions":[assumption,...]}.',
    'Frozen tasks cannot be changed or dropped; new tasks may depend on frozen tasks by their task key.',
    `upsertTasks and dropTaskKeys each has max ${OBJECTIVE_PLAN_MAX_TASKS} entries; a task key must not appear in both.`,
    'Each upserted task is {taskKey,title,spec,deps,criteria,declaresDependencyChange,territory,declaredPaths?}, using the same limits as a full plan task.',
    ...plannerTaskLimitLines()
  ].join('\n')
}

function planReviewReportContract(): string {
  return [
    STRING_UNIT_NOTE,
    'Write one strict JSON object: {verdict:"approve"|"revise"|"escalate",assumptions,findings,summary}.',
    `assumptions has exactly one entry per declared assumption index 0..n-1, max ${OBJECTIVE_PLAN_ASSUMPTIONS_MAX_ENTRIES}: {index,status:"verified"|"unverified",evidence,basis?}; evidence is plain text with max ${OBJECTIVE_PLAN_REVIEW_TEXT_MAX_LENGTH}.`,
    `basis is "reverified"|"planner-evidence"|"carried" and describes how you reached the status, not a claim about the planner; omit it (or use "reverified") when you verified the assumption yourself. Use "planner-evidence" only on an index where the planner's assumption carries evidence, and trust it only within the spot-check rule below.`,
    `findings has max 128 entries: {taskKey:TaskKey|null,severity:"blocking"|"advisory",body}; body is plain text with max ${OBJECTIVE_PLAN_REVIEW_TEXT_MAX_LENGTH}.`,
    `summary is plain text with max ${OBJECTIVE_REPORT_SUMMARY_MAX_LENGTH}; state how many assumptions you reverified, trusted on planner evidence, and carried forward.`,
    'approve requires no blocking finding and no unverified assumption any task depends on.'
  ].join('\n')
}

export function reportContract(
  role: ObjectiveRole,
  plannerMode: 'full' | 'repair' | undefined,
  mode: 'plan-review' | undefined
): string {
  if (role === 'reviewer' && mode === 'plan-review') {
    return planReviewReportContract()
  }
  switch (role) {
    case 'planner':
      return plannerMode === 'repair' ? plannerRepairReportContract() : plannerFullReportContract()
    case 'implementer':
      return [
        STRING_UNIT_NOTE,
        'Write one strict JSON object: {taskKey,summary,filesModified,criteriaSelfAssessment}.',
        `taskKey has max ${OBJECTIVE_TASK_KEY_MAX_LENGTH}. summary is plain text with max ${OBJECTIVE_REPORT_SUMMARY_MAX_LENGTH}; summarize evidence instead of pasting unlimited verbatim output. If supporting evidence does not fit, write it to a fixture or sidecar file inside write territory, list that file in filesModified, and cite its path in the summary.`,
        `filesModified has max ${OBJECTIVE_REPORT_MAX_FILES} concrete workspace-relative paths, each with max ${OBJECTIVE_PATH_MAX_LENGTH}.`,
        `Assess every criterion exactly once with {criterionIndex,result:"pass"|"fail"|"unknown",note}; criteriaSelfAssessment has max ${OBJECTIVE_TASK_MAX_CRITERIA}, criterionIndex is 0-${OBJECTIVE_TASK_MAX_CRITERIA - 1}, and note is plain text with max ${OBJECTIVE_CRITERION_NOTE_MAX_LENGTH}.`,
        'pass: the criterion is met and you verified it. fail: the criterion is genuinely not met. unknown: you could not determine it, typically because something environmental blocked verification.',
        'Never report unknown for a criterion you know has failed, and never report pass for one you could not verify; an environment-dependent criterion you cannot verify is unknown, with a note on what blocked it.',
        'Every modified path must be workspace-relative and inside write territory.'
      ].join('\n')
    case 'reviewer':
      return [
        STRING_UNIT_NOTE,
        'Write one strict JSON object: {verdict:"approve"|"block",criteriaResults,summary}.',
        `summary is plain text with max ${OBJECTIVE_REPORT_SUMMARY_MAX_LENGTH}; summarize evidence instead of pasting unlimited verbatim output. Put per-criterion evidence in each note (plain text, max ${OBJECTIVE_CRITERION_NOTE_MAX_LENGTH}) and cite existing evidence by location when fuller detail is needed.`,
        `criteriaResults has max ${OBJECTIVE_PLAN_MAX_TASKS * OBJECTIVE_TASK_MAX_CRITERIA} entries. Cover every plan criterion exactly once with {taskKey,criterionIndex,result:"pass"|"block",note}; taskKey has max ${OBJECTIVE_TASK_KEY_MAX_LENGTH} and criterionIndex is 0-${OBJECTIVE_TASK_MAX_CRITERIA - 1}.`,
        'The verdict must be block exactly when at least one criterion blocks.'
      ].join('\n')
    case 'integrator':
      return [
        STRING_UNIT_NOTE,
        'Write one strict JSON object: {verdict:"approve"|"block",criteriaResults,summary,checksRun}.',
        `summary is plain text with max ${OBJECTIVE_REPORT_SUMMARY_MAX_LENGTH}; summarize evidence instead of pasting unlimited verbatim output. Put per-criterion evidence in each note (plain text, max ${OBJECTIVE_CRITERION_NOTE_MAX_LENGTH}); if fuller evidence must be preserved, write it to a fixture or sidecar file inside write territory and cite its path in the summary and worker_done filesModified.`,
        `criteriaResults has max ${OBJECTIVE_PLAN_MAX_TASKS * OBJECTIVE_TASK_MAX_CRITERIA} entries. Cover every plan criterion exactly once with {taskKey,criterionIndex,result:"pass"|"block",note}; taskKey has max ${OBJECTIVE_TASK_KEY_MAX_LENGTH} and criterionIndex is 0-${OBJECTIVE_TASK_MAX_CRITERIA - 1}.`,
        `checksRun has max ${OBJECTIVE_TASK_MAX_CRITERIA} entries shaped {command,exitCode}; command has max ${OBJECTIVE_CHECK_COMMAND_MAX_LENGTH}.`,
        'The verdict must be block exactly when at least one criterion blocks.'
      ].join('\n')
  }
}
