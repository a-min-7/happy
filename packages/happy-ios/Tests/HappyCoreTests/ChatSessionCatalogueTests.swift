import XCTest
@testable import HappyCore
import HappyStore
import HappyWire

/// A session started before its CLI published a model list still offers the
/// one its machine serves — the chat's picker reads the daemon state.
final class ChatSessionCatalogueTests: XCTestCase {
    func testARunningSessionCarriesItsMachinesCatalogue() {
        var machine = LegacyHomeFixtures.machine("m1", active: true, name: "Emmy")
        machine.daemonState = .object([
            "models": .array([
                .object(["id": .string("wangfu/Qwen3.6-35B-A3B-oQ4-mtp"), "provider": .string("wangfu")]),
                .object(["id": .string("DeepSeek/deepseek-flash"), "provider": .string("DeepSeek")]),
            ]),
            "defaultModel": .string("wangfu/Qwen3.6-35B-A3B-oQ4-mtp"),
        ])
        let record = LegacyHomeFixtures.session("s", machine: "m1", path: "/w")
        let snapshot = LegacyHomeSnapshot(
            machines: .init(synced: true, machines: [machine]),
            sessions: [record]
        )

        let state = ChatSessionState(snapshot, sessionId: "s")

        XCTAssertEqual(state.catalogue?.models.map(\.key), [
            "wangfu/Qwen3.6-35B-A3B-oQ4-mtp",
            "DeepSeek/deepseek-flash",
        ])
        XCTAssertEqual(state.catalogue?.defaultModel, "wangfu/Qwen3.6-35B-A3B-oQ4-mtp")
        // Resume's machine stays a stopped session's business.
        XCTAssertNil(state.machine)
    }

    func testAMachineWithoutACatalogueLeavesTheChatWithoutOne() {
        let machine = LegacyHomeFixtures.machine("m1", active: true, name: "Emmy")
        let record = LegacyHomeFixtures.session("s", machine: "m1", path: "/w")
        let snapshot = LegacyHomeSnapshot(
            machines: .init(synced: true, machines: [machine]),
            sessions: [record]
        )
        XCTAssertNil(ChatSessionState(snapshot, sessionId: "s").catalogue)
    }

    func testAPublishedListOrAnotherHarnessLeavesTheCatalogueToTheSession() {
        var machine = LegacyHomeFixtures.machine("m1", active: true, name: "Emmy")
        machine.daemonState = .object([
            "models": .array([.object(["id": .string("wangfu/Qwen3.6-35B-A3B-oQ4-mtp"), "provider": .string("wangfu")])]),
        ])
        // A session that names its own models: an old CLI's catalogue must not
        // stand in for them, not even an explicit empty list from a host
        // without a gateway.
        for published in [
            JSONValue.array([.object(["code": .string("a/one"), "value": .string("one")])]),
            .array([]),
        ] {
            var record = LegacyHomeFixtures.session("s", machine: "m1", path: "/w")
            record.metadata = .object([
                "machineId": .string("m1"),
                "models": published,
            ])
            let snapshot = LegacyHomeSnapshot(machines: .init(synced: true, machines: [machine]), sessions: [record])
            XCTAssertNil(ChatSessionState(snapshot, sessionId: "s").catalogue)
        }
        // Another harness never reads the catalogue.
        var codex = LegacyHomeFixtures.session("s", machine: "m1", path: "/w")
        codex.metadata = .object(["machineId": .string("m1"), "flavor": .string("codex")])
        let snapshot = LegacyHomeSnapshot(machines: .init(synced: true, machines: [machine]), sessions: [codex])
        XCTAssertNil(ChatSessionState(snapshot, sessionId: "s").catalogue)
    }
}
