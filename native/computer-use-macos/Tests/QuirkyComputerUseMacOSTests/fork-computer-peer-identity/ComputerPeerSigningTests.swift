import Security
import XCTest
@testable import QuirkyComputerUseMacOSCore

final class ComputerPeerSigningTests: XCTestCase {
    func testDevelopmentKeepsBundleAdmissionWithOrWithoutALocalSigner() {
        for team in [nil, "TESTTEAM01"] {
            let policy = ComputerPeerSigning(helperTeam: team, signatureFlags: 0)
            XCTAssertTrue(policy.acceptsPeer(on: -1))
        }
    }

    func testHardenedHelperRequiresVerifiedPeerSigning() {
        let policy = ComputerPeerSigning(
            helperTeam: "TESTTEAM01", signatureFlags: SecCodeSignatureFlags.runtime.rawValue
        )
        guard case .signedTeam("TESTTEAM01") = policy else {
            return XCTFail("expected the helper's own team")
        }
        XCTAssertFalse(policy.acceptsPeer(on: -1))
    }

    func testMissingSigningEvidenceDoesNotEnableDevelopmentAdmission() {
        let flags = SecCodeSignatureFlags.runtime.rawValue
        XCTAssertFalse(ComputerPeerSigning(helperTeam: nil, signatureFlags: flags).acceptsPeer(on: -1))
        XCTAssertFalse(ComputerPeerSigning(helperTeam: nil, signatureFlags: nil).acceptsPeer(on: -1))
    }
}
