const { closeSync, openSync, readSync } = require('node:fs')

// Mach-O thin and fat headers, in both byte orders and word sizes.
const MACH_O_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca
])
const header = Buffer.alloc(4)

function isMachO(path) {
  const fd = openSync(path, 'r')
  try {
    return readSync(fd, header, 0, 4, 0) === 4 && MACH_O_MAGICS.has(header.readUInt32BE())
  } finally {
    closeSync(fd)
  }
}

module.exports = { isMachO }
