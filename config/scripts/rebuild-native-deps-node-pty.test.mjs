import { removeTreeSync } from '../../src/shared/tree-removal'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  mkTempProject,
  runRebuildScript,
  writeFakeElectronRebuild,
  writeFakeLoadableNodePty,
  writeFakeUsableElectronPackage,
  writeNodePtyPatchFile,
  writePatchedNodePtyBuildArtifacts
} from './rebuild-native-deps-test-fixtures.mjs'

describe('rebuild-native-deps patched node-pty rebuild', () => {
  it('rebuilds when Electron can load node-pty but patched build artifacts are missing', () => {
    const projectDir = mkTempProject()

    try {
      const rebuildLogPath = join(projectDir, 'electron-rebuild.log')
      writeFakeUsableElectronPackage(projectDir)
      writeFakeElectronRebuild(projectDir, { logPathEnv: 'QUIRKY_REBUILD_TEST_LOG' })
      writeFakeLoadableNodePty(projectDir)
      writeNodePtyPatchFile(projectDir)

      const result = runRebuildScript(projectDir, {
        QUIRKY_REBUILD_TEST_LOG: rebuildLogPath
      })

      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain(
        'Patched node-pty build artifacts are missing; rebuilding from source.'
      )

      const rebuildCall = JSON.parse(readFileSync(rebuildLogPath, 'utf8').trim())
      expect(rebuildCall.onlyModules).toEqual(['node-pty'])
      expect(rebuildCall.ignoreModules).toEqual(['cpu-features'])
      expect(rebuildCall.force).toBe(true)
    } finally {
      removeTreeSync(projectDir)
    }
  })

  it('keeps the Electron load-probe fast path once patched node-pty artifacts exist', () => {
    const projectDir = mkTempProject()

    try {
      const rebuildLogPath = join(projectDir, 'electron-rebuild.log')
      writeFakeUsableElectronPackage(projectDir)
      writeFakeElectronRebuild(projectDir, { logPathEnv: 'QUIRKY_REBUILD_TEST_LOG' })
      writeFakeLoadableNodePty(projectDir, { nativeDir: '../build/Release/' })
      writeNodePtyPatchFile(projectDir)
      writePatchedNodePtyBuildArtifacts(projectDir)

      const result = runRebuildScript(projectDir, {
        QUIRKY_REBUILD_TEST_LOG: rebuildLogPath
      })

      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('Native modules already load in Electron; skipping rebuild.')
      expect(existsSync(rebuildLogPath)).toBe(false)
    } finally {
      removeTreeSync(projectDir)
    }
  })

  it('rebuilds when patched artifacts exist but Electron falls back to node-pty prebuilds', () => {
    const projectDir = mkTempProject()

    try {
      const rebuildLogPath = join(projectDir, 'electron-rebuild.log')
      writeFakeUsableElectronPackage(projectDir)
      writeFakeElectronRebuild(projectDir, { logPathEnv: 'QUIRKY_REBUILD_TEST_LOG' })
      writeFakeLoadableNodePty(projectDir, { nativeDir: '../prebuilds/darwin-arm64/' })
      writeNodePtyPatchFile(projectDir)
      writePatchedNodePtyBuildArtifacts(projectDir)

      const result = runRebuildScript(projectDir, {
        QUIRKY_REBUILD_TEST_LOG: rebuildLogPath
      })

      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('Rebuilding failed native modules: node-pty')
      expect(result.stdout).toContain("expected build/Release so Quirky's node-pty patch is active")

      const rebuildCall = JSON.parse(readFileSync(rebuildLogPath, 'utf8').trim())
      expect(rebuildCall.onlyModules).toEqual(['node-pty'])
      expect(rebuildCall.force).toBe(true)
    } finally {
      removeTreeSync(projectDir)
    }
  })
})
