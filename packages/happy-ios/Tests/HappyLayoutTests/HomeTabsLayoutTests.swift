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
        let plan = HomeTabsLayout.plan(width: 390, room: base)
        XCTAssertEqual(plan.frame, CGRect(x: 16, y: base.insets.chromeTop + 8, width: 358, height: 32))
        XCTAssertEqual(plan.insets.chromeTop, plan.frame.maxY + 8)
        XCTAssertEqual(plan.insets.contentTop, plan.insets.chromeTop + HomeHeaderLayout.Metrics.contentGap)
        // The bottom is untouched.
        XCTAssertEqual(plan.insets.listBottom, base.insets.listBottom)
    }

    func testANarrowViewKeepsTheSwitchInsideIt() {
        let plan = HomeTabsLayout.plan(width: 320, room: room(safeTop: 96, safeBottom: 0))
        XCTAssertEqual(plan.frame.width, 288)
        XCTAssertEqual(plan.frame.minX, 16)
        let tiny = HomeTabsLayout.plan(width: 20, room: room(safeTop: 96, safeBottom: 0))
        XCTAssertEqual(tiny.frame.width, 0)
    }
}
