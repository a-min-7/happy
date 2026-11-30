import Foundation
import HappyWire

/// A terminal a machine's daemon follows, as `daemonState.terminals` carries
/// them.
///
/// A terminal is not a session: it has no messages and no keys, so the phone
/// shows it as a row of facts — where it works, what program runs in it, and
/// whether a person has looked at it — rather than as a chat it could open.
///
/// Three sources stay apart on purpose: the state word and the agent come from
/// the core's status report, the turn counter from the core's events, and
/// attention from the shared `herdr.seen` label (`herdr-app/docs/labels.md`).
public struct MachineTerminal: Equatable, Sendable {
    public var address: String
    public var cwd: String
    /// The core's name for it, when someone gave one.
    public var name: String?
    /// The program's own name from its status report, e.g. `claude-code`.
    public var agent: String?
    /// `working`, `idle`, `done`, `blocked`, `error`.
    public var word: String?
    public var turn: Int
    /// The last turn a person looked at. Absent means nobody is known to have
    /// looked — which is not the same as having looked at turn zero.
    public var seenTurn: Int?
    /// `pa`, `piccr` — set by the launcher, when it is one of ours.
    public var launcher: String?
    public var model: String?
    /// When the state last changed, ms since the epoch; 0 when the daemon did
    /// not say.
    public var since: Int64

    public init(
        address: String,
        cwd: String = "",
        name: String? = nil,
        agent: String? = nil,
        word: String? = nil,
        turn: Int = 0,
        seenTurn: Int? = nil,
        launcher: String? = nil,
        model: String? = nil,
        since: Int64 = 0
    ) {
        self.address = address
        self.cwd = cwd
        self.name = name
        self.agent = agent
        self.word = word
        self.turn = turn
        self.seenTurn = seenTurn
        self.launcher = launcher
        self.model = model
        self.since = since
    }

    public var isBlocked: Bool { word == "blocked" }

    public var isWorking: Bool { word == "working" }

    /// `labels.md`: done when the turn is above the one a person saw. With no
    /// seen turn nobody is known to have looked, so it is **not** done.
    public var isDone: Bool {
        guard let seenTurn else { return false }
        return turn > seenTurn
    }

    /// A row's title when the terminal has no name of its own.
    public var folderName: String {
        let trimmed = cwd.hasSuffix("/") ? String(cwd.dropLast()) : cwd
        guard let slash = trimmed.lastIndex(of: "/") else { return trimmed.isEmpty ? cwd : trimmed }
        let last = String(trimmed[trimmed.index(after: slash)...])
        return last.isEmpty ? "/" : last
    }

    /// What the row shows under its title: the program, then what launched it
    /// and which model it routes to, or the folder when there is no program.
    public var subtitle: String {
        var parts: [String] = []
        if let agent, !agent.isEmpty { parts.append(agent) }
        if let launcher, !launcher.isEmpty { parts.append(launcher) }
        if let model, !model.isEmpty { parts.append(model) }
        return parts.isEmpty ? cwd : parts.joined(separator: " · ")
    }

    /// Rows from a machine's daemon state. An absent, null or malformed value
    /// is no rows: that is what every daemon written before this field sends.
    public static func rows(from state: JSONValue?) -> [MachineTerminal] {
        guard let list = state?["terminals"]?.arrayValue else { return [] }
        return list.compactMap { value in
            guard let address = value["address"]?.stringValue, !address.isEmpty else { return nil }
            let turn = value["turn"]?.numberValue
            let seen = value["seenTurn"]?.numberValue
            return MachineTerminal(
                address: address,
                cwd: value["cwd"]?.stringValue ?? "",
                name: value["name"]?.stringValue,
                agent: value["agent"]?.stringValue,
                word: value["word"]?.stringValue,
                turn: turn.map { Int($0) } ?? 0,
                seenTurn: seen.map { Int($0) },
                launcher: value["launcher"]?.stringValue,
                model: value["model"]?.stringValue,
                since: Int64(value["since"]?.numberValue ?? 0)
            )
        }
    }

    /// The order the daemon publishes in — blocked, then working, then the
    /// rest, each by most recent change — so the two lists cannot disagree
    /// about which terminal matters.
    public static func ordered(_ rows: [MachineTerminal]) -> [MachineTerminal] {
        func rank(_ row: MachineTerminal) -> Int {
            row.isBlocked ? 2 : row.isWorking ? 1 : 0
        }
        return rows.sorted { first, second in
            if rank(first) != rank(second) { return rank(first) > rank(second) }
            if first.since != second.since { return first.since > second.since }
            return first.address < second.address
        }
    }
}
