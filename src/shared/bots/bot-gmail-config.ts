import { z } from 'zod'

export const BotGmailMailboxSchema = z
  .email()
  .max(254)
  .transform((email) => {
    const domainStart = email.lastIndexOf('@') + 1
    return email.slice(0, domainStart) + email.slice(domainStart).toLowerCase()
  })
const filterString = z.string().trim().min(1).max(225)

const gmailFilterSchema = z
  .object({
    from: BotGmailMailboxSchema.optional(),
    to: BotGmailMailboxSchema.optional(),
    label: filterString.optional(),
    subject: filterString.optional()
  })
  .strict()
  .refine((filter) => Object.values(filter).some((value) => value !== undefined), {
    message: 'Set at least one Gmail filter.'
  })

export const BotGmailBindingInput = z
  .object({
    accountEmail: BotGmailMailboxSchema,
    filter: gmailFilterSchema,
    allowedSenders: z.array(BotGmailMailboxSchema).max(100)
  })
  .strict()

export const BotGmailBindingSchema = BotGmailBindingInput.extend({ id: z.uuid() })
export type BotGmailBinding = z.infer<typeof BotGmailBindingSchema>
export type BotGmailBindingInput = z.infer<typeof BotGmailBindingInput>
export type BotGmailSettings = {
  accountEmail: string | null
  binding: BotGmailBinding | null
  sendingRules: { id: string; recipient: string }[]
}
