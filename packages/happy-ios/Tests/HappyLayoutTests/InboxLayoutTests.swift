import XCTest
@testable import HappyLayout

/// The inbox's geometry, frame for frame.
final class InboxLayoutTests: XCTestCase {
    func testSectionsStackHeadingsAndRowsInOrder() {
        let plan = InboxLayout.plan(sectionRows: [2, 1], width: 390)
        XCTAssertEqual(plan.headers.count, 2)
        XCTAssertEqual(plan.rows.count, 3)
        XCTAssertEqual(plan.headers[0], CGRect(x: 0, y: 12, width: 390, height: 30))
        XCTAssertEqual(plan.rows[0], CGRect(x: 0, y: 42, width: 390, height: 56))
        XCTAssertEqual(plan.rows[1], CGRect(x: 0, y: 98, width: 390, height: 56))
        XCTAssertEqual(plan.headers[1], CGRect(x: 0, y: 154, width: 390, height: 30))
        XCTAssertEqual(plan.rows[2], CGRect(x: 0, y: 184, width: 390, height: 56))
        XCTAssertEqual(plan.contentHeight, 184 + 56 + 32)
    }

    func testAnEmptySectionTakesNoSpace() {
        let plan = InboxLayout.plan(sectionRows: [0, 1, 0], width: 320)
        XCTAssertEqual(plan.headers.count, 1)
        XCTAssertEqual(plan.rows.count, 1)
        XCTAssertEqual(plan.headers[0].minY, 12)
        XCTAssertEqual(plan.rows[0].minY, 42)
    }

    func testAnEmptyInboxIsOnlyItsInsets() {
        let plan = InboxLayout.plan(sectionRows: [], width: 390)
        XCTAssertTrue(plan.headers.isEmpty)
        XCTAssertTrue(plan.rows.isEmpty)
        XCTAssertEqual(plan.contentHeight, 12 + 32)
    }
}
