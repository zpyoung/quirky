import { useMemo, useState } from 'react'
import { Modal, Pressable, Text, TextInput, View } from 'react-native'
import type { z } from 'zod'
import { commitIndexForHeadLine } from '../../../src/shared/git-blame-range'
import { MOBILE_GRAPH_RUNTIME_CAPABILITY } from '../../../src/shared/source-control-runtime-capabilities'
import type { RpcClient } from '../transport/rpc-client'
import { formatCommitTime } from '../source-control/mobile-git-history'
import { mobileBlameRead, type mobileBlameSchema } from '../source-control/mobile-blame-operation'
import { mobileScmRead } from '../source-control/mobile-scm-operations'
import { buildMobileDiffLines } from '../session/mobile-diff-lines'
import { useOptionalHostProtocolGates } from '../components/host-protocol-gates-context'
import { filePreviewStyles as styles } from './mobile-file-preview-styles'
import { styles as scmStyles } from '../source-control/mobile-source-control-styles'
import { MobileGitGraph } from '../source-control/MobileGitGraph'

type Blame = z.output<typeof mobileBlameSchema>

export function MobileFileBlame({
  client,
  worktreeId,
  relativePath,
  content,
  initialLine = 1
}: {
  client: RpcClient
  worktreeId: string
  relativePath: string
  content: string
  initialLine?: number
}) {
  const [line, setLine] = useState(String(initialLine))
  const [loaded, setLoaded] = useState<{
    client: RpcClient
    blame: Blame
    repositoryPath?: string
  } | null>(null)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)
  const [commit, setCommit] = useState<string | null>(null)
  const [ageReference] = useState(Date.now)
  const gates = useOptionalHostProtocolGates()
  const folderWorkspaceId = worktreeId.startsWith('folder:')
    ? worktreeId.slice('folder:'.length)
    : null
  const currentBlame = loaded?.client === client ? loaded.blame : null
  const diffLines = useMemo(
    () =>
      currentBlame?.kind === 'ready' && currentBlame.headText !== content
        ? buildMobileDiffLines(currentBlame.headText, content).lines
        : null,
    [content, currentBlame]
  )
  const lineNumber = /^\d+$/.test(line) ? Number(line) : 0
  const mapping = diffLines?.find((entry) => entry.newLineNumber === lineNumber)
  const headLine = diffLines ? mapping?.oldLineNumber : lineNumber
  const attribution =
    currentBlame?.kind === 'ready' && headLine && Number.isSafeInteger(headLine)
      ? currentBlame.commits[commitIndexForHeadLine(currentBlame.ranges, headLine - 1)]
      : undefined
  const graphTarget = folderWorkspaceId
    ? loaded?.repositoryPath
      ? { folderWorkspaceId, repositoryPath: loaded.repositoryPath }
      : null
    : { worktree: `id:${worktreeId}` }

  const load = async () => {
    setOpened(true)
    setError(null)
    setReading(true)
    try {
      if (folderWorkspaceId) {
        const result = mobileScmRead.interpret(
          await mobileScmRead.request(client, {
            target: { folderWorkspaceId },
            command: { kind: 'blame-file', filePath: relativePath }
          })
        )
        if (result.kind !== 'blame-file') {
          throw new Error('The workspace host did not return blame.')
        }
        setLoaded({ client, blame: result.blame, repositoryPath: result.repositoryPath })
      } else {
        const blame = mobileBlameRead.interpret(
          await mobileBlameRead.request(client, {
            worktree: `id:${worktreeId}`,
            filePath: relativePath
          })
        )
        setLoaded({ client, blame })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load blame for this file.')
    } finally {
      setReading(false)
    }
  }
  return (
    <View style={scmStyles.summaryCard}>
      {!opened ? (
        <Pressable
          accessibilityRole="button"
          style={scmStyles.bulkButton}
          onPress={() => void load()}
        >
          <Text style={scmStyles.bulkButtonText}>Line blame</Text>
        </Pressable>
      ) : null}
      {opened ? (
        <>
          <View style={scmStyles.rowActions}>
            <TextInput
              style={scmStyles.commitInput}
              value={line}
              onChangeText={setLine}
              keyboardType="number-pad"
              accessibilityLabel="Line number for blame"
            />
            <Pressable
              accessibilityRole="button"
              disabled={reading}
              style={scmStyles.bulkButton}
              onPress={() => void load()}
            >
              <Text style={scmStyles.bulkButtonText}>
                {reading ? 'Loading blame…' : 'Refresh blame'}
              </Text>
            </Pressable>
          </View>
          {error ? (
            <Text style={styles.saveErrorText} accessibilityRole="alert">
              {error}
            </Text>
          ) : null}
          {attribution ? (
            <>
              <Text style={styles.meta}>
                Line {lineNumber}: {attribution.author} ·{' '}
                {formatCommitTime(attribution.authorTime, ageReference)}
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={!graphTarget}
                style={scmStyles.bulkButton}
                onPress={() => setCommit(attribution.oid)}
              >
                <Text style={scmStyles.bulkButtonText} numberOfLines={1}>
                  {attribution.summary || attribution.oid.slice(0, 12)}
                </Text>
              </Pressable>
            </>
          ) : currentBlame ? (
            <Text style={styles.meta}>
              {mapping?.kind === 'add'
                ? 'This line is not committed.'
                : 'No blame is available for this line.'}
            </Text>
          ) : null}
        </>
      ) : null}
      {commit && graphTarget ? (
        <Modal visible onRequestClose={() => setCommit(null)}>
          <MobileGitGraph
            client={client}
            target={graphTarget}
            initialCommit={commit}
            onBack={() => setCommit(null)}
            mutationsEnabled={
              gates?.hostCapabilities.includes(MOBILE_GRAPH_RUNTIME_CAPABILITY) === true
            }
          />
        </Modal>
      ) : null}
    </View>
  )
}
