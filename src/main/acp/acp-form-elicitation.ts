import { z } from 'zod'
import type { AgentJournalQuestion } from '../../shared/agent-session-journal-types'
import {
  isValidAgentSessionQuestionAnswers,
  legacyAgentSessionQuestionAnswers
} from '../../shared/agent-session-question-answer'
import { MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS } from '../native-chat/agent-session-journal/journal-prompt-body-bounds'
import type { AcpRequestPresentation } from './acp-dialects/acp-dialect'
import { AcpRpcError } from './acp-errors'
import { pendingAcpResolution } from './acp-timeline-requests'

export const ACP_FORM_ELICITATION_METHOD = 'elicitation/create'
const SKIP = 'skip'
const OTHER = 'other'
const OTHER_SUFFIXES = ['__other', '_custom', '_other']
const choiceSchema = z.object({
  const: z.string(),
  title: z.string().optional(),
  description: z.string().optional()
})
const propertySchema = z.object({
  type: z.enum(['string', 'boolean', 'array', 'number', 'integer']),
  title: z.string().optional(),
  description: z.string().optional(),
  format: z.string().optional(),
  default: z.unknown().optional(),
  minLength: z.number().optional(),
  enum: z.array(z.string()).optional(),
  oneOf: z.array(choiceSchema).optional(),
  items: z
    .object({ enum: z.array(z.string()).optional(), anyOf: z.array(choiceSchema).optional() })
    .optional()
})
const formSchema = z.object({
  mode: z.literal('form'),
  message: z.string(),
  requestedSchema: z.object({
    properties: z.record(z.string(), propertySchema),
    required: z.array(z.string()).optional()
  })
})

type Property = z.infer<typeof propertySchema>
type Choice = { const: string; title?: string; description?: string }
type Value = string | number | boolean | string[]

function choices(property: Property): Choice[] | undefined {
  if (property.type === 'boolean') {
    return [
      { const: 'true', title: 'Yes' },
      { const: 'false', title: 'No' }
    ]
  }
  return property.type === 'array'
    ? (property.items?.anyOf ?? property.items?.enum?.map((value) => ({ const: value })))
    : (property.oneOf ?? property.enum?.map((value) => ({ const: value })))
}

function textValue(property: Property, text: string): string | number {
  if (property.type === 'number' || property.type === 'integer') {
    const value = Number(text)
    if (
      !text.trim() ||
      !Number.isFinite(value) ||
      (property.type === 'integer' && !Number.isInteger(value))
    ) {
      throw new AcpRpcError(-32602, 'This question needs a numeric answer')
    }
    return value
  }
  if (text.length < (property.minLength ?? 0)) {
    throw new AcpRpcError(-32602, 'This answer is too short')
  }
  return text
}

