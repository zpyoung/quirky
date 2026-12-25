import { z } from 'zod'
import { ReferenceRefusal } from '../reference-refusal'

const positionSchema = z.tuple([
  z.int().nonnegative(),
  z.int().nonnegative(),
  z.string().min(1).max(100)
])
export type PagePosition = z.infer<typeof positionSchema>

export function writePageCursor(position: PagePosition): string {
  return Buffer.from(JSON.stringify(position)).toString('base64url')
}

export function readPageCursor(cursor: string): PagePosition {
  try {
    return positionSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')))
  } catch {
    throw new ReferenceRefusal('invalid_cursor')
  }
}
