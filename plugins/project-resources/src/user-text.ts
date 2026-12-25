import { z } from 'zod'
import { holdsCredential } from './address-credentials'
import { ReferenceRefusal } from './reference-refusal'

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^\P{Cc}*$/u)

/** Keeps indentation, because a snippet can be code. */
const paragraphs = (max: number) =>
  z
    .string()
    .overwrite((text) =>
      text
        .replace(/\r\n?/g, '\n')
        .replace(/^(?:[ \t]*\n)+/, '')
        .trimEnd()
    )
    .min(1)
    .max(max)
    .regex(/^(?:\P{Cc}|[\n\t])*$/u)

export const labelSchema = line(200)
export const collectionNameSchema = line(100)
export const purposeSchema = line(300)
export const localNoteSchema = paragraphs(2000)
export const descriptionSchema = paragraphs(2000)
export const handoffSchema = paragraphs(2000)
export const assumptionSchema = paragraphs(1000)
export const sourceRevisionSchema = line(200)
export const snippetTextSchema = paragraphs(2000)
export const goalSchema = paragraphs(4000)

export function refuseCredentials(...texts: (string | null)[]): void {
  if (texts.some((text) => text !== null && holdsCredential(text))) {
    throw new ReferenceRefusal('credentials_refused')
  }
}
