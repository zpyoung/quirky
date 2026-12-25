import { code, details, element, group, heading, note, t } from './controls.js'

/** Names a workspace on old and new hosts without putting its internal key first. */
export function workspaceLabel(project, key) {
  const path = key.split('::').at(-1)
  const name = path.split('/').findLast(Boolean) ?? key
  return project.workspaceLabels?.[key] ?? name.replace(/^(folder|worktree):/, '')
}

/** Says why a provider or a start is held back; a provider's own reason is shown as sent. */
export function startReason(provider, reason) {
  const known = {
    not_enabled: t('Enable the provider on this host.'),
    incompatible:
      provider === 'quirky.pipelines'
        ? t('Update Pipelines to start with the full issue instructions.')
        : t('Update Workstreams to start with the full issue instructions.'),
    unavailable: t('Check project access and connection.'),
    workstreams_required: t('Enable Workstreams on this host.'),
    workstreams_outdated: t('Update Workstreams on this host.'),
    definition_mismatch: t('This pipeline changed. Choose it again.'),
    definition_missing: t('This pipeline no longer exists.'),
    approval_expired: t('The start approval expired. Review the start again.'),
    active_run: t('This workspace already has an active Pipeline run.'),
    invalid: t('This pipeline definition is invalid.'),
    'needs-git': t('This pipeline needs a Git repository.'),
    outcome_unknown: t('Quirky could not confirm the start.'),
    agent_unconfirmed: t(
      'Quirky could not confirm the agent started. Check Agent sessions, or stop this run in Pipelines.'
    )
  }
  return Object.hasOwn(known, reason) ? known[reason] : reason
}

/** Shows the approved work and destination before optional protocol details. */
export function startReview(project, request) {
  const workspace = workspaceLabel(project, request.workspace)
  const pipeline = request.provider === 'quirky.pipelines'
  return group(
    'stack',
    element(
      'p',
      { class: 'prose' },
      t(
        pipeline
          ? 'Start a pipeline in {project} for {issue}.'
          : 'Start a workstream in {project} for {issue}.',
        { project: project.name, issue: request.tracker.id }
      )
    ),
    pipeline &&
      note(t('Pipeline: {pipeline}', { pipeline: request.title ?? request.definition?.id })),
    note(t('Workspace: {workspace}', { workspace })),
    pipeline &&
      note(
        t(
          'Claude starts on each stage it can run. A stage that needs your approval or a different agent waits in Needs you.'
        )
      ),
    heading(t('Instructions')),
    element('div', { class: 'prose' }, request.prompt ?? request.brief),
    details(t('Technical details'), code(request))
  )
}
