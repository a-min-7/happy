#if canImport(UIKit)
import HappyCore
import HappyIcons
import HappyLayout
import HappyStore
import UIKit

/// app/(app)/machine/[id].tsx: the daemon's status with Stop Daemon, the
/// CLIs it found, its recent sessions, the machine's details and Delete.
/// The pencil in the header renames it (metadata `displayName`).
final class MachineViewController: UIViewController {
    private let context: AppContext
    private let session: AccountSession
    private let machineId: String
    private let list = GroupedListView()
    /// What the screen shows, worked out off the main thread by the
    /// account's machine feed; nil until the first one.
    private var content: MachineScreenContent?
    private var stoppingDaemon = false
    private var renaming = false
    private var deleting = false
    private var notFound: DetailMessageView?

    /// A row counts as looked at after it has stayed on screen this long
    /// without a scroll (`docs/plans/herdr-terminals-seen-writeback.md` §5):
    /// the smallest dwell that separates reading from scrolling past, so a
    /// peek marks nothing. The number is a starting point, not a measurement.
    private static let dwell: TimeInterval = 2

    /// The terminals as drawn now, so a mark can ask whether a row is on
    /// screen — the group alone cannot say where its rows ended up.
    private var terminalRows: [(row: ItemRowView, terminal: MachineTerminal)] = []
    /// What this visit has already asked the daemon to mark, per address.
    /// Cleared when the screen goes: "you left" is not "you looked".
    private var written: [String: Int] = [:]
    private var dwellTimer: Timer?

