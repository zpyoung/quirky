import type { Context } from '@quirky/plugin-sdk'
import { sha256Hex, type WorkstreamsDb } from '../store/workstreams-db'
import type { WorkstreamActivity, WorkstreamRecord } from './workstream-types'

export const PIPELINE_APPLIED_REPORT_KIND = 'pipeline-applied'

export const PIPELINE_DIRECTION_REPORT_KIND = 'pipeline-direction'

const DIRECTION_KINDS = {
  'pipeline-switched': true,
  'pipeline-stopped': true,
  'pipeline-complete': true,
  'stage-passed': true,
  'stage-skipped': true,
  'stage-handoff': true
}

/** Report kinds that must wake the coordinator with a direction, not just sit in activity. */
export function isPipelineDirectionKind(kind: string): boolean {
  return kind === PIPELINE_APPLIED_REPORT_KIND ? true : Object.hasOwn(DIRECTION_KINDS, kind)
}

function handoffDeliveryId(activityId: string, sessionId: string): string {
  return `pipeline-applied:${activityId}:send:${sha256Hex(sessionId).slice(0, 16)}`
}

function handoffQueuedId(activityId: string): string {
  return `pipeline-applied:${activityId}:queued`
}

function handoffSentId(activityId: string): string {
  return `pipeline-applied:${activityId}:sent`
}

function payloadText(activity: WorkstreamActivity, key: string): string | null {
  const value = activity.payload?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Marks a pipeline-applied report for delivery to whichever coordinator the workstream has when it is next sent. */
export function queuePipelineHandoff(
  db: WorkstreamsDb,
  ws: WorkstreamRecord,
  activityId: string,
  now: number
): void {
  db.saveReceipt(ws.projectKey, handoffQueuedId(activityId), 'pipeline.handoff.queued', {}, now)
}

function directionPrompt(ws: WorkstreamRecord, activity: WorkstreamActivity): string {
  const runId = payloadText(activity, 'runId')
  const stageId = payloadText(activity, 'stageId') ?? payloadText(activity, 'subject')
  const lines = [
    `Pipeline direction for Workstream "${ws.name}" (${ws.id}): ${activity.summary}`,
    ...(runId ? [`Run: ${runId}`] : []),
    ...(stageId ? [`Stage: ${stageId}`] : []),
    `Call stage_show with scopeId "${ws.id}"${runId ? ` and runId "${runId}"` : ''} to read the current stage.`,
    'Then call stage_launch with that scopeId, the stage role and memberKey from stage_show, and your brief — or advance or hand over as the pipeline now requires. Do not assume a session is already running.',
    'Interactive stages are launched by Pipelines automatically: never launch a second interactive stage session yourself; open the existing one instead.'
  ]
  return lines.join('\n\n')
}

function handoffPrompt(ws: WorkstreamRecord, activity: WorkstreamActivity): string {
  const pipeline = payloadText(activity, 'pipelineName')
  const runId = payloadText(activity, 'runId')
  const stage = payloadText(activity, 'firstStage')
  const request = payloadText(activity, 'request')
  return [
    `Pipeline ${pipeline ? `"${pipeline}" ` : ''}was applied to Workstream "${ws.name}" (${ws.id}).`,
    ...(runId ? [`Run: ${runId}`] : []),
    ...(stage ? [`First stage: ${stage}`] : []),
    ...(request ? [`The owner wants: ${request}`] : []),
    'Start the work for this stage now and follow the pipeline from here.'
  ].join('\n\n')
}

/** Sends each queued pipeline handoff once, to the workstream's current coordinator; unsent ones wait for the next try or a restarted agent. */
export async function deliverPipelineHandoffs(
  db: WorkstreamsDb,
  sessions: Pick<Context['sessions'], 'send'> | undefined,
  projectKey: string,
  nowMs: () => number
): Promise<void> {
  if (!sessions) {
    return
  }
  const workstreams = db.listWorkstreams(projectKey, { includeRestricted: true })
  for (const ws of workstreams) {
    const sessionId = ws.orchestratorSessionId
    if (ws.status !== 'active' || !sessionId) {
      continue
    }
    for (const activity of ws.activity) {
      const reportKind = activity.payload ? activity.payload.kind : null
      const deliverable =
        activity.kind === 'report'
          ? typeof reportKind === 'string'
            ? isPipelineDirectionKind(reportKind)
            : false
          : false
      if (!deliverable) {
        continue
      }
      if (
        !db.getReceipt(projectKey, handoffQueuedId(activity.id)) ||
        db.getReceipt(projectKey, handoffSentId(activity.id))
      ) {
        continue
      }
      const deliveryId = handoffDeliveryId(activity.id, sessionId)
      try {
        const result = await sessions.send({
          operationId: deliveryId,
          projectKey,
          sessionId,
          prompt:
            reportKind === PIPELINE_APPLIED_REPORT_KIND
              ? handoffPrompt(ws, activity)
              : directionPrompt(ws, activity)
        })
        if (result.status === 'sent') {
          db.saveReceipt(
            projectKey,
            handoffSentId(activity.id),
            'pipeline.handoff.send',
            { ...result, sessionId },
            nowMs()
          )
        }
      } catch (error) {
        console.error('Could not hand the applied pipeline to the coordinator', ws.id, error)
      }
    }
  }
}
