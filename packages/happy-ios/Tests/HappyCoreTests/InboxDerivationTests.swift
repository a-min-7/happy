import XCTest
@testable import HappyCore
import HappyStore
import HappyWire

/// The inbox's rules: who is in it, in what order, and from which machines.
final class InboxDerivationTests: XCTestCase {
    private let now: Int64 = 1_800_000_000_000
    private let minute: Int64 = 60_000
    private let hour: Int64 = 3_600_000

    private func machine(_ id: String, name: String, terminals: [JSONValue] = []) -> MachineRecord {
        var machine = LegacyHomeFixtures.machine(id, active: true, name: name)
        machine.daemonState = .object(["terminals": .array(terminals)])
        return machine
    }

    /// The daemon's published row, flat as `daemonState.terminals` carries it.
    private func terminal(_ address: String, word: String, turn: Int, seen: Int?, since: Int64) -> JSONValue {
        var fields: [String: JSONValue] = [
            "address": .string(address),
            "cwd": .string("/work/\(address)"),
            "agent": .string("claude-code"),
            "word": .string(word),
            "turn": .number(Double(turn)),
            "since": .number(Double(since)),
        ]
        if let seen { fields["seenTurn"] = .number(Double(seen)) }
        return .object(fields)
    }

    private func sessions(_ records: [SessionRecord], machines: [MachineRecord]) -> LegacyHomeSnapshot {
        LegacyHomeSnapshot(machines: .init(synced: true, machines: machines), sessions: records)
    }

    private func rows(_ sections: [InboxSection]) -> [InboxItem] {
        sections.flatMap(\.items)
    }

    func testTheMachineWithAnAnswerWantedComesFirstAndBothModesAreThere() {
        let asking = LegacyHomeFixtures.session(
            "s-ask", machine: "m2", path: "/work/ask", active: true, at: now - minute,
            agentState: .object(["requests": .object(["r": .object(["kind": .string("permission")])])])
        )
        let blocked = machine("m1", name: "Studio", terminals: [
            terminal("t1", word: "blocked", turn: 3, seen: 2, since: now - 2 * minute),
        ])
        let askingMachine = machine("m2", name: "Laptop")
        let inbox = InboxDerivation.derive(sessions([asking], machines: [blocked, askingMachine]), now: now)

        XCTAssertEqual(inbox.count, 2)
        let items = rows(inbox)
        XCTAssertEqual(Set(items.map(\.reason)), [.permission, .blocked])
        XCTAssertEqual(items.map(\.rank), [0, 0])
        // The newer of the two leads.
        XCTAssertEqual(items.first?.reason, .permission)
    }

    func testAnUnreadReplyRanksBelowAnAnswerWanted() {
        let asking = LegacyHomeFixtures.session(
            "s-ask", machine: "m1", path: "/work/a", active: true, at: now - 10 * minute,
            agentState: .object(["requests": .object(["r": .object([:])])])
        )
        let unread = LegacyHomeFixtures.session(
            "s-read", machine: "m1", path: "/work/b", active: true, at: now - minute, unread: true
        )
        let inbox = InboxDerivation.derive(sessions([unread, asking], machines: [machine("m1", name: "Mac")]), now: now)
        XCTAssertEqual(inbox.count, 1)
        XCTAssertEqual(inbox[0].items.map(\.reason), [.permission, .unread])
    }

    func testAQuestionCountsLikeAPermission() {
        let asking = LegacyHomeFixtures.session(
            "s-q", machine: "m1", path: "/work/q", active: true, at: now,
            agentState: .object(["communications": .object(["c": .object(["kind": .string("text")])])])
        )
        let inbox = InboxDerivation.derive(sessions([asking], machines: [machine("m1", name: "Mac")]), now: now)
        XCTAssertEqual(rows(inbox).map(\.reason), [.question])
    }

