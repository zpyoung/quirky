import { code, details, element, group, heading, note, t } from './controls.js'

/** Names a workspace on old and new hosts without putting its internal key first. */
export function workspaceLabel(project, key) {
  const path = key.split('::').at(-1)
  const name = path.split('/').findLast(Boolean) ?? key
  return project.workspaceLabels?.[key] ?? name.replace(/^(folder|worktree):/, '')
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
    note(t('Workspace: {workspace}', { workspace })),
    pipeline &&
      note(
        t(
          'Claude starts on the first stage. Each later stage starts by itself once the one before it passes.'
        )
      ),
    heading(t('Instructions')),
    element('div', { class: 'prose' }, request.prompt ?? request.brief),
    details(t('Technical details'), code(request))
  )
}
