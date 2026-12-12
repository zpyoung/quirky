import type { AgentsStepId } from './agents-orchestration-steps'
import type { FeatureWallWorkflowId } from './feature-wall-workflows'
import type { ReviewStepId } from './review-steps'
import type { WorkbenchStepId } from './workbench-steps'

export const FEATURE_WALL_TOUR_DEPTH_STEPS = [
  'workspaces',
  'tasks',
  'agents_statuses',
  'agents_usage',
  'agents_orchestration',
  'workbench_terminal',
  'workbench_editor',
  'workbench_browser',
  'review_notes',
  'review_pr_view',
  'review_ship'
] as const

export type FeatureWallTourDepthStep = (typeof FEATURE_WALL_TOUR_DEPTH_STEPS)[number]

export const FEATURE_WALL_EXIT_ACTIONS = ['done', 'dismissed', 'onboarding_continue'] as const

export type FeatureWallExitAction = (typeof FEATURE_WALL_EXIT_ACTIONS)[number]

export type FeatureWallTourDepthSummary = {
  furthest_step?: FeatureWallTourDepthStep
  last_group_id?: FeatureWallWorkflowId
  visited_workflow_count: number
  visited_substep_count: number
  completed_workflow_count: number
  completed_substep_count: number
}

export type FeatureWallTourDepthInput = {
  visitedWorkflows: ReadonlySet<FeatureWallWorkflowId>
  visitedAgentSteps: ReadonlySet<AgentsStepId>
  visitedWorkbenchSteps: ReadonlySet<WorkbenchStepId>
  visitedReviewSteps: ReadonlySet<ReviewStepId>
  workflowDone: Record<FeatureWallWorkflowId, boolean>
  agentStepDone: Record<AgentsStepId, boolean>
  workbenchStepDone: Record<WorkbenchStepId, boolean>
  reviewStepDone: Record<ReviewStepId, boolean>
  lastGroupId: FeatureWallWorkflowId | null
}

const AGENT_DEPTH_STEP: Record<AgentsStepId, FeatureWallTourDepthStep> = {
  statuses: 'agents_statuses',
  usage: 'agents_usage',
  orchestration: 'agents_orchestration'
}

const WORKBENCH_DEPTH_STEP: Record<WorkbenchStepId, FeatureWallTourDepthStep> = {
  terminal: 'workbench_terminal',
  editor: 'workbench_editor',
  browser: 'workbench_browser'
}

const REVIEW_DEPTH_STEP: Record<ReviewStepId, FeatureWallTourDepthStep> = {
  notes: 'review_notes',
  'pr-view': 'review_pr_view',
  ship: 'review_ship'
}

function completedCount(flags: Record<string, boolean>): number {
  return Object.values(flags).filter(Boolean).length
}

export function getFeatureWallTourDepthStep(input: {
  workflowId: FeatureWallWorkflowId
  agentStepId?: AgentsStepId
  workbenchStepId?: WorkbenchStepId
  reviewStepId?: ReviewStepId
}): FeatureWallTourDepthStep {
  if (input.workflowId === 'agents-orchestration') {
    return AGENT_DEPTH_STEP[input.agentStepId ?? 'statuses']
  }
  if (input.workflowId === 'workbench') {
    return WORKBENCH_DEPTH_STEP[input.workbenchStepId ?? 'terminal']
  }
  if (input.workflowId === 'review') {
    return REVIEW_DEPTH_STEP[input.reviewStepId ?? 'notes']
  }
  return input.workflowId
}

export function buildFeatureWallTourDepthSummary(
  input: FeatureWallTourDepthInput
): FeatureWallTourDepthSummary {
  const visited = new Set<FeatureWallTourDepthStep>()
  if (input.visitedWorkflows.has('workspaces')) {
    visited.add('workspaces')
  }
  if (input.visitedWorkflows.has('tasks')) {
    visited.add('tasks')
  }
  for (const step of input.visitedAgentSteps) {
    visited.add(AGENT_DEPTH_STEP[step])
  }
  for (const step of input.visitedWorkbenchSteps) {
    visited.add(WORKBENCH_DEPTH_STEP[step])
  }
  for (const step of input.visitedReviewSteps) {
    visited.add(REVIEW_DEPTH_STEP[step])
  }
  // rank follows the tour catalog, not the order in which a user visited the steps.
  const furthestStep = FEATURE_WALL_TOUR_DEPTH_STEPS.findLast((step) => visited.has(step))
  return {
    ...(furthestStep ? { furthest_step: furthestStep } : {}),
    ...(input.lastGroupId ? { last_group_id: input.lastGroupId } : {}),
    visited_workflow_count: input.visitedWorkflows.size,
    visited_substep_count:
      input.visitedAgentSteps.size +
      input.visitedWorkbenchSteps.size +
      input.visitedReviewSteps.size,
    completed_workflow_count: completedCount(input.workflowDone),
    completed_substep_count:
      completedCount(input.agentStepDone) +
      completedCount(input.workbenchStepDone) +
      completedCount(input.reviewStepDone)
  }
}
