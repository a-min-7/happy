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
    /// The core's grid, when its record reports one: what a viewer parses at.
    public var cols: Int?
    public var rows: Int?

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
        since: Int64 = 0,
        cols: Int? = nil,
        rows: Int? = nil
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
        self.cols = cols
        self.rows = rows
    }

    /// `labels.md`: blocked or error is a terminal that needs a person.
    public var needsAttention: Bool { word == "blocked" || word == "error" }

    public var isBlocked: Bool { word == "blocked" }

    public var isWorking: Bool { word == "working" }

    /// `labels.md`: **done** when the turn is above the one a person saw, and
    /// only otherwise — a working terminal is working, whoever looked at its
    /// last turn. With no seen turn nobody is known to have looked, so it is
    /// not done either.
    public var isDone: Bool { isDone(seenAlso: nil) }

    /// The same rule, with this visit's own writes counted. A row written in
    /// this visit draws as seen before the daemon echoes the label back, so
    /// the blue dot clears where the person looked rather than a round trip
    /// later. `written` is the turn this visit asked for, not a guess: the
    /// daemon already clamped it.
    public func isDone(seenAlso written: Int?) -> Bool {
        guard !isWorking, !needsAttention else { return false }
        let highest = max(seenTurn ?? -1, written ?? -1)
        guard highest >= 0 else { return false }
        return turn > highest
    }

    /// The mark to send when a person has looked at this row, or nil when the
    /// daemon already knows: only a turn above what was seen raises anything.
    public func seenMark(after written: Int? = nil) -> TerminalSeen? {
        let highest = max(seenTurn ?? -1, written ?? -1)
        return turn > highest ? TerminalSeen(address: address, turn: turn) : nil
    }

    /// A row's title when the terminal has no name of its own. Never empty:
    /// the address is the one thing every row has.
    public var displayTitle: String {
        if let name, !name.isEmpty { return name }
        let folder = folderName
        return folder.isEmpty ? address : folder
    }

    /// A row's title when the terminal has no name of its own.
    public var folderName: String {
        guard !cwd.isEmpty else { return "" }
        // "/" is its own folder: dropping its trailing slash would leave "".
        let trimmed = cwd.count > 1 && cwd.hasSuffix("/") ? String(cwd.dropLast()) : cwd
        guard let slash = trimmed.lastIndex(of: "/") else { return trimmed }
        let last = String(trimmed[trimmed.index(after: slash)...])
        return last.isEmpty ? "/" : last
    }

    /// What the row shows under its title: the address first — the one thing
    /// every row has, and the only thing that tells two terminals in the same
    /// folder apart — then the program, what launched it and which model it
    /// routes to. A federated terminal keeps its whole address (`emmy/t4`),
    /// because the bare id would collide with a local one.
    public var subtitle: String {
        var parts = [address]
        if let agent, !agent.isEmpty { parts.append(agent) }
        if let launcher, !launcher.isEmpty { parts.append(launcher) }
        if let model, !model.isEmpty { parts.append(model) }
        // Nothing beyond the address to say: the folder is more useful than
        // the id alone, and the title may have been the terminal's own name.
        if parts.count == 1, !cwd.isEmpty { parts.append(cwd) }
        return parts.joined(separator: " · ")
    }

    /// Rows from a machine's daemon state. An absent, null or malformed value
    /// is no rows: that is what every daemon written before this field sends.
    public static func rows(from state: JSONValue?) -> [MachineTerminal] {
        guard let list = state?["terminals"]?.arrayValue else { return [] }
        return list.compactMap { value in
            guard let address = value["address"]?.stringValue, !address.isEmpty else { return nil }
            return MachineTerminal(
                address: address,
                cwd: value["cwd"]?.stringValue ?? "",
                name: value["name"]?.stringValue,
                agent: value["agent"]?.stringValue,
                word: value["word"]?.stringValue,
                turn: whole(value["turn"]?.numberValue).map { Int($0) } ?? 0,
                seenTurn: whole(value["seenTurn"]?.numberValue).map { Int($0) },
                launcher: value["launcher"]?.stringValue,
                model: value["model"]?.stringValue,
                since: whole(value["since"]?.numberValue) ?? 0,
                cols: whole(value["cols"]?.numberValue).map { Int($0) },
                rows: whole(value["rows"]?.numberValue).map { Int($0) }
            )
        }
    }

    /// The largest count the phone draws, as the daemon caps its own list.
    /// More than this is a machine running scripts, not a person's work.
    public static let maxRows = 50

    /// A whole number, or nothing. `Int(1e300)` is a **trap**, not a clamp:
    /// a hostile or stale payload must cost a row, never the screen.
    private static func whole(_ value: Double?) -> Int64? {
        guard let value, value.isFinite, value >= 0, value < 9_007_199_254_740_992 else { return nil }
        return Int64(value)
    }

    /// The order the daemon publishes in — blocked, then working, then the
    /// rest, each by most recent change — so the two lists cannot disagree
    /// about which terminal matters. `error` ranks with the rest here because
    /// the daemon ranks it there; the screen still marks it as needing a
    /// person, and the two are one change apart if that ordering is ever
    /// revisited.
    public static func ordered(_ rows: [MachineTerminal]) -> [MachineTerminal] {
        func rank(_ row: MachineTerminal) -> Int {
            row.isBlocked ? 2 : row.isWorking ? 1 : 0
        }
        let sorted = rows.sorted { first, second in
            if rank(first) != rank(second) { return rank(first) > rank(second) }
            if first.since != second.since { return first.since > second.since }
            return first.address < second.address
        }
        return Array(sorted.prefix(maxRows))
    }
}
