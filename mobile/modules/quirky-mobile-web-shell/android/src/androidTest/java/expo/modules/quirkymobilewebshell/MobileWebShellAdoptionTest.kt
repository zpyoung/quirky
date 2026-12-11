package expo.modules.quirkymobilewebshell

import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MobileWebShellAdoptionTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val context = instrumentation.targetContext

  @Test
  fun adoptsDetachedRendererWithoutReloadOrReplayingOrdinaryFrames() {
    val root = File(context.cacheDir, UUID.randomUUID().toString())
    val directory = generation(root, "host-a/build-a")
    lateinit var parent: FrameLayout
    lateinit var cold: MobileWebShellDocument
    lateinit var warm: MobileWebShellDocument
    val prepared = CountDownLatch(1)
    var warmLoaded = false
    instrumentation.runOnMainSync {
      parent = FrameLayout(context)
      cold = MobileWebShellDocument(context, "cold-check", bridgeEnabled = true)
      warm = MobileWebShellDocument(context, "warm-check", bridgeEnabled = true)
    }
    try {
      val coldResult = handshake(cold, parent, directory)
      assertEquals(mobileWebShellOriginHost("cold-check"), coldResult.origin)
      assertEquals("loading", coldResult.load.first())
      assertTrue(coldResult.frames.contains("notice"))
      instrumentation.runOnMainSync {
        cold.destroy()
        warm.load(directory) {
          warmLoaded = it
          prepared.countDown()
        }
      }
      assertTrue("detached document did not load", prepared.await(15, TimeUnit.SECONDS))
      assertTrue("detached document failed to prepare", warmLoaded)
      instrumentation.runOnMainSync {
        try {
          warm.postBridgeMessage("probe")
          fail("a detached document accepted a host message")
        } catch (_: MobileWebShellBridgeUnavailableException) {
        }
      }
      val warmResult = handshake(warm, parent)
      assertEquals(mobileWebShellOriginHost("warm-check"), warmResult.origin)
      assertEquals(listOf("ready"), warmResult.load)
      assertEquals(listOf("ready", "probe"), warmResult.frames)
    } finally {
      instrumentation.runOnMainSync {
        cold.destroy()
        warm.destroy()
        assertEquals(0, parent.childCount)
      }
      root.deleteRecursively()
    }
  }

  @Test
  fun transfersOnlyOneMatchingGenerationAndDropsFailedOrClearedSpares() {
    val root = File(context.cacheDir, UUID.randomUUID().toString())
    val first = generation(root, "host-a/build-a")
    val otherBuild = generation(root, "host-a/build-b")
    val otherHost = generation(root, "host-b/build-a")
    val spare = MobileWebShellSpare()
    try {
      instrumentation.runOnMainSync {
        for (mismatch in listOf(otherBuild, otherHost)) {
          spare.prewarm(first, context)
          assertNull(spare.take(mismatch, context))
          assertNull(spare.take(first, context))
        }
        spare.prewarm(first, context)
        val taken = checkNotNull(spare.take(first, context))
        try {
          assertNull(spare.take(first, context))
        } finally {
          taken.destroy()
        }
        spare.prewarm(first, context)
        spare.clear()
        assertNull(spare.take(first, context))
        val unreadable = File(root, "missing").path
        spare.prewarm(unreadable, context)
        assertNull(spare.take(unreadable, context))
      }
    } finally {
      instrumentation.runOnMainSync { spare.clear() }
      root.deleteRecursively()
    }
  }

  private data class Handshake(val origin: String, val load: List<String>, val frames: List<String>)

  private fun handshake(
    document: MobileWebShellDocument,
    parent: FrameLayout,
    coldDirectory: String? = null
  ): Handshake {
    val complete = CountDownLatch(1)
    val load = mutableListOf<String>()
    val frames = mutableListOf<String>()
    var result: Handshake? = null
    var failure: String? = null
    instrumentation.runOnMainSync {
      document.attach(parent, { emission ->
        load.add(emission.state)
        if (emission.reason != null) {
          failure = emission.reason
          complete.countDown()
        }
      }, { json ->
        val frame = JSONObject(json)
        val type = frame.getString("type")
        frames.add(type)
        if (type == "ready") {
          try {
            document.postBridgeMessage("probe")
          } catch (error: Exception) {
            failure = error.message
            complete.countDown()
          }
        } else if (type == "probe") {
          result = Handshake(frame.getString("origin"), load.toList(), frames.toList())
          complete.countDown()
        }
      }, {})
      if (coldDirectory != null) document.load(coldDirectory)
    }
    assertTrue("bridge did not finish", complete.await(15, TimeUnit.SECONDS))
    return checkNotNull(result) { failure ?: "bridge did not reply" }
  }

  private fun generation(root: File, path: String): String {
    val directory = File(root, path)
    check(directory.mkdirs())
    File(directory, "manifest.json").writeText(
      """{"schemaVersion":1,"entrypoint":"index.html","assets":[{"path":"index.html","contentType":"text/html; charset=utf-8"},{"path":"page.js","contentType":"text/javascript"}]}"""
    )
    File(directory, "index.html").writeText("""<!doctype html><script defer src="page.js"></script>""")
    File(directory, "page.js").writeText(
      """
      const send = type => quirkyBridge.postMessage(JSON.stringify({ type, origin: location.hostname }));
      quirkyBridge.onmessage = ({ data }) => send(data);
      send('notice');
      send('ready');
      """.trimIndent()
    )
    return directory.path
  }
}
