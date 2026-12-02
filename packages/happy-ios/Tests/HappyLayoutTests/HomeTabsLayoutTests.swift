import XCTest
@testable import HappyLayout

/// Home's tab control: its band, and the room the content keeps below it.
final class HomeTabsLayoutTests: XCTestCase {
    private func room(safeTop: CGFloat, safeBottom: CGFloat, height: CGFloat = 812) -> HomeListRoom {
        HomeListRoom(
            size: CGSize(width: 390, height: height),
            safeArea: LayoutInsets(top: safeTop, bottom: safeBottom),
            control: nil,
            standing: false,
            kept: nil
        )
    }

    func testTheSwitchSitsUnderTheChromeAndContentStartsBelowIt() {
        let base = room(safeTop: 96, safeBottom: 34)
        let plan = HomeTabsLayout.plan(width: 390, safeArea: .zero, room: base)
        XCTAssertEqual(plan.frame, CGRect(x: 16, y: base.insets.chromeTop + 8, width: 358, height: 32))
        XCTAssertEqual(plan.insets.chromeTop, plan.frame.maxY + 8)
        XCTAssertEqual(plan.insets.contentTop, plan.insets.chromeTop + HomeHeaderLayout.Metrics.contentGap)
        // The bottom is untouched.
        XCTAssertEqual(plan.insets.listBottom, base.insets.listBottom)
    }

    func testTheSwitchStaysInsideTheNotchAndTheBackdropCoversTheBand() {
        let base = room(safeTop: 96, safeBottom: 0)
        let plan = HomeTabsLayout.plan(width: 844, safeArea: LayoutInsets(left: 48, right: 48), room: base)
        XCTAssertEqual(plan.frame.minX, 64)
        XCTAssertEqual(plan.frame.maxX, 844 - 64)
        XCTAssertEqual(plan.backdrop.minY, base.insets.chromeTop)
        XCTAssertEqual(plan.backdrop.maxY, plan.frame.maxY + HomeTabsLayout.Metrics.gap)
        XCTAssertEqual(plan.backdrop.width, 844)
    }

    func testANarrowViewKeepsTheSwitchInsideIt() {
        let plan = HomeTabsLayout.plan(width: 320, safeArea: .zero, room: room(safeTop: 96, safeBottom: 0))
        XCTAssertEqual(plan.frame.width, 288)
        XCTAssertEqual(plan.frame.minX, 16)
        let tiny = HomeTabsLayout.plan(width: 20, safeArea: .zero, room: room(safeTop: 96, safeBottom: 0))
        XCTAssertEqual(tiny.frame.width, 0)
    }
}
