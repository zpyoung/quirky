import Foundation
import UIKit
import WebKit

private enum CheckFailure: Error {
  case failed(String)
}

@main final class MobileWebShellAdoptionApp: UIResponder, UIApplicationDelegate {
  private typealias Handshake = (origin: String, load: [String], frames: [String])
  var window: UIWindow?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    let window = UIWindow(frame: UIScreen.main.bounds)
    let controller = UIViewController()
    window.rootViewController = controller
    self.window = window
    window.addSubview(controller.view)
    Task { @MainActor in
      do {
        let startup = limit(seconds: 180, "WebKit did not start")
        try await startWebKit()
        startup.cancel()
        limit(seconds: 60, "WebView adoption timed out")
        try await run(in: controller.view)
        print("Mobile WebView adoption passed")
        exit(0)
      } catch {
        print("WebView adoption failed: \(error)")
        exit(1)
      }
    }
    return true
  }

  @discardableResult
  private func limit(seconds: Double, _ message: String) -> DispatchWorkItem {
    let item = DispatchWorkItem {
      print(message)
      exit(1)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: item)
    return item
  }

  /// Loads a plain page first. A freshly booted simulator can take over a minute to start WebKit,
  /// which would otherwise use up the time allowed for the module's own checks.
  @MainActor private func startWebKit() async throws {
    let started = Date()
    let view = WKWebView()
    view.loadHTMLString("<p>started</p>", baseURL: nil)
    while (try? await view.evaluateJavaScript("document.body.innerText")) as? String != "started" {
      try await Task.sleep(nanoseconds: 100_000_000)
    }
    print("WebKit started in \(Int(Date().timeIntervalSince(started))) s")
  }

  @MainActor private func run(in parent: UIView) async throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let first = try generation(in: root, path: "host-a/build-a")
    let otherBuild = try generation(in: root, path: "host-a/build-b")
    let otherHost = try generation(in: root, path: "host-b/build-a")

    print("Checking cold WebView")
    let cold = MobileWebShellDocument(originId: "cold-check", bridgeEnabled: true)
    let coldResult = try await handshake(cold, in: parent, coldDirectory: first)
    try check(coldResult.origin == "cold-check", "cold document did not own its origin")
    try check(coldResult.load.first == "loading", "cold document did not start a new load")
    try check(coldResult.frames.contains("notice"), "fixture did not emit its ordinary frame")
    cold.destroy()

    print("Preparing detached WebView")
    let warm = MobileWebShellDocument(originId: "warm-check", bridgeEnabled: true)
    let prepared = await withCheckedContinuation { continuation in
      warm.load(generationDirectory: first) { continuation.resume(returning: $0) }
    }
    try check(prepared, "detached document did not load")
    do {
      try warm.postBridgeMessage("probe") { _ in }
      throw CheckFailure.failed("a detached document accepted a host message")
    } catch MobileWebShellDocumentError.bridgeUnavailable {}
    print("Adopting prepared WebView")
    let warmResult = try await handshake(warm, in: parent)
    try check(warmResult.origin == "warm-check", "adoption replaced the document origin")
    try check(warmResult.load == ["ready"], "adoption started another load")
    try check(warmResult.frames == ["ready", "probe"], "adoption replayed a non-ready frame")
    warm.destroy()
    try check(parent.subviews.isEmpty, "destroy left a renderer attached")

    let spare = MobileWebShellSpare()
    for mismatch in [otherBuild, otherHost] {
      spare.prewarm(directory: first)
      try check(spare.take(directory: mismatch) == nil, "adopted a different generation")
      try check(spare.take(directory: first) == nil, "retained a superseded generation")
    }
    spare.prewarm(directory: first)
    guard let taken = spare.take(directory: first) else {
      throw CheckFailure.failed("matching spare was not transferred")
    }
    try check(spare.take(directory: first) == nil, "transferred one renderer twice")
    taken.destroy()
    spare.prewarm(directory: first)
    spare.clear()
    try check(spare.take(directory: first) == nil, "clear left a spare available")
    let unreadable = root.appendingPathComponent("missing").path
    spare.prewarm(directory: unreadable)
    try check(spare.take(directory: unreadable) == nil, "transferred a failed renderer")
  }

  @MainActor private func handshake(
    _ document: MobileWebShellDocument,
    in parent: UIView,
    coldDirectory: String? = nil
  ) async throws -> Handshake {
    try await withCheckedThrowingContinuation { continuation in
      var load: [String] = []
      var frames: [String] = []
      var requested = false
      var complete = false
      func finish(_ result: Result<Handshake, Error>) {
        guard !complete else { return }
        complete = true
        continuation.resume(with: result)
      }
      document.attach(to: parent, load: { emission in
        print("WebView: \(emission.state)")
        load.append(emission.state)
        if let reason = emission.reason { finish(.failure(CheckFailure.failed(reason))) }
      }, bridge: { json in
        guard let frame = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: String],
          let type = frame["type"], let origin = frame["origin"] else { return }
        if type == "ready" {
          guard !requested else { return }
          requested = true
          frames.append(type)
          do {
            try document.postBridgeMessage("probe") { result in
              if case .failure(let error) = result { finish(.failure(error)) }
            }
          } catch { finish(.failure(error)) }
        } else if type == "probe" {
          frames.append(type)
          finish(.success((origin, load, frames)))
        } else {
          frames.append(type)
        }
      }, navigate: { _ in })
      if let coldDirectory { document.load(generationDirectory: coldDirectory) }
    }
  }

  private func generation(in root: URL, path: String) throws -> String {
    let directory = root.appendingPathComponent(path, isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let files = [
      "manifest.json": #"{"schemaVersion":1,"entrypoint":"index.html","assets":[{"path":"index.html","contentType":"text/html; charset=utf-8"},{"path":"page.js","contentType":"text/javascript"}]}"#,
      "index.html": #"<!doctype html><script defer src="page.js"></script>"#,
      "page.js": """
        const send = type => quirkyBridge.postMessage(JSON.stringify({ type, origin: location.hostname }));
        let retry;
        quirkyBridge.onmessage = ({ data }) => { clearInterval(retry); send(data); };
        window.addEventListener('load', () => {
          send('notice');
          send('ready');
          retry = setInterval(() => send('ready'), 100);
        }, { once: true });
        """
    ]
    for (file, contents) in files {
      try contents.write(to: directory.appendingPathComponent(file), atomically: true, encoding: .utf8)
    }
    return directory.path
  }

  private func check(_ condition: @autoclosure () -> Bool, _ message: String) throws {
    guard condition() else { throw CheckFailure.failed(message) }
  }
}