/** Presents ACP form fields on the existing grouped question card. */
export function acpFormElicitationPresentation(
  params: unknown,
  { writeIns = false }: { writeIns?: boolean } = {}
): AcpRequestPresentation | undefined {
  if (typeof params === 'object' && params !== null && 'mode' in params && params.mode === 'url') {
    return undefined
  }
  const unsupported = () => new AcpRpcError(-32602, 'Unsupported ACP elicitation form')
  const parsed = formSchema.safeParse(params)
  if (!parsed.success) {
    throw unsupported()
  }
  const { message, requestedSchema } = parsed.data
  const { properties } = requestedSchema
  const required = new Set(requestedSchema.required)
  const entries = Object.entries(properties)
  const otherKeys = new Map<string, string>()
  const otherChoices = new Set<string>()
  const companions = new Set<string>()
  function isCompanion(key: string): boolean {
    const property = Object.hasOwn(properties, key) ? properties[key] : undefined
    return (
      property?.type === 'string' &&
      !property.enum &&
      !property.oneOf &&
      !property.format &&
      !required.has(key)
    )
  }
  for (const [key, property] of entries) {
    const listed = choices(property)
    if (property.type !== 'string' && property.type !== 'array') {
      continue
    }
    const explicitOtherKey = `${key}_other`
    if (listed?.some((choice) => choice.const === OTHER) && isCompanion(explicitOtherKey)) {
      otherKeys.set(key, explicitOtherKey)
      otherChoices.add(key)
    } else if (!required.has(key) && listed) {
      const otherKey = OTHER_SUFFIXES.map((suffix) => `${key}${suffix}`).find(isCompanion)
      if (otherKey) {
        otherKeys.set(key, otherKey)
      }
    }
  }
  for (const otherKey of otherKeys.values()) {
    companions.add(otherKey)
  }
  const visible = entries.filter(([key]) => !companions.has(key))
  if (visible.length === 0 || visible.length > MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS) {
    throw unsupported()
  }
  const fields = visible.map(([key, property], index) => {
    const otherKey = otherKeys.get(key)
    const useOtherChoice = otherChoices.has(key)
    const listed = choices(property)
    const offered = useOtherChoice ? listed?.filter((choice) => choice.const !== OTHER) : listed
    if ((!offered && property.type === 'array') || (offered?.length === 0 && !otherKey)) {
      throw unsupported()
    }
    const writeIn =
      writeIns && !otherKey && (property.type === 'string' || property.type === 'array')
    const optional = !required.has(key)
    const id = `q${index + 1}`
    const defaultValues = [property.default]
      .flat()
      .map((value) => (typeof value === 'boolean' ? String(value) : value))
    const ownText = [property.title, property.description].filter(Boolean)
    const options =
      offered?.map((choice, i) => ({
        id: `o${i + 1}`,
        label: `${choice.title || choice.const}${defaultValues.includes(choice.const) ? ' (Recommended)' : ''}`,
        ...(choice.description ? { description: choice.description } : {})
      })) ?? []
    const question: AgentJournalQuestion = {
      id,
      question: [
        ...new Set(
          [...(index === 0 || ownText.length === 0 ? [message] : []), ...ownText].filter(Boolean)
        )
      ].join('\n\n'),
      ...(property.title ? { header: property.title } : {}),
      multiSelect: property.type === 'array',
      options: optional ? [...options, { id: SKIP, label: 'Skip' }] : options,
      ...(!offered || otherKey || writeIn ? { freeTextQuestionId: id } : {}),
      ...(!offered
        ? {
            freeTextInput: {
              ...(property.type === 'string' && !(property.minLength ?? 0)
                ? { allowEmpty: true }
                : {}),
              ...(typeof property.default === 'string'
                ? { multiline: true, initialValue: property.default }
                : {}),
              ...(typeof property.default === 'number'
                ? { initialValue: String(property.default) }
                : {}),
              ...(property.description ? { placeholder: property.description } : {})
            }
          }
        : {})
    }
    return { key, property, otherKey, useOtherChoice, offered, writeIn, question }
  })
  const questions = fields.map(({ question }) => question)
  const first = questions.length === 1 && !questions[0]?.multiSelect ? questions[0] : undefined
  const body = {
    kind: 'question' as const,
    question: first?.question ?? (message || questions[0]?.question || ''),
    options: first?.options ?? [],
    ...(first?.freeTextQuestionId ? { freeTextQuestionId: first.freeTextQuestionId } : {}),
    ...(first?.freeTextInput ? { freeTextInput: first.freeTextInput } : {}),
    questions,
    resolution: pendingAcpResolution
  }
  return {
    body,
    reply: (response) => {
      if (!response) {
        return { action: 'cancel' }
      }
      const answers =
        response.kind === 'answers'
          ? response.answers
          : legacyAgentSessionQuestionAnswers(body, response.optionId)
      const invalid = () =>
        new AcpRpcError(-32602, 'Question answer does not match the offered questions')
      if (!answers || !isValidAgentSessionQuestionAnswers(questions, answers)) {
        throw invalid()
      }
      const content = new Map<string, Value>()
      for (const {
        key,
        property,
        otherKey,
        useOtherChoice,
        offered,
        writeIn,
        question
      } of fields) {
        const answer = answers.find((entry) => entry.questionId === question.id)
        if (!answer) {
          throw invalid()
        }
        if (answer.optionIds.includes(SKIP)) {
          if (answer.optionIds.length !== 1 || answer.other?.trim()) {
            throw invalid()
          }
          continue
        }
        if (!offered) {
          content.set(key, textValue(property, answer.other ?? ''))
          continue
        }
        const values = answer.optionIds.flatMap((id) => {
          const choice = offered[question.options.findIndex((option) => option.id === id)]
          return choice ? [choice.const] : []
        })
        if (answer.other?.trim()) {
          if (otherKey) {
            content.set(otherKey, answer.other)
          }
          if (useOtherChoice) {
            values.push(OTHER)
          } else if (writeIn) {
            values.push(answer.other)
          }
        }
        if (question.multiSelect) {
          if (values.length > 0) {
            content.set(key, values)
          }
        } else if (values[0] !== undefined) {
          content.set(key, property.type === 'boolean' ? values[0] === 'true' : values[0])
        }
      }
      return { action: 'accept', content: Object.fromEntries(content) }
    }
  }
}
