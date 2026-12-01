#if canImport(UIKit)
import HappyCore
import HappyTerminalEngine
import Foundation

/// The app's end of a polled attach: the daemon's `terminal-attach-*` verbs,
/// behind the engine's source protocol, so the driver never learns about the
/// relay.
struct MachineTerminalAttachSource: TerminalAttachSource {
    let actions: SessionDetailActions
    let machineId: String
    let id: String

    func poll(cursor: Int) async throws -> (chunks: [Data], next: Int, closed: Bool) {
        let answer = try await actions.pollTerminalAttach(machineId: machineId, id: id, cursor: cursor)
        return (answer.chunks.map(\.data), answer.next, answer.closed)
    }

    func close() async {
        await actions.stopTerminalAttach(machineId: machineId, id: id)
    }
}
#endif