    func testADoneTerminalLeavesTheInboxWhenItIsHoursOld() {
        let fresh = machine("m1", name: "Mac", terminals: [
            terminal("t-fresh", word: "done", turn: 2, seen: 1, since: now - hour),
        ])
        XCTAssertEqual(rows(InboxDerivation.derive(sessions([], machines: [fresh]), now: now)).map(\.reason), [.done])

        let stale = machine("m1", name: "Mac", terminals: [
            terminal("t-stale", word: "done", turn: 2, seen: 1, since: now - InboxRules.staleDoneAfter - hour),
        ])
        XCTAssertTrue(rows(InboxDerivation.derive(sessions([], machines: [stale]), now: now)).isEmpty)
    }

    func testAWorkingTerminalIsHereOnlyWhileItsNewestTurnIsUnseen() {
        let unseen = machine("m1", name: "Mac", terminals: [
            terminal("t1", word: "working", turn: 5, seen: 4, since: now),
        ])
        XCTAssertEqual(rows(InboxDerivation.derive(sessions([], machines: [unseen]), now: now)).map(\.reason), [.working])

        let caughtUp = machine("m1", name: "Mac", terminals: [
            terminal("t1", word: "working", turn: 5, seen: 5, since: now),
        ])
        XCTAssertTrue(rows(InboxDerivation.derive(sessions([], machines: [caughtUp]), now: now)).isEmpty)
    }

    func testAnUnreadReplySurvivesTheNextTurnStarting() {
        let thinking = LegacyHomeFixtures.session(
            "s-think", machine: "m1", path: "/work/t", active: true, at: now, thinking: true, unread: true
        )
        let inbox = InboxDerivation.derive(sessions([thinking], machines: [machine("m1", name: "Mac")]), now: now)
        XCTAssertEqual(rows(inbox).map(\.reason), [.unread])
    }

    func testAWorkingTerminalNobodyIsKnownToHaveSeenIsHere() {
        let fresh = machine("m1", name: "Mac", terminals: [
            terminal("t1", word: "working", turn: 0, seen: nil, since: now),
        ])
        XCTAssertEqual(rows(InboxDerivation.derive(sessions([], machines: [fresh]), now: now)).map(\.reason), [.working])
    }

    func testAnInactiveOrArchivedSessionIsNotInTheInbox() {
        let gone = LegacyHomeFixtures.session("s-gone", machine: "m1", path: "/work/g", active: false, at: now, unread: true)
        let thinking = LegacyHomeFixtures.session("s-think", machine: "m1", path: "/work/t", active: true, at: now, thinking: true)
        let inbox = InboxDerivation.derive(sessions([gone, thinking], machines: [machine("m1", name: "Mac")]), now: now)
        XCTAssertTrue(inbox.isEmpty)
    }

    func testASessionWithoutAMachineStillHasASection() {
        let loose = LegacyHomeFixtures.session("s-loose", machine: nil, path: "/work/l", active: true, at: now, unread: true)
        let inbox = InboxDerivation.derive(sessions([loose], machines: []), now: now)
        XCTAssertEqual(inbox.count, 1)
        XCTAssertNil(inbox[0].machineId)
        XCTAssertEqual(inbox[0].machineName, "Unknown machine")
        XCTAssertEqual(inbox[0].items.map(\.reason), [.unread])
    }

    func testRowsCarryWhatTheScreenDraws() throws {
        let strict = machine("m1", name: "Studio", terminals: [
            .object([
                "address": .string("t7"),
                "name": .string("review"),
                "cwd": .string("/work/app"),
                "agent": .string("claude-code"),
                "word": .string("blocked"),
                "turn": .number(3),
                "seenTurn": .number(2),
                "since": .number(Double(now)),
            ]),
        ])
        let inbox = InboxDerivation.derive(sessions([], machines: [strict]), now: now)
        let item = try XCTUnwrap(inbox.first?.items.first)
        XCTAssertEqual(item.kind, .terminal(machineId: "m1", address: "t7"))
        XCTAssertEqual(item.title, "review")
        XCTAssertEqual(item.subtitle, "app · t7")
        XCTAssertEqual(item.machineId, "m1")
    }
}
