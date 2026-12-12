package expo.modules.quirkymobilewebshell

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val STAGED_PACKAGE = "com.example.quirky"
private const val STAGED_AUTHORITY = "com.example.quirky.FileSystemFileProvider"
private const val HANDOFF_DIRECTORY = "quirky-file-handoff"
private const val PDF_DIRECTORY = "quirky-pdf"

class MobileWebShellStagedFileTest {
  @get:Rule val temporary = TemporaryFolder()

  private lateinit var cache: File
  private lateinit var stagedFile: File
  private lateinit var spacedFile: File
  private lateinit var plusFile: File
  private lateinit var pdfFile: File

  @Before
  fun setUp() {
    cache = temporary.newFolder("cache")
    val handoffFolder = File(cache, "quirky-file-handoff/1234")
    handoffFolder.mkdirs()
    stagedFile = File(handoffFolder, "report.xlsx").apply { writeText("x") }
    spacedFile = File(handoffFolder, "my report.xlsx").apply { writeText("x") }
    plusFile = File(handoffFolder, "a+b.xlsx").apply { writeText("x") }
    val pdfFolder = File(cache, "quirky-pdf/1234")
    pdfFolder.mkdirs()
    pdfFile = File(pdfFolder, "paper.pdf").apply { writeText("x") }
    File(cache, "secret.xlsx").writeText("x")
    File(temporary.root, "outside.xlsx").writeText("x")
    val outsideFolder = temporary.newFolder("outside")
    val outsideTarget = File(outsideFolder, "linked.xlsx").apply { writeText("x") }
    Files.createSymbolicLink(File(handoffFolder, "linked.xlsx").toPath(), outsideTarget.toPath())
  }

  private fun resolve(
    encodedPath: String?,
    scheme: String? = "content",
    authority: String? = STAGED_AUTHORITY,
    stagedDirectory: String = HANDOFF_DIRECTORY
  ) = resolveMobileWebShellStagedFile(
    scheme = scheme,
    authority = authority,
    encodedPath = encodedPath,
    packageName = STAGED_PACKAGE,
    cacheDir = cache,
    stagedDirectory = stagedDirectory
  )

  private fun uri(path: String) = "/cached_expo_files/" + path

  @Test
  fun `resolves a staged handoff file and a staged pdf under its own folder`() {
    assertEquals(
      stagedFile.canonicalFile,
      resolve(uri("quirky-file-handoff/1234/report.xlsx"))
    )
    assertEquals(
      pdfFile.canonicalFile,
      resolve(uri("quirky-pdf/1234/paper.pdf"), stagedDirectory = PDF_DIRECTORY)
    )
  }

  @Test
  fun `decodes percent escapes without turning a literal plus into a space`() {
    assertEquals(
      spacedFile.canonicalFile,
      resolve(uri("quirky-file-handoff/1234/my%20report.xlsx"))
    )
    assertEquals(
      plusFile.canonicalFile,
      resolve(uri("quirky-file-handoff/1234/a+b.xlsx"))
    )
  }

  @Test
  fun `refuses a staged file from the other folder`() {
    assertNull(resolve(uri("quirky-pdf/1234/paper.pdf")))
    assertNull(
      resolve(uri("quirky-file-handoff/1234/report.xlsx"), stagedDirectory = PDF_DIRECTORY)
    )
  }

  @Test
  fun `refuses a uri that is not this app's staged content`() {
    val path = uri("quirky-file-handoff/1234/report.xlsx")
    assertNull(resolve(path, scheme = "file"))
    assertNull(resolve(path, scheme = null))
    assertNull(resolve(path, authority = "com.example.other.FileSystemFileProvider"))
    assertNull(resolve(path, authority = null))
    assertNull(resolve(path, authority = "com.example.quirky.files"))
    assertNull(resolve(null))
  }

  @Test
  fun `refuses a path outside the staged prefix`() {
    assertNull(resolve("/quirky-file-handoff/1234/report.xlsx"))
    assertNull(resolve("cached_expo_files/quirky-file-handoff/1234/report.xlsx"))
    assertNull(resolve("/cached_expo_files_evil/quirky-file-handoff/1234/report.xlsx"))
    assertNull(resolve("/cached_expo_files/"))
    assertNull(resolve("/cached_expo_files/quirky-file-handoff/"))
  }

  @Test
  fun `refuses traversal and symlink escapes that leave the staged folder`() {
    assertNull(resolve(uri("quirky-file-handoff/1234/../../secret.xlsx")))
    assertNull(resolve(uri("quirky-file-handoff/1234/%2e%2e/%2e%2e/secret.xlsx")))
    assertNull(resolve(uri("quirky-file-handoff/1234/../../../outside.xlsx")))
    assertNull(resolve(uri("quirky-file-handoff/1234/linked.xlsx")))
  }

  @Test
  fun `refuses a missing file and a directory`() {
    assertNull(resolve(uri("quirky-file-handoff/1234/missing.xlsx")))
    assertNull(resolve(uri("quirky-file-handoff/1234")))
    assertNull(resolve(uri("quirky-file-handoff")))
  }
}
