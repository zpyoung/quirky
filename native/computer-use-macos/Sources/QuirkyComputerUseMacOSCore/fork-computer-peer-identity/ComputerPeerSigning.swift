import Darwin
import Foundation
import Security

public enum ComputerPeerSigning: Sendable {
    case development
    case signedTeam(String)
    case unavailable

    public static let helper: ComputerPeerSigning = {
        var code: SecCode?
        var staticCode: SecStaticCode?
        var info: CFDictionary?
        guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
              SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
              SecCodeCopySigningInformation(
                  staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info
              ) == errSecSuccess,
              let details = info as? [String: Any]
        else {
            return .unavailable
        }
        return ComputerPeerSigning(
            helperTeam: details[kSecCodeInfoTeamIdentifier as String] as? String,
            signatureFlags: (details[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value
        )
    }()

    init(helperTeam: String?, signatureFlags: UInt32?) {
        guard let signatureFlags else {
            self = .unavailable
            return
        }
        // Development helpers can be locally signed while their Electron peer is ad hoc.
        guard signatureFlags & SecCodeSignatureFlags.runtime.rawValue != 0 else {
            self = .development
            return
        }
        guard let helperTeam, !helperTeam.isEmpty else {
            self = .unavailable
            return
        }
        self = .signedTeam(helperTeam)
    }

    public func acceptsPeer(on fileDescriptor: Int32) -> Bool {
        switch self {
        case .development:
            return true
        case .unavailable:
            return false
        case let .signedTeam(team):
            return Self.verifyPeer(on: fileDescriptor, team: team)
        }
    }

    private static func verifyPeer(on fileDescriptor: Int32, team: String) -> Bool {
        var token = audit_token_t()
        let size = MemoryLayout<audit_token_t>.size
        var length = socklen_t(size)
        guard getsockopt(fileDescriptor, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &length) == 0,
              length == socklen_t(size)
        else {
            return false
        }
        let attributes = [kSecGuestAttributeAudit as String: Data(bytes: &token, count: size)] as CFDictionary
        let source = "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\""
        var requirement: SecRequirement?
        var code: SecCode?
        guard SecRequirementCreateWithString(source as CFString, [], &requirement) == errSecSuccess,
              let requirement,
              SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess,
              let code
        else {
            return false
        }
        return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
    }
}
