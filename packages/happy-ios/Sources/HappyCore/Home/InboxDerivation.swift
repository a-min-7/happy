import Foundation
import HappyStore
import HappyWire

/// One thing waiting in the inbox: a chat that wants a person, or a terminal
/// with a turn nobody has looked at, on any machine.
///
/// A row carries only what a list draws — the kind it opens, the reason it is
/// here, and its words — so the screen stays a renderer and the rules stay in
/// one testable place.
public struct InboxItem: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case session(id: String)
        case terminal(machineId: String, address: String)
    }

    /// Why the row is in the inbox. The order here is the order a person
    /// owes: an answer first, then something to read, then work to watch.
    public enum Reason: Equatable, Sendable {
        /// A session waits on a permission.
        case permission
        /// A session asks a question.
        case question
        /// A reply nobody has read.
        case unread
        /// A terminal's program is blocked, or failed.
        case blocked
        /// A terminal finished a turn nobody has seen.
        case done
        /// A terminal is working on a turn nobody has seen.
        case working
    }

    public var kind: Kind
    public var reason: Reason
    public var title: String
    public var subtitle: String
    public var machineId: String?
    /// The last activity that put it here, ms since the epoch.
    public var at: Int64

    public init(kind: Kind, reason: Reason, title: String, subtitle: String, machineId: String?, at: Int64) {
        self.kind = kind
        self.reason = reason
        self.title = title
        self.subtitle = subtitle
        self.machineId = machineId
        self.at = at
    }

    /// Attention first: a person owes an answer to `.permission`, `.question`
    /// and `.blocked`; then comes something to read (`.unread`, `.done`);
    /// work in progress (`.working`) comes last.
    public var rank: Int { InboxItem.rank(of: reason) }

    public static func rank(of reason: Reason) -> Int {
        switch reason {
        case .permission, .question, .blocked: return 0
        case .unread, .done: return 1
        case .working: return 2
        }
    }
}

/// One machine's rows, ordered among themselves.
public struct InboxSection: Equatable, Sendable {
    public var machineId: String?
    public var machineName: String
    public var items: [InboxItem]

    public init(machineId: String?, machineName: String, items: [InboxItem]) {
        self.machineId = machineId
        self.machineName = machineName
        self.items = items
    }

    /// The best row's standing, which is the section's own.
    public var rank: Int { items.map(\.rank).min() ?? Int.max }
}

public enum InboxRules {
    /// A `done` terminal older than this leaves the inbox; its machine keeps
    /// it. "Stale for hours" from the plan, made a number.
    public static let staleDoneAfter: Int64 = 6 * 60 * 60 * 1000
}

/// What the inbox shows, from one home snapshot and the clock.
///
/// Every datum is already published: a session's pending requests, questions
/// and unread flag from its record; a terminal's word, turn and `seenTurn`
/// from its machine's daemon state. Nothing here talks to a daemon.
public enum InboxDerivation {
    public static func derive(_ snapshot: LegacyHomeSnapshot, now: Int64) -> [InboxSection] {
        let machines = Dictionary(snapshot.machines.machines.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let projects = Dictionary(snapshot.projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })

        var items: [InboxItem] = []
        for session in snapshot.sessions {
            if let item = sessionItem(session, projects: projects) { items.append(item) }
        }
        for machine in snapshot.machines.machines {
            for terminal in MachineTerminal.rows(from: machine.daemonState) {
                if let item = terminalItem(terminal, machine: machine, now: now) { items.append(item) }
            }
        }

        // Group by machine, each group ordered by its best row: a machine
        // with an answer wanted heads one that only has work to watch.
        var sections: [InboxSection] = []
        for machine in snapshot.machines.machines {
            let mine = items.filter { $0.machineId == machine.id }
            guard !mine.isEmpty else { continue }
            sections.append(InboxSection(
                machineId: machine.id,
                machineName: MachineChoice.machineName(machine),
                items: ordered(mine)
            ))
        }
        let unplaced = items.filter { item in
            item.machineId == nil || machines[item.machineId!] == nil
        }
        if !unplaced.isEmpty {
            sections.append(InboxSection(machineId: nil, machineName: "Unknown machine", items: ordered(unplaced)))
        }
        return sections.sorted { first, second in
            if first.rank != second.rank { return first.rank < second.rank }
            let firstAt = first.items.first?.at ?? 0
            let secondAt = second.items.first?.at ?? 0
            if firstAt != secondAt { return firstAt > secondAt }
            return first.machineName.localizedStandardCompare(second.machineName) == .orderedAscending
        }
    }

    /// A session is here when it wants an answer, or has a reply nobody read.
    private static func sessionItem(_ session: SessionRecord, projects: [String: ProjectRecord]) -> InboxItem? {
        let state = SessionState(session)
        let reason: InboxItem.Reason
        switch state {
        case .permissionRequired: reason = .permission
        case .inputRequired: reason = .question
        case .waiting, .thinking:
            // A reply is unread until someone reads it, even while the next
            // turn is already running.
            guard session.unread else { return nil }
            reason = .unread
        case .disconnected:
            return nil
        }
        let place = SessionPlace(session, projects: projects)
        let subtitle = [place.workspaceName, place.projectName]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
        return InboxItem(
            kind: .session(id: session.id),
            reason: reason,
            title: session.title ?? "New chat",
            subtitle: subtitle,
            machineId: session.metadata?["machineId"]?.stringValue,
            at: session.lastActivityAt
        )
    }

    /// A terminal is here when its program needs a person, when it finished
    /// a turn nobody saw (unless that was hours ago), or when it is working
    /// on a turn beyond the one a person last looked at.
    private static func terminalItem(_ terminal: MachineTerminal, machine: MachineRecord, now: Int64) -> InboxItem? {
        let reason: InboxItem.Reason
        if terminal.needsAttention {
            reason = .blocked
        } else if terminal.isDone {
            if terminal.since > 0, now - terminal.since > InboxRules.staleDoneAfter { return nil }
            reason = .done
        } else if terminal.isWorking, terminal.turn > (terminal.seenTurn ?? -1) {
            // No seen label means nobody is known to have looked, which is
            // not the same as having looked.
            reason = .working
        } else {
            return nil
        }
        let subtitle = [terminal.folderName, terminal.address]
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
        return InboxItem(
            kind: .terminal(machineId: machine.id, address: terminal.address),
            reason: reason,
            title: terminal.displayTitle,
            subtitle: subtitle,
            machineId: machine.id,
            at: terminal.since
        )
    }

    /// Rank first, then the latest change; the address or id keeps it stable.
    private static func ordered(_ items: [InboxItem]) -> [InboxItem] {
        items.sorted { first, second in
            if first.rank != second.rank { return first.rank < second.rank }
            if first.at != second.at { return first.at > second.at }
            guard let firstKey = stableKey(first) else { return false }
            guard let secondKey = stableKey(second) else { return true }
            return firstKey < secondKey
        }
    }

    private static func stableKey(_ item: InboxItem) -> String? {
        switch item.kind {
        case .session(let id): return id
        case .terminal(_, let address): return address
        }
    }
}
