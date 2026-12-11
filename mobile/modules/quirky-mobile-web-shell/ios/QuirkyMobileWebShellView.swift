import ExpoModulesCore
import UIKit

internal final class MobileWebShellBridgeDeliveryFailedException: GenericException<String>,
  @unchecked Sendable {
  override var reason: String {
    "The mobile web shell bridge could not deliver a message: \(param)"
  }
}

internal final class MobileWebShellBridgeUnavailableException: Exception, @unchecked Sendable {
  override var reason: String {
    "The mobile web shell bridge is not installed on this view"
  }
}

internal final class MobileWebShellBridgeMessageTooLargeException: GenericException<Int>,
  @unchecked Sendable {
  override var reason: String {
    "A bridge message of \(param) bytes exceeds the \(MobileWebShellBridge.maxMessageByteCount) byte cap"
  }
}

final class QuirkyMobileWebShellView: ExpoView {
  let onLoadState = EventDispatcher()
  let onBridgeMessage = EventDispatcher()
  let onExternalNavigation = EventDispatcher()

  private var generationDirectory = ""
  private var sessionId = ""
  private var bridgeEnabled = false
  private var applied: MobileWebShellAppliedProps?
  private var document: MobileWebShellDocument?

  func setGenerationDirectory(_ value: String) {
    generationDirectory = value
  }

  func setSessionId(_ value: String) {
    sessionId = value
  }

  func setBridgeEnabled(_ value: Bool) {
    bridgeEnabled = value
  }

  func propsDidUpdate(spare: MobileWebShellSpare) {
    let next = MobileWebShellAppliedProps(
      generationDirectory: generationDirectory,
      sessionId: sessionId,
      bridgeEnabled: bridgeEnabled
    )
    guard applied?.matches(next) != true else { return }
    applied = next
    document?.destroy()
    let adopted = bridgeEnabled && MobileWebShellOrigin.isValidSessionId(sessionId)
      ? spare.take(directory: generationDirectory)
      : nil
    let current = adopted ?? MobileWebShellDocument(originId: sessionId, bridgeEnabled: bridgeEnabled)
    document = current
    current.attach(
      to: self,
      load: { [weak self] emission in
        var payload = ["state": emission.state]
        if let reason = emission.reason { payload["reason"] = reason }
        self?.onLoadState(payload)
      },
      bridge: { [weak self] json in self?.onBridgeMessage(["json": json]) },
      navigate: { [weak self] url in self?.onExternalNavigation(["url": url]) }
    )
    if adopted == nil { current.load(generationDirectory: generationDirectory) }
  }

  func prewarmNextPage(spare: MobileWebShellSpare) {
    guard window != nil, let props = applied, props.bridgeEnabled, document?.canAdopt == true else {
      return
    }
    spare.prewarm(directory: props.generationDirectory)
  }

  func postBridgeMessage(_ json: String, promise: Promise) throws {
    guard let document else { throw MobileWebShellBridgeUnavailableException() }
    do {
      try document.postBridgeMessage(json) { result in
        switch result {
        case .success:
          promise.resolve()
        case .failure(let error):
          promise.reject(MobileWebShellBridgeDeliveryFailedException(error.localizedDescription))
        }
      }
    } catch MobileWebShellDocumentError.bridgeUnavailable {
      throw MobileWebShellBridgeUnavailableException()
    } catch MobileWebShellDocumentError.messageTooLarge(let count) {
      throw MobileWebShellBridgeMessageTooLargeException(count)
    }
  }

  override func prepareForRecycle() {
    document?.destroy()
    document = nil
    applied = nil
    generationDirectory = ""
    sessionId = ""
    bridgeEnabled = false
    super.prepareForRecycle()
  }
}
