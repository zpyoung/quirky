import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { isMap, parseDocument } from 'yaml'

export function stampDaemonProtocol(manifest, protocol) {
  if (!Number.isSafeInteger(protocol) || protocol <= 0) {
    throw new Error('Expected a positive integer daemon protocol version')
  }
  const document = parseDocument(manifest)
  if (document.errors.length > 0) {
    throw document.errors[0]
  }
  if (!isMap(document.contents) || (document.has('vendor') && !isMap(document.get('vendor')))) {
    throw new Error('Invalid update manifest or vendor metadata')
  }
  document.setIn(['vendor', 'daemonProtocolVersion'], protocol)
  return document.toString({ lineWidth: 0 })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , path, protocol] = process.argv
  writeFileSync(path, stampDaemonProtocol(readFileSync(path, 'utf8'), Number(protocol)))
}
