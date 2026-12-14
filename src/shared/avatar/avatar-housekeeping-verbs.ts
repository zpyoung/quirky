import { z } from 'zod'
import { SettingsUpdate } from '../rpc-contract/client-settings-params'
import { WorktreeTagCreate } from '../rpc-contract/worktree-tag-params'
import { NotificationDismissParams } from '../public-rpc/public-methods/admin'
import { isTuiAgent } from '../tui-agent-config'
import { NonEmpty } from './avatar-verb-arg-schemas'
import { rpcVerb, targetOf } from './avatar-verb-definition'

const LinkedNumber = z.number().int().positive().nullable().optional()

// display preferences plus the default agent; settings.set always holds for you, so none of these change silently
export const AvatarSettingsArgs = SettingsUpdate.removeDefault()
  .pick({
    machineName: true,
    compactWorktreeCards: true,
    experimentalNewWorktreeCardStyle: true,
    defaultAgentOpensChat: true,
    defaultTaskViewPreset: true,
    debateDefaultRounds: true
  })
  .extend({
    // the host's own schema transforms, which can't be shown to the avatar as a JSON schema
    defaultTuiAgent: z
      .union([z.literal('blank'), z.string().refine(isTuiAgent, 'Not a known agent')])
      .nullable()
      .optional()
  })
  .strict()

/** Writes that need no rule: labeling worktrees and quiet settings. */
export const AVATAR_HOUSEKEEPING_VERBS = [
  rpcVerb({
    name: 'worktree.set',
    method: 'worktree.set',
    summary: "Set a worktree's display name, comment, tags or links",
    effect: 'mutate',
    authority: 'free',
    keywords: [
      'rename worktree',
      'tag worktree',
      'comment on worktree',
      'link issue',
      'link pr',
      'label'
    ],
    args: z
      .object({
        worktree: NonEmpty,
        displayName: z.string().optional(),
        comment: z.string().optional(),
        addTags: z.array(NonEmpty).optional(),
        removeTags: z.array(NonEmpty).optional(),
        linkedIssue: LinkedNumber,
        linkedPR: LinkedNumber,
        linkedGitLabMR: LinkedNumber,
        linkedGitLabIssue: LinkedNumber,
        linkedLinearIssue: z.string().nullable().optional()
      })
      .strict(),
    toParams: (args) => args,
    target: (args, hostId) => targetOf('worktree', args.worktree, hostId)
  }),
  rpcVerb({
    name: 'tag.create',
    method: 'worktreeTag.create',
    summary: 'Create a workspace tag',
    effect: 'mutate',
    authority: 'free',
    keywords: ['new tag', 'label', 'color'],
    args: WorktreeTagCreate.strict(),
    toParams: (args) => args
  }),
  rpcVerb({
    name: 'notification.dismiss',
    method: 'notifications.dismiss',
    summary: 'Dismiss a notification so clients stop showing it',
    effect: 'mutate',
    authority: 'free',
    keywords: ['clear notification', 'acknowledge', 'mark read'],
    args: NotificationDismissParams.strict(),
    toParams: (args) => args
  }),
  rpcVerb({
    name: 'settings.set',
    method: 'settings.update',
    summary: 'Change client settings; always held for you',
    effect: 'mutate',
    keywords: ['preferences', 'configure', 'machine name', 'compact cards', 'default view'],
    args: AvatarSettingsArgs,
    toParams: (args) => args
  })
] as const
