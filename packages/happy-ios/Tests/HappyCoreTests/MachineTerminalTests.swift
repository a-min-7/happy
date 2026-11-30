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
}
