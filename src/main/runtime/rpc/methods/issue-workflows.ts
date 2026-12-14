import { ISSUE_WORKFLOW_DEFINITION_METHODS } from './issue-workflows-definitions'
import { ISSUE_WORKFLOW_RUN_METHODS } from './issue-workflows-runs'

/** The `issues.workflows.*` methods, served only by a host that advertises `issue-workflows.v1`. */
export const ISSUE_WORKFLOW_METHODS = [
  ...ISSUE_WORKFLOW_DEFINITION_METHODS,
  ...ISSUE_WORKFLOW_RUN_METHODS
]
