import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif
import HappyLayout
import XCTest

/// The terminal screen's text, key row and composer, above the keyboard.
final class TerminalScreenLayoutTests: XCTestCase {
    /// An iPhone 13 Pro's portrait content area, with the home indicator.
    private let phone = CGSize(width: 393, height: 852)

    private func layout(
        size: CGSize? = nil,
        top: CGFloat = 0,
        safeBottom: CGFloat = 34,
        keyboard: CGFloat = 0,
        keyWidths: [CGFloat] = [34, 38, 34, 34, 34, 34, 34, 40]
    ) -> TerminalScreenLayout {
        TerminalScreenLayout(.init(
            size: size ?? phone,
            top: top,
            safeBottom: safeBottom,
            keyboardOverlap: keyboard,
            keyWidths: keyWidths
        ))
    }

    func testTheScreenWithNoKeyboard() {
        let screen = layout(top: 47)
        // The text starts under the navigation bar and runs to the keys.
        assertFrame(screen.text, rect(16, 59, 361, 665))
        // The keys sit 8 above the composer, whose foot is the safe area's.
        assertFrame(screen.keys, rect(0, 732, 393, 34))
        assertFrame(screen.composer, rect(12, 774, 369, 44))
        assertFrame(screen.send, rect(343, 781, 30, 30))
        assertFrame(screen.field, rect(24, 774, 311, 44))
        XCTAssertEqual(screen.keyButtons.count, 8)
        assertFrame(screen.keyButtons.first, rect(12, 0, 34, 34))
        // 12 + 282 of keys + 42 of gaps + 12
        XCTAssertEqual(screen.keyContentWidth, 348)
    }

    func testTheComposerRidesTheKeyboard() {
        let screen = layout(top: 47, keyboard: 336)
        // The keyboard covers the safe area, so the foot is 8 above it.
        assertFrame(screen.composer, rect(12, 852 - 336 - 8 - 44, 369, 44))
        assertFrame(screen.keys, rect(0, 852 - 336 - 8 - 44 - 8 - 34, 393, 34))
        // The text gives up exactly what the keyboard took.
        XCTAssertEqual(screen.text.maxY, screen.keys.minY - 8)
        XCTAssertLessThan(screen.text.height, layout(top: 47).text.height)
    }

    func testALandscapePhoneKeepsTheTextPositive() {
        let screen = layout(size: CGSize(width: 852, height: 393), top: 0, safeBottom: 21, keyboard: 300)
        XCTAssertGreaterThanOrEqual(screen.text.height, 0)
        XCTAssertGreaterThanOrEqual(screen.keys.minY, 0)
        XCTAssertLessThanOrEqual(screen.composer.maxY, 393 - 300)
    }

    func testARowWiderThanThePhoneScrolls() {
        let screen = layout(keyWidths: Array(repeating: 60, count: 10))
        assertFrame(screen.keys, rect(0, 732, 393, 34))
        XCTAssertEqual(screen.keyContentWidth, 12 + 60 * 10 + 6 * 9 + 12)
        XCTAssertGreaterThan(screen.keyContentWidth, 393, "the row overflows and the view scrolls")
    }

    func testAKeyIsNeverNarrowerThanItsMinimum() {
        let screen = layout(keyWidths: [10])
        XCTAssertEqual(screen.keyButtons.first?.width, TerminalScreenLayout.Metrics.keyMinWidth)
    }

    func testNoKeysLeavesNoContent() {
        let screen = layout(keyWidths: [])
        XCTAssertTrue(screen.keyButtons.isEmpty)
        XCTAssertEqual(screen.keyContentWidth, 0)
    }
}