    init(context: AppContext, session: AccountSession, machineId: String) {
        self.context = context
        self.session = session
        self.machineId = machineId
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func loadView() {
        view = UIView()
        view.backgroundColor = UIColor(Palette.groupedBackground)
        view.addSubview(list)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        // Header.tsx's title and every row's Text scale; the rows are
        // measured from their labels as drawn, as Settings' are.
        followsTextSize()
        // Screens pushed from here go back with the chevron alone.
        minimalBackButton()
        // A dwell that runs while the phone is locked or the screen is behind
        // another view controller would mark rows nobody is looking at.
        // Selector observers: UIKit removes them when the screen goes.
        list.delegate = self
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(appResignedActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(appBecameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc private func appResignedActive() {
        stopDwelling()
    }

    @objc private func appBecameActive() {
        scheduleDwell()
    }

    /// The machine and its recent sessions, read only while this screen is
    /// on screen.
    private lazy var feed = VisibleFeed<MachineScreenContent> { [weak self] content in
        guard let self, self.context.account.session === self.session else { return false }
        ApplyPerf.measure(.screen) {
            // A new metadata version alone only updates what a rename
            // sends; the rows rebuild when what they show did.
            let rebuilds = content.model != self.content?.model || self.content == nil
            self.content = content
            if rebuilds { self.rebuild() }
            return rebuilds ? 1 : 0
        }
        return true
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        feed.start { session.machineDetails.snapshots(machineId: machineId) }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        feed.stop()
        stopDwelling()
        // The next visit looks again; an address must never be treated as
        // seen because a previous visit wrote it.
        written.removeAll()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        scheduleDwell()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        list.frame = view.bounds
        notFound?.frame = view.bounds
        // The rows have frames only after this pass; the dwell starts once
        // there is something on screen to read.
        scheduleDwell()
    }

    private var machine: MachineRecord? {
        content?.machine
    }

    // MARK: Building

    private func rebuild() {
        guard let content else { return }
        guard let model = content.model else {
            setPlainHeaderTitle("")
            navigationItem.rightBarButtonItem = nil
            list.isHidden = true
            if notFound == nil {
                let message = DetailMessageView(lead: nil, lines: [
                    .init(text: Strings.MachineDetail.notFound, style: SecondaryTextStyles.machineNotFound, color: SecondaryPalette.notFound),
                ])
                notFound = message
                view.addSubview(message)
                message.frame = view.bounds
            }
            return
        }
        notFound?.removeFromSuperview()
        notFound = nil
        list.isHidden = false
        setPlainHeaderTitle(model.name)
        navigationItem.rightBarButtonItem = renameButton()

        var sections: [UIView] = [daemonGroup(model)]
        if let cli = model.cliAvailability { sections.append(cliGroup(cli)) }
        // What runs now outranks what ran recently, so the terminals sit above
        // the recent sessions.
        if !model.terminals.isEmpty { sections.append(terminalsGroup(model.terminals)) }
        if !model.recentSessions.isEmpty { sections.append(sessionsGroup(model.recentSessions)) }
        sections.append(machineGroup(model))
        let danger = dangerZone()
        sections.append(danger.group)
        list.sections = sections
        // Title colours go on last: rows re-apply their own when they change.
        danger.tint()
        tintDaemonTitle?()
        // A new turn arrived while the screen was open: it starts a fresh
        // dwell, so reading the new state marks it too.
        scheduleDwell()
    }

    private var tintDaemonTitle: (() -> Void)?

    private func renameButton() -> UIBarButtonItem {
        // Octicons pencil 24 in the text colour, dimmed while renaming.
        let button = UIBarButtonItem(image: .icon(.octicons("pencil"), size: 24), style: .plain, target: self, action: #selector(renameTapped))
        button.tintColor = UIColor(Palette.text)
        button.isEnabled = !renaming
        button.accessibilityLabel = Strings.MachineDetail.renameTitle
        return button
    }

    private func info(_ title: String, subtitle: String? = nil, detail: String? = nil) -> ItemRowView {
        ItemRowView(title: title, subtitle: subtitle, detail: detail)
    }

    private func daemonGroup(_ model: MachineDetailsModel) -> ItemGroupView {
        typealias S = Strings.MachineDetail
        var rows: [ItemRowView] = []
        let status = info(S.status, detail: model.online ? Strings.Status.online : Strings.Status.offline)
        status.showsChevron = false
        status.tintDetail(model.online ? SecondaryPalette.green : Palette.textSecondary)
        rows.append(status)

        let stopTint = model.online ? SecondaryPalette.orange : Palette.textSecondary
        let stop = ItemRowView(title: S.stopDaemon)
        if model.online && !stoppingDaemon {
            stop.onTap = { [weak self] in self?.confirmStopDaemon() }
        }
        stop.trailingView = DetailTrailingIcon(.ionicons("stop-circle"), size: 20, tint: stopTint)
        stop.isLoading = stoppingDaemon
        rows.append(stop)
        tintDaemonTitle = { stop.tintTitle(stopTint) }

        if let daemon = model.daemon {
            if let pid = daemon.pid {
                let row = info(S.lastKnownPid, subtitle: pid)
                row.monoSubtitle(SecondaryTextStyles.monoSubtitle)
                rows.append(row)
            }
            if let port = daemon.httpPort {
                let row = info(S.lastKnownHttpPort, subtitle: port)
                row.monoSubtitle(SecondaryTextStyles.monoSubtitle)
                rows.append(row)
            }
            if let started = daemon.startedAt {
                rows.append(info(S.startedAt, subtitle: SessionDetails.localeDateTime(started)))
            }
            if let version = daemon.cliVersion {
                let row = info(S.cliVersion, subtitle: version)
                row.monoSubtitle(SecondaryTextStyles.monoSubtitle)
                rows.append(row)
            }
        }
        rows.append(info(S.daemonStateVersion, subtitle: String(model.daemonStateVersion)))
        return ItemGroupView(rows: rows)
    }

    private func cliGroup(_ cli: MachineDetailsModel.CLIAvailability) -> ItemGroupView {
        typealias S = Strings.MachineDetail
        func row(_ name: String, _ installed: Bool) -> ItemRowView {
            let row = ItemRowView(title: name)
            row.showsChevron = false
            row.trailingView = DetailTrailingText(installed ? S.cliInstalled : S.cliNotFound, color: installed ? SecondaryPalette.green : Palette.textSecondary)
            return row
        }
        var rows = [row("Claude", cli.claude), row("Codex", cli.codex), row("Gemini", cli.gemini), row("OpenClaw", cli.openclaw)]
        if let rig = cli.rig { rows.append(row("Rig", rig)) }
        let detected = ItemRowView(title: S.lastDetected, subtitle: SessionDetails.localeDateTime(cli.detectedAt))
        detected.showsChevron = false
        rows.append(detected)
        return ItemGroupView(title: S.cliAvailability, rows: rows)
    }

    /// The core's terminals: what is running on this machine right now that is
    /// not a session. The row opens the terminal's own screen — its text, the
    /// line a person types and the keys a prompt asks for — never a chat.
    private func terminalsGroup(_ terminals: [MachineTerminal]) -> ItemGroupView {
        var drawn: [(row: ItemRowView, terminal: MachineTerminal)] = []
        let group = ItemGroupView(title: Strings.MachineDetail.terminals, rows: terminals.map { terminal in
            let row = ItemRowView(
                title: terminal.displayTitle,
                subtitle: terminal.subtitle
            ) { [weak self] in
                guard let self else { return }
                push(.terminal(machineId: machineId, address: terminal.address), context: context)
            }
            // The chevron shows only while nothing else trails the row; a
            // done or blocked dot replaces it, as it does on a session row.
            applyDot(terminal, to: row)
            drawn.append((row, terminal))
            return row
        })
        terminalRows = drawn
        return group
    }

    // MARK: Looking

    /// Blue is "done", orange is "needs a person" (blocked or error) — the
    /// same two dots the session rows use, and nothing for working or idle so
    /// a busy machine is not a wall of alarms. This visit's own writes count,
    /// so the dot clears at the moment the person looked.
    private func applyDot(_ terminal: MachineTerminal, to row: ItemRowView) {
        guard terminal.needsAttention || terminal.isDone(seenAlso: written[terminal.address]) else {
            row.trailingView = nil
            return
        }
        let tint = terminal.needsAttention ? Palette.sessionBlockedDot : Palette.sessionReadyDot
        row.trailingView = DetailTrailingIcon(.ionicons("ellipse"), size: 10, tint: tint)
    }

    private func stopDwelling() {
        dwellTimer?.invalidate()
        dwellTimer = nil
    }

    /// Starts the dwell when a terminal that could be raised is on screen.
    private func scheduleDwell() {
        stopDwelling()
        guard UIApplication.shared.applicationState == .active,
              viewIfLoaded?.window != nil,
              // A drag or its deceleration is the person moving past rows, and
              // a model update must not start a clock under one.
              !list.isTracking, !list.isDragging, !list.isDecelerating,
              // Whether the row is actually visible is decided when the timer
              // fires; here it is enough that something could be raised, so a
              // model update while the person reads still starts the clock.
              terminalRows.contains(where: { $0.terminal.seenMark(after: written[$0.terminal.address]) != nil })
        else { return }
        let timer = Timer.scheduledTimer(withTimeInterval: Self.dwell, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.dwellTimer = nil
                self?.dwellElapsed()
            }
        }
        timer.tolerance = 0.2
        dwellTimer = timer
    }

    private func dwellElapsed() {
        // Visibility is asked again now: the person may have scrolled away
        // while the timer ran, and only a row still on screen counts.
        send(visibleMarks())
    }

    /// The rows drawn inside the list, each with the mark it could raise.
    private func visibleMarks() -> [TerminalSeen] {
        let bounds = list.bounds
        guard !bounds.isEmpty else { return [] }
        return terminalRows.compactMap { entry in
            guard !entry.row.isHidden else { return nil }
            let frame = entry.row.convert(entry.row.bounds, to: list)
            guard frame.height > 0, bounds.intersects(frame) else { return nil }
            return entry.terminal.seenMark(after: written[entry.terminal.address])
        }
    }

    /// Tells the daemon what the person has read, then draws those rows as
    /// seen at once; the label comes back through the model a round trip
    /// later and changes nothing the person can see.
    private func send(_ marks: [TerminalSeen]) {
        guard !marks.isEmpty else { return }
        for mark in marks { written[mark.address] = mark.turn }
        for entry in terminalRows { applyDot(entry.terminal, to: entry.row) }
        let actions = session.detailActions
        let id = machineId
        Task { @MainActor [weak self] in
            let applied = await actions.markTerminalsSeen(machineId: id, rows: marks)
            // nil is "never reached the daemon": the dots come back, and the
            // next time the rows are looked at they are sent again.
            guard let self, applied == nil else { return }
            for mark in marks where self.written[mark.address] == mark.turn {
                self.written.removeValue(forKey: mark.address)
            }
            for entry in self.terminalRows { self.applyDot(entry.terminal, to: entry.row) }
        }
    }

    private func sessionsGroup(_ sessions: [MachineDetailsModel.RecentSession]) -> ItemGroupView {        ItemGroupView(title: Strings.MachineDetail.sessions, rows: sessions.map { recent in
            let row = ItemRowView(
                title: recent.title ?? Strings.Session.newChat,
                subtitle: recent.subtitle ?? Strings.MachineDetail.unknown
            ) { [weak self] in
                guard let self else { return }
                push(.session(id: recent.id), context: context)
            }
            row.trailingView = DetailTrailingIcon(.ionicons("chevron-forward"), size: 20, tint: SecondaryPalette.chevron)
            return row
        })
    }

    private func machineGroup(_ model: MachineDetailsModel) -> ItemGroupView {
        typealias S = Strings.MachineDetail
        var rows = [info(S.host, subtitle: model.host)]
        let id = info(S.machineId, subtitle: model.machineId)
        id.monoSubtitle(SecondaryTextStyles.monoSubtitleSmall)
        rows.append(id)
        if let username = model.username { rows.append(info(S.username, subtitle: username)) }
        if let home = model.homeDirectory {
            let row = info(S.homeDirectory, subtitle: home)
            row.monoSubtitle(SecondaryTextStyles.monoSubtitle)
            rows.append(row)
        }
        if let platform = model.platform { rows.append(info(S.platform, subtitle: platform)) }
        if let arch = model.architecture { rows.append(info(S.architecture, subtitle: arch)) }
        rows.append(info(S.lastSeen, subtitle: model.lastSeen.map { SessionDetails.localeDateTime($0) } ?? S.never))
        rows.append(info(S.metadataVersion, subtitle: String(model.metadataVersion)))
        return ItemGroupView(title: S.machineGroup, rows: rows)
    }

    private func dangerZone() -> (group: ItemGroupView, tint: () -> Void) {
        typealias S = Strings.MachineDetail
        let row = ItemRowView(title: S.delete)
        row.showsChevron = false
        if !deleting {
            row.onTap = { [weak self] in self?.confirmDelete() }
        }
        row.trailingView = DetailTrailingIcon(.ionicons("trash-outline"), size: 20, tint: SecondaryPalette.red)
        row.isLoading = deleting
        return (ItemGroupView(title: S.dangerZone, footer: S.deleteFooter, rows: [row]), { row.tintTitle(SecondaryPalette.red) })
    }

    // MARK: Actions

    private func confirmStopDaemon() {
        typealias S = Strings.MachineDetail
        let alert = UIAlertController(title: S.stopDaemonTitle, message: S.stopDaemonMessage, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: S.stopDaemonCancel, style: .cancel))
        alert.addAction(UIAlertAction(title: S.stopDaemonConfirm, style: .destructive) { [weak self] _ in self?.stopDaemon() })
        present(alert, animated: true)
    }

    private func stopDaemon() {
        let actions = session.detailActions
        let id = machineId
        stoppingDaemon = true
        rebuild()
        Task { @MainActor [weak self] in
            do {
                let message = try await actions.stopDaemon(machineId: id)
                if let self { Alerts.show(Strings.MachineDetail.daemonStopped, message, on: self) }
            } catch {
                if let self { Alerts.show(Strings.Common.error, Strings.MachineDetail.stopDaemonFailed, on: self) }
            }
            self?.stoppingDaemon = false
            self?.rebuild()
        }
    }

    @objc private func renameTapped() {
        typealias S = Strings.MachineDetail
        guard let machine, let model = content?.model, !renaming else { return }
        let actions = session.detailActions
        Task { @MainActor [weak self] in
            guard let self, let name = await DetailAlerts.prompt(
                S.renameTitle, S.renameMessage,
                defaultValue: model.displayName,
                placeholder: model.hostPlaceholder ?? S.renamePlaceholder,
                confirmTitle: S.rename,
                on: self
            ) else { return }
            renaming = true
            rebuild()
            do {
                try await actions.renameMachine(machine, displayName: name)
                Alerts.show(Strings.Common.success, S.renamed, on: self)
            } catch {
                Alerts.show(S.renameErrorTitle, (error as? LocalizedError)?.errorDescription ?? S.renameFailed, on: self)
            }
            renaming = false
            rebuild()
        }
    }

    private func confirmDelete() {
        typealias S = Strings.MachineDetail
        let actions = session.detailActions
        let id = machineId
        Task { @MainActor [weak self] in
            guard let self else { return }
            let confirmed = await DetailAlerts.confirm(
                S.deleteConfirmTitle, S.deleteConfirmMessage,
                confirmTitle: Strings.Common.delete, destructive: true, on: self
            )
            guard confirmed else { return }
            deleting = true
            rebuild()
            let result = await actions.deleteMachine(machineId: id)
            deleting = false
            rebuild()
            if result.success {
                navigationController?.popViewController(animated: true)
            } else {
                Alerts.show(Strings.Common.error, result.message.flatMap { $0.isEmpty ? nil : $0 } ?? S.deleteFailed, on: self)
            }
        }
    }
}

// MARK: - Scrolling

extension MachineViewController: UIScrollViewDelegate {
    /// A drag is the person moving past rows, not reading them.
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        stopDwelling()
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { scheduleDwell() }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        scheduleDwell()
    }

    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) {
        scheduleDwell()
    }
}
#endif
