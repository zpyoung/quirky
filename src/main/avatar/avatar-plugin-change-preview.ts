import { z } from 'zod'
import type { PluginRunActionParams } from '../../shared/rpc-contract/plugins-params'
import type { AskReviewedChange } from '../../shared/fork-ask-question-tool/ask-question-schema'
import { REVIEWED_CHANGE_TEXT_MAX, type AvatarRule } from '../../shared/avatar/avatar-types'
import type { AvatarPluginCreation } from './avatar-plugin-create-action'
import { avatarPluginProject } from './avatar-plugin-project'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { reviewedChangeRuleLimit } from './avatar-rule-limit'
import type { AvatarGateServices, AvatarHoldCard, CallFrame } from './avatar-gate-services'

type RunActionParams = z.infer<typeof PluginRunActionParams>
type ListedAction = Omit<RunActionParams, 'input'>
type PreviewedAction = ListedAction & { changeSummary?: string; previewAction?: string }

const PREVIEW = z.discriminatedUnion('ok', [
  z.looseObject({
    ok: z.literal(true),
    value: z.looseObject({
      title: z.string().min(1),
      lines: z.array(z.string()).min(1),
      recordId: z.string().min(1).max(256).optional()
    })
  }),
  z.looseObject({ ok: z.literal(false), code: z.string(), message: z.string() })
])

const TITLE_MAX = 80
const SHORT_VALUE_MAX = 200
// the card also carries the reasons and the owner's own words, inside the same bound
const PREVIEW_TEXT_MAX = REVIEWED_CHANGE_TEXT_MAX - 8000

/** Shows characters that could hide or reorder what the owner reads as their code points. */
function visible(text: string): string {
  return text.replace(/[^\S \t]|[\p{Cc}\p{Cf}]/gu, (character) =>
    character === '\t' ? character : `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`
  )
}

function inputLine([key, value]: [string, unknown]): string {
  const text = JSON.stringify(value)
  return visible(
    text.length <= SHORT_VALUE_MAX
      ? `${key}: ${text}`
      : `${key}: ${(typeof value === 'string' ? value : text).length} characters`
  )
}

/** The change a plugin would save, as its owning host read it just now, and the record it lands on. */
export type ReviewedPluginChange = {
  display: string[]
  review: AskReviewedChange
  /** The call to send once approved; the plugin host runs a previewed write only with this mark. */
  params: RunActionParams
}

/**
 * Plans a write whose change the owner always reviews: the plugin's own comparison becomes the
 * approval card, and the avatar's words never do.
 */
export async function planReviewedChange(
  svc: AvatarGateServices,
  frame: CallFrame,
  params: RunActionParams,
  action: PreviewedAction,
  listed: readonly ListedAction[]
): Promise<AvatarPluginCreation> {
  const project = await avatarPluginProject(svc, frame, params.projectKey)
  if (project === null) {
    throw svc.refuse(
      frame,
      'avatar_state_changed',
      `No action ran. Quirky couldn't find the project for ${params.projectKey}.`
    )
  }
  // a refuse rule answers before the plugin is asked to read anything
  svc.applyActionRules(frame, project.context)
  const { change, actionDetails, reviewed } = await previewPluginChange(
    svc,
    frame,
    params,
    action,
    listed.find(
      (candidate) =>
        candidate.pluginKey === params.pluginKey &&
        candidate.projectKey === params.projectKey &&
        candidate.generation === params.generation &&
        candidate.name === action.previewAction &&
        candidate.readOnly === true
    )
  )
  const host = frame.hostId === AVATAR_LOCAL_HOST_ID ? '' : ` (host ${frame.hostId})`
  return {
    context: project.context,
    inScope: project.inScope,
    summary: `${change} in ${project.label}${host}`,
    actionDetails,
    reviewed
  }
}

/**
 * Asks the plugin, through the read it declared for the action, what this exact input would change.
 * A change the plugin refuses, can't show or can't show whole is refused before any card is raised.
 */
async function previewPluginChange(
  svc: AvatarGateServices,
  frame: CallFrame,
  params: RunActionParams,
  action: PreviewedAction,
  preview: ListedAction | undefined
): Promise<
  Pick<AvatarPluginCreation, 'actionDetails'> & { change: string; reviewed: ReviewedPluginChange }
> {
  const unreadable = () =>
    svc.refuse(
      frame,
      'avatar_state_changed',
      `No action ran. Quirky couldn't read what ${params.name} would change, so there is nothing to approve.`
    )
  if (preview === undefined) {
    throw unreadable()
  }
  const { pluginKey, generation, projectKey, version, name } = preview
  const read = await svc.deps.rpc
    .call(frame.hostId, 'plugins.runAction', {
      pluginKey,
      generation,
      projectKey,
      version,
      name,
      readOnly: true,
      input: { action: params.name, input: params.input }
    })
    .then(
      (value) => PREVIEW.safeParse(value),
      () => null
    )
  if (!read?.success) {
    throw unreadable()
  }
  if (!read.data.ok) {
    throw svc.refuse(
      frame,
      'invalid_args',
      `No action ran. ${read.data.code}: ${read.data.message}`
    )
  }
  const { title, lines, recordId } = read.data.value
  const display = [`${pluginKey} compared this with what is saved now:`, ...lines.map(visible)]
  if (display.join('\n').length > PREVIEW_TEXT_MAX) {
    throw svc.refuse(
      frame,
      'invalid_args',
      'No action ran. The change is too long to show whole on an approval card. Split it into smaller changes, or ask the user to make it in the plugin.'
    )
  }
  return {
    change: `${action.changeSummary ?? params.name} “${visible(title)
      .replace(/[“”]/gu, "'")
      .slice(0, TITLE_MAX)}”`,
    actionDetails: [`${pluginKey} ${params.name}`, ...Object.entries(params.input).map(inputLine)],
    reviewed: {
      display,
      review: { pluginKey, projectKey, recordId: recordId ?? null },
      params: { ...params, reviewed: true }
    }
  }
}

/** The card fields only a reviewed change has; other plugin writes keep the card they had. */
export function reviewedChangeCard(
  creation: AvatarPluginCreation | null,
  rules: readonly AvatarRule[],
  actionRuleId: string | null
): Pick<AvatarHoldCard, 'verified' | 'review' | 'ruleLimit'> {
  return creation?.reviewed === undefined
    ? {}
    : {
        verified: { display: creation.reviewed.display },
        review: creation.reviewed.review,
        ...reviewedChangeRuleLimit(rules, actionRuleId)
      }
}
