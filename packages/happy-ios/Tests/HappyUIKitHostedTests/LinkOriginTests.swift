#if canImport(UIKit)
import XCTest
@testable import HappyUI

/// Settings' About rows name the build's own project: a fork build sets
/// `HappyLinkOrigin` in its Info.plist, so its GitHub row and its issues
/// page are this repository's, and its Privacy Policy and Terms rows open
/// the documents this repository carries. Every build without the key stays
/// on upstream's.
final class LinkOriginTests: XCTestCase {
    func testTheForkNamesItsOwnRepository() {
        XCTAssertEqual(Strings.Links.github(.fork).absoluteString, "https://github.com/a-min-7/happy")
        XCTAssertEqual(Strings.Links.githubDetail(.fork), "a-min-7/happy")
        XCTAssertEqual(Strings.Links.issues(.fork).absoluteString, "https://github.com/a-min-7/happy/issues")
    }

    func testTheForkLinksTheLegalTextsItCarries() {
        // PRIVACY.md is the repository's own policy; the terms are the copy
        // it carries, since it has none.
        XCTAssertEqual(
            Strings.Links.privacy(.fork).absoluteString,
            "https://github.com/a-min-7/happy/blob/main/PRIVACY.md"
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

    /// The real plists, read as the build reads them: the selfhost one names
    /// the fork, the shipped ones name nothing. Without this, the key's name
    /// or its value could drift from the code and every other test would
    /// stay green while selfhost fell back to upstream.
    func testThePlistsResolveAsBuilt() throws {
        func info(_ name: String) throws -> [String: Any] {
            let url = URL(fileURLWithPath: #filePath)
                .deletingLastPathComponent()
                .appendingPathComponent("../../App/\(name)")
                .standardizedFileURL
            let data = try Data(contentsOf: url)
            return try XCTUnwrap(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any])
        }
        XCTAssertEqual(Strings.Links.Origin(info: try info("Info-Selfhost.plist")), .fork)
        for shipped in ["Info-Development.plist", "Info-Preview.plist", "Info-Production.plist"] {
            XCTAssertNil(Strings.Links.Origin(info: try info(shipped)), shipped)
        }
    }

    /// A value this code does not know is no answer, and no answer is
    /// upstream — never a guess at the fork.
    func testAnUnknownValueIsNoAnswer() {
        XCTAssertNil(Strings.Links.Origin(info: ["HappyLinkOrigin": "Fork"]))
        XCTAssertNil(Strings.Links.Origin(info: ["HappyLinkOrigin": 1]))
        XCTAssertNil(Strings.Links.Origin(info: [:]))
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
