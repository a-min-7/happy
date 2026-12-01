import Foundation
import HappyWire

/// One terminal a person has looked at: a row of the daemon's `terminal-seen`
/// batch.
///
/// The phone cannot reach the core itself, so "I looked" is an instruction to
/// the daemon, which writes the shared `herdr.seen` label. The daemon clamps
/// the turn to what it has observed and drops anything malformed, so nothing
/// is filtered here.
public struct TerminalSeen: Equatable, Sendable {
    public var address: String
    public var turn: Int

    public init(address: String, turn: Int) {
        self.address = address
        self.turn = turn
    }

    /// The RPC's params, as the scope names them: a batch, because the screen
    /// shows several rows at once and each call is a relay round trip.
    public static func payload(_ marks: [TerminalSeen]) -> JSONValue {
        .object(["rows": .array(marks.map { mark in
            .object(["address": .string(mark.address), "turn": .number(Double(mark.turn))])
        })])
    }
}
