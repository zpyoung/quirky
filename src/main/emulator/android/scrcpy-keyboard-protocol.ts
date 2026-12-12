// Wire layout from scrcpy v2.4 ControlMessageReader, matching the deployed server.
const INJECT_KEYCODE = 0
const INJECT_TEXT = 1
const SET_CLIPBOARD = 9
const UHID_CREATE = 12
const UHID_INPUT = 13
const KEYCODE_MESSAGE_BYTES = 14
const SHIFT_META_STATE = 0x41 // META_SHIFT_ON | META_SHIFT_LEFT_ON
const LEFT_SHIFT_BIT = 0x02
const KEYBOARD_ID = 1

export const SCRCPY_INJECT_TEXT_MAX_BYTES = 300

export function encodeScrcpyKeyPress(keyCode: number, shift: boolean): Buffer {
  const pair = Buffer.alloc(2 * KEYCODE_MESSAGE_BYTES)
  pair[0] = INJECT_KEYCODE
  pair[KEYCODE_MESSAGE_BYTES] = INJECT_KEYCODE
  pair[KEYCODE_MESSAGE_BYTES + 1] = 1 // ACTION_UP follows ACTION_DOWN (0).
  pair.writeUInt32BE(keyCode, 2)
  pair.writeUInt32BE(keyCode, KEYCODE_MESSAGE_BYTES + 2)
  if (shift) {
    pair.writeUInt32BE(SHIFT_META_STATE, 10)
    pair.writeUInt32BE(SHIFT_META_STATE, KEYCODE_MESSAGE_BYTES + 10)
  }
  return pair
}

export function encodeScrcpyText(text: string, byteLength: number, paste: boolean): Buffer {
  const header = paste ? 14 : 5
  const packet = Buffer.alloc(header + byteLength)
  packet[0] = paste ? SET_CLIPBOARD : INJECT_TEXT
  if (paste) {
    // The zero sequence asks for no acknowledgement; an ACK cannot verify the app read it.
    packet[9] = 1
  }
  packet.writeUInt32BE(byteLength, header - 4)
  packet.write(text, header, byteLength, 'utf8')
  return packet
}

// A boot keyboard with modifier bits, six usage slots, and LED outputs.
const KEYBOARD_DESCRIPTOR = Buffer.from([
  0x05, 0x01, 0x09, 0x06, 0xa1, 0x01, 0x05, 0x07, 0x19, 0xe0, 0x29, 0xe7, 0x15, 0x00, 0x25, 0x01,
  0x75, 0x01, 0x95, 0x08, 0x81, 0x02, 0x75, 0x08, 0x95, 0x01, 0x81, 0x01, 0x05, 0x08, 0x19, 0x01,
  0x29, 0x05, 0x75, 0x01, 0x95, 0x05, 0x91, 0x02, 0x75, 0x03, 0x95, 0x01, 0x91, 0x01, 0x05, 0x07,
  0x19, 0x00, 0x29, 0xff, 0x15, 0x00, 0x26, 0xff, 0x00, 0x75, 0x08, 0x95, 0x06, 0x81, 0x00, 0xc0
])

function writeUhidHeader(packet: Buffer, offset: number, type: number, length: number): void {
  packet[offset] = type
  packet.writeUInt16BE(KEYBOARD_ID, offset + 1)
  packet.writeUInt16BE(length, offset + 3)
}

export function encodeScrcpyKeyboardCreate(): Buffer {
  const packet = Buffer.allocUnsafe(5 + KEYBOARD_DESCRIPTOR.length)
  writeUhidHeader(packet, 0, UHID_CREATE, KEYBOARD_DESCRIPTOR.length)
  KEYBOARD_DESCRIPTOR.copy(packet, 5)
  return packet
}

export function encodeScrcpyKeyboardPress(usage: number, shift: boolean): Buffer {
  const packet = Buffer.alloc(26)
  writeUhidHeader(packet, 0, UHID_INPUT, 8)
  writeUhidHeader(packet, 13, UHID_INPUT, 8)
  packet[5] = shift ? LEFT_SHIFT_BIT : 0
  packet[7] = usage
  return packet
}
