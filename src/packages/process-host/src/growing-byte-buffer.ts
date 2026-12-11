function validLength(length: number): boolean {
  return Number.isSafeInteger(length) && length >= 0
}

export class GrowingByteBuffer {
  private bytes = Buffer.alloc(0)
  private head = 0
  private end = 0

  get byteLength(): number {
    return this.end - this.head
  }

  private view() {
    return this.bytes.subarray(this.head, this.end)
  }

  append(bytes: Buffer | Uint8Array): void {
    if (!bytes.length) {
      return
    }
    if (this.end + bytes.length > this.bytes.length) {
      const live = this.byteLength
      const needed = live + bytes.length
      if (needed <= this.bytes.length / 2) {
        this.bytes.copyWithin(0, this.head, this.end)
      } else {
        const storage = Buffer.allocUnsafe(Math.max(256, needed, 2 * this.bytes.length))
        storage.set(this.view())
        this.bytes = storage
      }
      this.head = 0
      this.end = live
    }
    this.bytes.set(bytes, this.end)
    this.end += bytes.length
  }

  appendRetainedSuffix(bytes: Buffer | Uint8Array, maxBytes: number): void {
    if (!validLength(maxBytes)) {
      throw new RangeError('Retained suffix limit must be a non-negative safe integer')
    }
    if (!maxBytes) {
      this.clear()
    } else if (bytes.length >= maxBytes) {
      this.bytes = Buffer.from(bytes.subarray(bytes.length - maxBytes))
      this.head = 0
      this.end = maxBytes
    } else {
      this.retainSuffix(maxBytes - bytes.length)
      this.append(bytes)
    }
  }

  indexOfByte(value: number, byteOffset = 0): number {
    return this.view().indexOf(value, byteOffset)
  }

  takePrefixString(byteLength: number, encoding: BufferEncoding = 'utf8'): string {
    this.checkPrefix(byteLength)
    const text = this.bytes.toString(encoding, this.head, this.head + byteLength)
    this.discardPrefix(byteLength)
    return text
  }

  private checkPrefix(length: number) {
    if (!validLength(length) || length > this.byteLength) {
      throw new RangeError('Prefix length exceeds retained bytes')
    }
  }

  discardPrefix(byteLength: number): void {
    this.checkPrefix(byteLength)
    this.head += byteLength
    if (this.head === this.end) {
      this.head = this.end = 0
    }
  }

  retainSuffix(maxBytes: number): void {
    if (!validLength(maxBytes)) {
      throw new RangeError('Suffix limit must be a non-negative safe integer')
    }
    this.discardPrefix(Math.max(0, this.byteLength - maxBytes))
  }

  toString(encoding: BufferEncoding = 'utf8'): string {
    return this.view().toString(encoding)
  }

  toBuffer(): Buffer {
    return Buffer.from(this.view())
  }

  takeString(encoding: BufferEncoding = 'utf8'): string {
    const text = this.toString(encoding)
    this.clear()
    return text
  }

  takeBuffer(): Buffer {
    const released = this.view()
    this.clear()
    return released
  }

  clear(): void {
    this.bytes = Buffer.alloc(0)
    this.head = this.end = 0
  }
}
