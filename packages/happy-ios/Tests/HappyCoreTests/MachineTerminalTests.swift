import Foundation
import HappyWire
import XCTest
@testable import HappyCore
import HappyStore

private func machine(
    daemonState: JSONValue? = nil,
    active: Bool = true
) -> MachineRecord {
    MachineRecord(
        id: "m1", seq: 1, createdAt: 1, updatedAt: 1, active: active, activeAt: 1,
        metadataVersion: 1, metadataCipher: "c",
        metadata: .object(["host": .string("emmy")]),
        daemonStateVersion: 1, daemonStateCipher: "d", daemonState: daemonState,
        dataKeyCipher: "k", decryptable: true
    )
}

private func terminal(_ address: String, word: String? = "working", turn: Int = 1, seen: Int? = nil, since: Int = 0) -> JSONValue {
    var fields: [String: JSONValue] = [
        "address": .string(address),
        "cwd": .string("/Users/someone/\(address)"),
        "turn": .number(Double(turn)),
        "since": .number(Double(since)),
    ]
    if let word { fields["word"] = .string(word) }
    if let seen { fields["seenTurn"] = .number(Double(seen)) }
    fields["agent"] = .string("claude-code")
    return .object(fields)
}

final class MachineTerminalTests: XCTestCase {
    func testRowsComeFromTheDaemonState() {
        let rows = MachineTerminal.rows(from: .object(["terminals": .array([terminal("t4", turn: 9, seen: 9)])]))
        XCTAssertEqual(rows.count, 1)
        XCTAssertEqual(rows.first?.address, "t4")
        XCTAssertEqual(rows.first?.agent, "claude-code")
        XCTAssertEqual(rows.first?.seenTurn, 9)
    }

    func testAMachineWithoutTheFieldHasNoRows() {
        XCTAssertTrue(MachineTerminal.rows(from: nil).isEmpty)
        XCTAssertTrue(MachineTerminal.rows(from: .object([:])).isEmpty)
        XCTAssertTrue(MachineTerminal.rows(from: .object(["terminals": .string("soon")])).isEmpty)
    }

    func testAMalformedRowIsSkippedRatherThanFatal() {
        let rows = MachineTerminal.rows(from: .object(["terminals": .array([
            .object(["cwd": .string("/nowhere")]),
            terminal("t7"),
        ])]))
        XCTAssertEqual(rows.map(\.address), ["t7"])
    }

    func testDoneNeedsASeenTurn() {
        let unseen = MachineTerminal(address: "t4", turn: 9)
        XCTAssertFalse(unseen.isDone, "an absent seen turn is unknown, not zero")

        let seenUpTo = MachineTerminal(address: "t4", turn: 9, seenTurn: 9)
        XCTAssertFalse(seenUpTo.isDone)

        let movedSince = MachineTerminal(address: "t4", turn: 10, seenTurn: 9)
        XCTAssertTrue(movedSince.isDone)
    }

    func testBlockedOutranksWorkingWhichOutranksTheRest() {
        let ordered = MachineTerminal.ordered([
            MachineTerminal(address: "idle", word: "idle", since: 30),
            MachineTerminal(address: "work", word: "working", since: 10),
            MachineTerminal(address: "ask", word: "blocked", since: 1),
        ])
        XCTAssertEqual(ordered.map(\.address), ["ask", "work", "idle"])
    }

    func testTheModelCarriesTheTerminalsFromTheDaemonState() {
        let model = MachineDetailsModel(
            machine: machine(daemonState: .object(["terminals": .array([terminal("t4"), terminal("t5", word: "blocked")])])),
            sessions: []
        )
        XCTAssertEqual(model.terminals.map(\.address), ["t5", "t4"], "blocked first, as the daemon publishes")
    }

    func testTheModelHasNoTerminalsForAnOlderDaemon() {
        let model = MachineDetailsModel(machine: machine(daemonState: .object(["status": .string("running")])), sessions: [])
        XCTAssertTrue(model.terminals.isEmpty)
    }

    func testTheRowTitleFallsBackToTheFolder() {
        XCTAssertEqual(MachineTerminal(address: "t4", cwd: "/Users/a/project").folderName, "project")
        XCTAssertEqual(MachineTerminal(address: "t4", cwd: "/Users/a/project/").folderName, "project")
        XCTAssertEqual(MachineTerminal(address: "t4", cwd: "/").folderName, "/")
    }

