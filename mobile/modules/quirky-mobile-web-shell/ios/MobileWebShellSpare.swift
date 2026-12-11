import Foundation
import Security

/// A single detached renderer per Expo runtime. The verified directory names both host and build.
final class MobileWebShellSpare {
  private var entry: (directory: String, document: MobileWebShellDocument)?
  private var expiration: DispatchWorkItem?

  @MainActor
  func prewarm(directory: String) {
    if let entry, entry.directory == directory, entry.document.canAdopt { return }
    clear()
    var random = Data(count: 32)
    let status = random.withUnsafeMutableBytes { bytes in
      guard let base = bytes.baseAddress else { return errSecParam }
      return SecRandomCopyBytes(kSecRandomDefault, bytes.count, base)
    }
    guard status == errSecSuccess else { return }
    let originId = random.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    let document = MobileWebShellDocument(originId: originId, bridgeEnabled: true)
    entry = (directory, document)
    let expire = DispatchWorkItem { [weak self] in self?.clear() }
    expiration = expire
    DispatchQueue.main.asyncAfter(deadline: .now() + 30, execute: expire)
    document.load(generationDirectory: directory) { [weak self, weak document] prepared in
      guard !prepared else { return }
      DispatchQueue.main.async {
        guard let self, let document, self.entry?.document === document else { return }
        self.clear()
      }
    }
  }

  @MainActor
  func take(directory: String) -> MobileWebShellDocument? {
    guard let current = entry else { return nil }
    expiration?.cancel()
    expiration = nil
    entry = nil
    if current.directory == directory && current.document.canAdopt { return current.document }
    current.document.destroy()
    return nil
  }

  @MainActor
  func clear() {
    expiration?.cancel()
    expiration = nil
    let current = entry
    entry = nil
    current?.document.destroy()
  }
}
