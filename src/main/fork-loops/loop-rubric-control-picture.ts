import { randomInt } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { z } from 'zod'
import type { RubricPicture } from './loop-rubric-picture'

const COLOURS = {
  red: [220, 30, 30],
  green: [20, 160, 60],
  blue: [30, 80, 230],
  yellow: [250, 210, 20],
  black: [0, 0, 0],
  white: [255, 255, 255]
} as const
type Colour = keyof typeof COLOURS
const COLOUR_NAMES = [
  'red',
  'green',
  'blue',
  'yellow',
  'black',
  'white'
] as const satisfies Colour[]

const SQUARES = 5
const SQUARE_PIXELS = 64
// no criterion ID can start with an underscore
const CONTROL_KEY = '_control'

export const CONTROL_PICTURE_QUESTION = [
  `The last picture is not part of the work. It shows ${SQUARES} coloured squares in one row.`,
  `Add one more entry to the result line: "${CONTROL_KEY}", an array with the colours of the squares from left to right.`,
  `Use only these names: ${COLOUR_NAMES.join(', ')}.`
].join(' ')

/** Two equal squares side by side would look like one wide one. */
function drawnColours(): Colour[] {
  const drawn: Colour[] = []
  while (drawn.length < SQUARES) {
    const next = COLOUR_NAMES.filter((name) => name !== drawn.at(-1))
    drawn.push(next[randomInt(next.length)] ?? COLOUR_NAMES[0])
  }
  return drawn
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const frame = Buffer.alloc(body.length + 8)
  frame.writeUInt32BE(data.length, 0)
  body.copy(frame, 4)
  frame.writeUInt32BE(crc32(body), body.length + 4)
  return frame
}

function pngOf(colours: readonly Colour[]): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(colours.length * SQUARE_PIXELS, 0)
  header.writeUInt32BE(SQUARE_PIXELS, 4)
  // 8 bits a channel, RGB
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([
    Buffer.from([0]),
    ...colours.map((name) => Buffer.alloc(SQUARE_PIXELS * 3, Buffer.from(COLOURS[name])))
  ])
  const rows = Buffer.concat(Array.from({ length: SQUARE_PIXELS }, () => row))
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

const ControlAnswerSchema = z.array(z.string())

/**
 * A picture whose content only the host knows. A quote proves that text was read; nothing like it
 * exists for a picture, so a judge that names these colours shows that it was sent pictures at all.
 */
export function drawControlPicture(): {
  picture: RubricPicture
  isSeenIn(answers: Record<string, unknown>): boolean
} {
  const colours = drawnColours()
  return {
    picture: { mediaType: 'image/png', data: pngOf(colours).toString('base64') },
    isSeenIn: (answers) => {
      const named = ControlAnswerSchema.safeParse(answers[CONTROL_KEY])
      return (
        named.success &&
        named.data.length === colours.length &&
        named.data.every((name, at) => name.trim().toLowerCase() === colours[at])
      )
    }
  }
}