    func testAWorkingTerminalIsNeverDoneHoweverLongItHasRun() {
        let working = MachineTerminal(address: "t4", word: "working", turn: 9, seenTurn: 1)
        XCTAssertFalse(working.isDone, "working is working; a stale seen turn does not make it done")
    }

    func testErrorNeedsAPersonTooButIsNotDone() {
        let failed = MachineTerminal(address: "t4", word: "error", turn: 9, seenTurn: 1)
        XCTAssertTrue(failed.needsAttention)
        XCTAssertFalse(failed.isDone)
    }

    func testARowWithNoNameAndNoFolderStillHasATitle() {
        let bare = MachineTerminal(address: "t4", cwd: "")
        XCTAssertEqual(bare.displayTitle, "t4")
        XCTAssertEqual(bare.subtitle, "t4")
    }

    func testTheRowCarriesTheGridSizeWhenTheDaemonPublishesIt() {
        let rows = MachineTerminal.rows(from: .object(["terminals": .array([
            .object(["address": .string("t4"), "cols": .number(200), "rows": .number(120)]),
            .object(["address": .string("t5")]),
        ])]))
        XCTAssertEqual(rows.first?.cols, 200)
        XCTAssertEqual(rows.first?.rows, 120)
        XCTAssertNil(rows.last?.cols, "an older daemon sends no size")
    }

    func testTheAddressTellsTwoTerminalsInOneFolderApart() {
        // Two agents in the same checkout: the title and the program are the
        // same, and until the address was shown the rows were identical.
        let first = MachineTerminal(address: "t4", cwd: "/Users/a/project", agent: "claude-code", launcher: "pa")
        let second = MachineTerminal(address: "t5", cwd: "/Users/a/project", agent: "claude-code", launcher: "pa")
        XCTAssertNotEqual(first.subtitle, second.subtitle)
        XCTAssertTrue(first.subtitle.hasPrefix("t4 · "))
        XCTAssertEqual(first.subtitle, "t4 · claude-code · pa")
    }

    func testAFederatedAddressStaysWhole() {
        let row = MachineTerminal(address: "emmy/t4", cwd: "/Users/a/project")
        XCTAssertEqual(row.subtitle, "emmy/t4 · /Users/a/project")
    }

    func testAnImpossibleNumberIsDroppedRatherThanTrapped() {
        // Int(1e300) traps; a hostile or stale payload must cost a row's
        // number, never the screen.
        let rows = MachineTerminal.rows(from: .object(["terminals": .array([
            .object(["address": .string("t4"), "turn": .number(1e300), "seenTurn": .number(1e300), "since": .number(1e300)]),
            .object(["address": .string("t5"), "turn": .number(3)]),
        ])]))
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows[0].turn, 0)
        XCTAssertNil(rows[0].seenTurn)
        XCTAssertEqual(rows[0].since, 0)
        XCTAssertEqual(rows[1].turn, 3)
    }

    func testTheListIsCappedLikeTheDaemonsIs() {
        let many = (0..<(MachineTerminal.maxRows + 10)).map { MachineTerminal(address: "t\($0)", since: Int64($0)) }
        XCTAssertEqual(MachineTerminal.ordered(many).count, MachineTerminal.maxRows)
    }

    func testAMarkIsOnlySentWhenItWouldRaise() {
        XCTAssertNil(MachineTerminal(address: "t4", turn: 9, seenTurn: 9).seenMark())
        XCTAssertEqual(
            MachineTerminal(address: "t4", turn: 10, seenTurn: 9).seenMark(),
            TerminalSeen(address: "t4", turn: 10)
        )
        // A terminal nobody has labelled yet joins in.
        XCTAssertEqual(MachineTerminal(address: "t4", turn: 3).seenMark(), TerminalSeen(address: "t4", turn: 3))
        // This visit's own write counts before the daemon echoes it back.
        XCTAssertNil(MachineTerminal(address: "t4", turn: 10, seenTurn: 9).seenMark(after: 10))
    }

    func testALookedAtRowClearsBeforeTheDaemonEchoesIt() {
        let row = MachineTerminal(address: "t4", turn: 10, seenTurn: 9)
        XCTAssertTrue(row.isDone)
        XCTAssertFalse(row.isDone(seenAlso: 10), "the dot clears where the person looked")
        XCTAssertTrue(row.isDone(seenAlso: 9), "an older write cannot clear a newer turn")
        XCTAssertFalse(MachineTerminal(address: "t4", word: "working", turn: 10, seenTurn: 9).isDone(seenAlso: 10))
    }
}
