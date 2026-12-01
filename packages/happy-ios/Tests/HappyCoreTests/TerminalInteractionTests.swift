import Foundation
import HappyWire
import XCTest
@testable import HappyCore

/// What the daemon's terminal verbs answer, read without a phone or a core.
final class TerminalInteractionTests: XCTestCase {
    func testTheBlockedRequestNamesItsTerminal() {
        let input: JSONValue = .object(["note": .string("answer there"), "terminal": .string("emmy/t4")])
        XCTAssertEqual(TerminalBlocked.address(id: "herdr:terminal-blocked", input: input), "emmy/t4")
        // Each blocked prompt has an id of its own, under the same prefix.
        XCTAssertEqual(TerminalBlocked.address(id: "herdr:terminal-blocked:1000", input: input), "emmy/t4")
        XCTAssertTrue(TerminalBlocked.isRequest("herdr:terminal-blocked:1000"))
    }

    func testARealPermissionIsNotTheBlockedRequest() {
        XCTAssertFalse(TerminalBlocked.isRequest("real-request"))
        XCTAssertFalse(TerminalBlocked.isRequest("herdr:terminal-blocked-x"))
        XCTAssertNil(TerminalBlocked.address(id: "real-request", input: .object(["terminal": .string("t4")])))
    }

    func testADaemonThatDoesNotSayHasNoAddress() {
        XCTAssertNil(TerminalBlocked.address(id: "herdr:terminal-blocked", input: .object(["note": .string("answer there")])))
        XCTAssertNil(TerminalBlocked.address(id: "herdr:terminal-blocked", input: .object(["terminal": .string("")])))
        XCTAssertNil(TerminalBlocked.address(id: "herdr:terminal-blocked", input: .object([:])))
    }

    func testAnAttachPollDecodesItsChunks() {
        let poll = MachineAttachPoll.decode(.object([
            "chunks": .array([
                .object(["seq": .number(1), "data": .string(Data("hi".utf8).base64EncodedString())]),
                .object(["seq": .number(2), "data": .string("not base64!")]),
            ]),
            "next": .number(2),
            "closed": .bool(false),
        ]))
        XCTAssertEqual(poll.chunks.map(\.data), [Data("hi".utf8)], "half a chunk is dropped, never a corrupted screen")
        XCTAssertEqual(poll.next, 2)
        XCTAssertFalse(poll.closed)
        let empty = MachineAttachPoll.decode(.object([:]))
        XCTAssertEqual(empty.chunks, [])
        XCTAssertEqual(empty.next, 0)
    }

    func testAReadCarriesTheCoreFields() {
        let read = MachineTerminalRead.decode(.object([
            "text": .string("$ ls\nREADME.md\n"),
            "complete": .bool(false),
            "how": .string("stitched"),
            "why": .string("working"),
        ]))
        XCTAssertEqual(read.text, "$ ls\nREADME.md\n")
        XCTAssertFalse(read.complete)
        XCTAssertEqual(read.how, "stitched")
        XCTAssertEqual(read.why, "working")
    }

    func testAnEmptyAnswerIsAnEmptyScreenNotAFailure() {
        let read = MachineTerminalRead.decode(.object([:]))
        XCTAssertEqual(read.text, "")
        XCTAssertTrue(read.complete)
        XCTAssertEqual(read.how, "screen")
        XCTAssertNil(read.why)
    }

    func testASendCarriesTheTurnAndStatus() {
        let sent = MachineTerminalSend.decode(.object([
            "status": .string("working"),
            "turn": .number(12),
            "started": .bool(true),
        ]))
        XCTAssertEqual(sent.status, "working")
        XCTAssertEqual(sent.turn, 12)
        XCTAssertEqual(sent.started, true)
    }

    func testAnImpossibleTurnIsZeroRatherThanATrap() {
        // Int(1e300) traps; a stale or hostile payload must cost a number,
        // never the screen (the same rule as a terminal row's own parse).
        XCTAssertEqual(MachineTerminalSend.decode(.object(["turn": .number(1e300)])).turn, 0)
        XCTAssertEqual(MachineTerminalKeys.decode(.object(["turn": .number(-1)])).turn, 0)
        XCTAssertNil(MachineTerminalSend.decode(.object([:])).started, "absent is unknown, not false")
    }

    func testKeysCarryTheStateAfterThem() {
        let pressed = MachineTerminalKeys.decode(.object(["status": .string("blocked"), "turn": .number(7)]))
        XCTAssertEqual(pressed.status, "blocked")
        XCTAssertEqual(pressed.turn, 7)
    }
}
