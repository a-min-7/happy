import Foundation
import HappyWire
import XCTest
@testable import HappyCore

final class TerminalSeenTests: XCTestCase {
    func testThePayloadIsTheBatchTheDaemonReads() {
        let payload = TerminalSeen.payload([
            TerminalSeen(address: "t4", turn: 101),
            TerminalSeen(address: "t1y", turn: 18),
        ])
        let rows = payload["rows"]?.arrayValue ?? []
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows[0]["address"]?.stringValue, "t4")
        XCTAssertEqual(rows[0]["turn"]?.numberValue, 101)
        XCTAssertEqual(rows[1]["address"]?.stringValue, "t1y")
        XCTAssertEqual(rows[1]["turn"]?.numberValue, 18)
    }

    func testAnEmptyBatchIsAnEmptyRowsArray() {
        XCTAssertEqual(TerminalSeen.payload([])["rows"]?.arrayValue?.count, 0)
    }
}
