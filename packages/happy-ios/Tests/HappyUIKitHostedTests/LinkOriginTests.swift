#if canImport(UIKit)
import XCTest
@testable import HappyUI

/// Settings' About rows name the build's own project: a fork build sets
/// `HappyLinkOrigin` in its Info.plist, so its GitHub row and its issues
/// page are this repository's, and its legal rows point at the copies this
/// repository carries. Every build without the key stays on upstream's.
final class LinkOriginTests: XCTestCase {
    func testTheForkNamesItsOwnRepository() {
        XCTAssertEqual(Strings.Links.github(.fork).absoluteString, "https://github.com/a-min-7/happy")
        XCTAssertEqual(Strings.Links.githubDetail(.fork), "a-min-7/happy")
        XCTAssertEqual(Strings.Links.issues(.fork).absoluteString, "https://github.com/a-min-7/happy/issues")
    }

    func testTheForkLinksTheLegalTextsItCarries() {
        XCTAssertEqual(
            Strings.Links.privacy(.fork).absoluteString,
            "https://github.com/a-min-7/happy/blob/main/docs/legal/privacy.md"
        )
        XCTAssertEqual(
            Strings.Links.terms(.fork).absoluteString,
            "https://github.com/a-min-7/happy/blob/main/docs/legal/terms.md"
        )
    }

    func testUpstreamStaysUpstream() {
        XCTAssertEqual(Strings.Links.github(.upstream).absoluteString, "https://github.com/slopus/happy")
        XCTAssertEqual(Strings.Links.githubDetail(.upstream), "slopus/happy")
        XCTAssertEqual(Strings.Links.issues(.upstream).absoluteString, "https://github.com/slopus/happy/issues")
        XCTAssertEqual(Strings.Links.privacy(.upstream).absoluteString, "https://happy.engineering/privacy/")
        XCTAssertEqual(Strings.Links.terms(.upstream).absoluteString, "https://happy.engineering/terms/")
    }

    /// A bundle with no key — this test's own — reads as upstream, never as a
    /// fork: the wrong way round would file real users' bugs in a stranger's
    /// repository.
    func testABundleWithoutTheKeyIsUpstream() {
        XCTAssertEqual(Strings.Links.Origin.current(in: Bundle(for: LinkOriginTests.self)), .upstream)
        XCTAssertEqual(Strings.Links.github(.upstream).absoluteString, Strings.Links.github().absoluteString)
    }

    /// Apple's EULA is the same document whichever project a build names.
    func testTheEulaIsApplesForBothOrigins() {
        XCTAssertEqual(
            Strings.Links.eula.absoluteString,
            "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/"
        )
    }
}
#endif
