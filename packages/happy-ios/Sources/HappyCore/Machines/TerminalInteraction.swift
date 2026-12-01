import Foundation
import HappyWire

/// The daemon's pseudo-request for a session waiting in its own terminal
/// (`herdr:terminal-blocked`): not a decision — the answer is in the terminal
/// — and the request names that terminal, so a chat can open it instead of
/// offering buttons that would answer something nobody asked.
public enum TerminalBlocked {
    /// The daemon's id for the request (`terminalBlocked.ts`). Each blocked
    /// episode gets an id of its own — `herdr:terminal-blocked:<ms>` — so a
    /// prompt answered once cannot hide the next one.
    public static let requestId = "herdr:terminal-blocked"

    /// Whether `id` is that request: the bare prefix or an episode of it.
    public static func isRequest(_ id: String) -> Bool {
        id == requestId || id.hasPrefix("\(requestId):")
    }

    /// The terminal the request names, when this permission is that request;
    /// nil for every real permission, and for a daemon that does not say.
    public static func address(id: String, input: JSONValue) -> String? {
        guard isRequest(id) else { return nil }
        let value = input["terminal"]?.stringValue
        return value?.isEmpty == false ? value : nil
    }
}

/// One read of a terminal, as the daemon's `terminal-read` answers it.
///
/// The daemon passes the core's own `terminal.read` through, so these are the
/// core's fields: `how` is "screen", "history" or "stitched" (a full-screen
/// app, read by scrolling it), and `why` says why only the screen was read —
/// "working", "blocked" or "error".
public struct MachineTerminalRead: Equatable, Sendable {
    public var text: String
    /// False when part of what was asked for may be missing.
    public var complete: Bool
    public var how: String
    public var why: String?

    public init(text: String, complete: Bool = true, how: String = "screen", why: String? = nil) {
        self.text = text
        self.complete = complete
        self.how = how
        self.why = why
    }

    /// From the daemon's answer. A reply without text is an empty screen,
    /// never a failure: the core answered, it simply had nothing to draw.
    public static func decode(_ value: JSONValue) -> MachineTerminalRead {
        MachineTerminalRead(
            text: value["text"]?.stringValue ?? "",
            complete: value["complete"]?.boolValue ?? true,
            how: value["how"]?.stringValue ?? "screen",
            why: value["why"]?.stringValue
        )
    }
}

/// What `terminal-send` answers: the program's state and turn when the text
/// went in, and whether it started working within a few seconds (`started` is
/// absent when the program does not report status, so nobody can tell).
public struct MachineTerminalSend: Equatable, Sendable {
    public var status: String?
    public var turn: Int
    public var started: Bool?

    public init(status: String? = nil, turn: Int = 0, started: Bool? = nil) {
        self.status = status
        self.turn = turn
        self.started = started
    }

    public static func decode(_ value: JSONValue) -> MachineTerminalSend {
        MachineTerminalSend(
            status: value["status"]?.stringValue,
            turn: whole(value["turn"]?.numberValue) ?? 0,
            started: value["started"]?.boolValue
        )
    }
}

/// What `terminal-keys` answers: the same state and turn, after the keys.
public struct MachineTerminalKeys: Equatable, Sendable {
    public var status: String?
    public var turn: Int

    public init(status: String? = nil, turn: Int = 0) {
        self.status = status
        self.turn = turn
    }

    public static func decode(_ value: JSONValue) -> MachineTerminalKeys {
        MachineTerminalKeys(status: value["status"]?.stringValue, turn: whole(value["turn"]?.numberValue) ?? 0)
    }
}

/// A whole, non-negative count, or nothing. `Int(1e300)` is a **trap**, not a
/// clamp: a hostile or stale payload must cost a number, never the screen.
private func whole(_ value: Double?) -> Int? {
    guard let value, value.isFinite, value >= 0, value < 9_007_199_254_740_992 else { return nil }
    return Int(value)
}
