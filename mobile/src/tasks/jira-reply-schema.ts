import { z } from 'zod'
import { salvagedOptional, salvagingArray } from '../../../src/shared/zod-salvage'
import { salvagedNullableText, salvagedText } from '../transport/salvaged-reply-fields'

// Required identity fields reject unusable rows; optional fields salvage older-host replies.

const jiraSiteRow = z.looseObject({
  id: z.string(),
  siteUrl: z.string(),
  displayName: z.string(),
  email: salvagedText('email').transform((value) => value ?? ''),
  accountId: salvagedText('accountId').transform((value) => value ?? ''),
  authType: salvagedOptional('authType', z.enum(['cloud', 'server']))
})

export const jiraConnectionStatusSchema = z.looseObject({
  connected: z.boolean(),
  sites: salvagedOptional('sites', salvagingArray(jiraSiteRow)),
  activeSiteId: salvagedNullableText('activeSiteId'),
  selectedSiteId: salvagedNullableText('selectedSiteId'),
  credentialError: salvagedText('credentialError'),
  viewer: z.unknown().optional()
})

const jiraProject = z.looseObject({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  siteId: salvagedText('siteId'),
  siteName: salvagedText('siteName')
})

const jiraNamed = z.looseObject({ id: z.string(), name: z.string() })

const jiraUser = z.looseObject({
  accountId: z.string(),
  displayName: z.string(),
  avatarUrl: salvagedText('avatarUrl')
})

export const jiraIssueRowSchema = z.looseObject({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  url: z.string(),
  updatedAt: z.string(),
  createdAt: z.string(),
  description: salvagedText('description'),
  siteId: salvagedText('siteId'),
  siteName: salvagedText('siteName'),
  project: jiraProject,
  issueType: jiraNamed,
  status: z.looseObject({
    id: z.string(),
    name: z.string(),
    categoryKey: z.string(),
    categoryName: z.string(),
    colorName: salvagedText('colorName')
  }),
  labels: salvagingArray(z.string()),
  assignee: salvagedOptional('assignee', jiraUser),
  reporter: salvagedOptional('reporter', jiraUser),
  priority: salvagedOptional('priority', jiraNamed)
})

export const jiraIssueListSchema = z.union([
  salvagingArray(jiraIssueRowSchema),
  z
    .looseObject({ items: salvagingArray(jiraIssueRowSchema) })
    .transform((envelope) => envelope.items),
  z
    .looseObject({ issues: salvagingArray(jiraIssueRowSchema) })
    .transform((envelope) => envelope.issues)
])

export const jiraCommentListSchema = salvagingArray(
  z.looseObject({
    id: z.string(),
    body: z.string(),
    createdAt: salvagedText('createdAt'),
    user: salvagedOptional('user', jiraUser)
  })
)
