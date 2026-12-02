#if canImport(UIKit)
import HappyCore
import HappyLayout
import HappyTerminalEngine
import UIKit

/// A terminal that is not a chat: its screen, read from the daemon, and the
/// one line a person types back, with the keys that answer a prompt.
///
/// Three promises, from `docs/plans`' read tier:
///
/// - **It follows the daemon's own signal.** The machine feed already carries
///   the terminal's `turn` and state word; a read runs when one of those
///   changes, never on a timer (the Emacs package's stamp rule).
/// - **It is live only.** Nothing is stored: no message records, no chat, no
///   row in the offline store. Closing the screen ends it.
/// - **It is read-only when the app is not in front.** Backgrounding stops
///   the feed, exactly as `MachineScreen` stops its dwell.
final class TerminalViewController: UIViewController {
    private let context: AppContext
    private let session: AccountSession
    private let machineId: String
    private let address: String

    private let textView = UITextView()
    private let keysScroll = UIScrollView()
    private var keyButtons: [UIButton] = []
    private let composer = UIView()
    private let field = UITextField()
    private let sendButton = UIButton(type: .system)
    private let keyboardTracker = UIView()

    /// The row as the machine feed last published it; nil once it is gone.
    private var row: MachineTerminal?
    /// Whether a row was ever published, so gone can be told from not yet.
    private var sawRow = false
    /// What the last successful read was of: a change in either starts another.
    private var readTurn: Int?
    private var readWord: String?

    private var reading = false
    private var readAgain = false
    private var sending = false
    private var appeared = false
    /// The feed is running and the app is in front: reads are wanted only then.
    private var following = false
    /// A read landed before the text had a width: scroll once it does.
    private var scrollToBottomWhenLaidOut = false
    /// The reader is following the foot of the screen, as last read.
    private var pinnedToBottom = true
    private var readTimer: Timer?
    /// The live stream, when the machine could be attached: the engine parses
    /// the core's bytes and the read tier is no longer used.
    private var engine: TerminalEngine?
    private var liveTask: Task<Void, Never>?
    /// An attach is being opened: a second start must wait for this one.
    private var liveStarting = false
    /// Which live stream is current: a stopped one must not clear its
    /// successor's task when it finishes.
    private var liveGeneration = 0
    private var renderScheduled = false
    private var lastRender = Date.distantPast

    private static let keyFont = UIFont.monospacedSystemFont(ofSize: 13, weight: .medium)

    private static let keys: [(title: String, label: String, key: String)] = [
        ("⏎", "Enter", "enter"),
        ("esc", "Escape", "esc"),
        ("tab", "Tab", "tab"),
        ("↑", "Up", "up"),
        ("↓", "Down", "down"),
        ("←", "Left", "left"),
        ("→", "Right", "right"),
        ("^C", "Control-C", "ctrl+c"),
    ]

    init(context: AppContext, session: AccountSession, machineId: String, address: String) {
        self.context = context
        self.session = session
        self.machineId = machineId
        self.address = address
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func loadView() {
        view = UIView()
        view.backgroundColor = UIColor(Palette.groupedBackground)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        setPlainHeaderTitle(address)
        minimalBackButton()
        installText()
        installKeys()
        installComposer()
        installKeyboardTracker()
        // A screen that is not in front follows nothing; the selectors are
        // removed with the screen.
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(appResignedActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(appBecameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        appeared = true
        startFollowing()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        appeared = false
        stopFollowing()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let insets = view.safeAreaInsets
        let overlap = max(0, view.bounds.height - keyboardTracker.frame.minY)
        let layout = TerminalScreenLayout(.init(
            size: view.bounds.size,
            top: insets.top,
            safeLeft: insets.left,
            safeRight: insets.right,
            safeBottom: insets.bottom,
            keyboardOverlap: overlap,
            composerHeight: TerminalScreenLayout.Metrics.composerHeight,
            // The label's own width, not the button's: a system button's
            // intrinsic size carries its own padding, which would double
            // the layout's and push the last key off a 375 pt phone.
            keyWidths: Self.keys.map { key in
                (key.title as NSString).size(withAttributes: [.font: Self.keyFont]).width
            }
        ))
        textView.frame = layout.text
        keysScroll.frame = layout.keys
        keysScroll.contentSize = CGSize(width: layout.keyContentWidth, height: layout.keys.height)
        for (button, frame) in zip(keyButtons, layout.keyButtons) { button.frame = frame }
        composer.frame = layout.composer
        composer.layer.cornerRadius = layout.composer.height / 2
        field.frame = CGRect(
            x: layout.field.minX - layout.composer.minX,
            y: 0,
            width: layout.field.width,
            height: layout.field.height
        )
        sendButton.frame = CGRect(
            x: layout.send.minX - layout.composer.minX,
            y: layout.send.minY - layout.composer.minY,
            width: layout.send.width,
            height: layout.send.height
        )
        // A read that landed before this pass wrote text at width 0; now
        // that the view has its width, its wrapping and foot are real.
        if scrollToBottomWhenLaidOut, textView.bounds.width > 0 {
            scrollToBottomWhenLaidOut = false
            textView.layoutIfNeeded()
            scrollToBottom()
        }
        settleAtBottom()
    }

    // MARK: Installing

    private func installText() {
        textView.isEditable = false
        textView.isSelectable = true
        textView.alwaysBounceVertical = true
        textView.textContainerInset = .zero
        textView.textContainer.lineFragmentPadding = 0
        textView.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
        textView.textColor = UIColor(Palette.text)
        textView.backgroundColor = .clear
        textView.accessibilityLabel = address
        textView.delegate = self
        view.addSubview(textView)
    }

    private func installKeys() {
        keysScroll.showsHorizontalScrollIndicator = false
        keysScroll.alwaysBounceHorizontal = false
        // The layout already indents the row by the safe-area sides; letting
        // the scroll view add its own would double it once a row overflows.
        keysScroll.contentInsetAdjustmentBehavior = .never
        view.addSubview(keysScroll)
        keyButtons = Self.keys.map { key in
            let button = UIButton(type: .system)
            button.setTitle(key.title, for: .normal)
            button.setTitleColor(UIColor(Palette.text), for: .normal)
            button.setTitleColor(UIColor(Palette.textSecondary), for: .disabled)
            button.titleLabel?.font = Self.keyFont
            button.backgroundColor = UIColor(Palette.inputBackground)
            button.layer.cornerRadius = TerminalScreenLayout.Metrics.keyRowHeight / 4
            button.accessibilityLabel = key.label
            button.addAction(UIAction { [weak self] _ in self?.press(key.key) }, for: .touchUpInside)
            keysScroll.addSubview(button)
            return button
        }
    }

    private func installComposer() {
        composer.backgroundColor = UIColor(Palette.inputBackground)
        composer.layer.cornerRadius = TerminalScreenLayout.Metrics.composerHeight / 2
        view.addSubview(composer)

        field.placeholder = Strings.TerminalScreen.placeholder
        field.backgroundColor = .clear
        field.borderStyle = .none
        field.font = .systemFont(ofSize: 15)
        field.textColor = UIColor(Palette.inputText)
        field.returnKeyType = .send
        field.enablesReturnKeyAutomatically = true
        // What is typed goes to a shell: no sentence capitalization, no
        // autocorrection, and straight quotes and dashes stay as typed.
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.spellCheckingType = .no
        field.smartQuotesType = .no
        field.smartDashesType = .no
        field.delegate = self
        field.addTarget(self, action: #selector(fieldChanged), for: .editingChanged)
        composer.addSubview(field)

        sendButton.setImage(UIImage(
            systemName: "arrow.up.circle.fill",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 24, weight: .semibold)
        ), for: .normal)
        sendButton.tintColor = UIColor(Palette.roundButtonFill)
        sendButton.accessibilityLabel = Strings.TerminalScreen.send
        sendButton.addAction(UIAction { [weak self] _ in self?.sendTapped() }, for: .touchUpInside)
        composer.addSubview(sendButton)
        updateControls()
    }

    private func installKeyboardTracker() {
        keyboardTracker.isHidden = true
        keyboardTracker.isUserInteractionEnabled = false
        keyboardTracker.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(keyboardTracker)
        view.keyboardLayoutGuide.followsUndockedKeyboard = false
        // The text and the composer are padded from the safe area by the
        // layout; with a keyboard up, its own frame is the foot.
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        NSLayoutConstraint.activate([
            keyboardTracker.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            keyboardTracker.widthAnchor.constraint(equalToConstant: 1),
            keyboardTracker.topAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            keyboardTracker.heightAnchor.constraint(equalToConstant: 1),
        ])
    }

    // MARK: Following

    /// The machine's own snapshot, read only while this screen is on screen
    /// and the app is in front.
    private lazy var feed = VisibleFeed<MachineScreenContent> { [weak self] content in
        guard let self, self.context.account.session === self.session else { return false }
        self.apply(row: content.model?.terminals.first { $0.address == self.address })
        return true
    }

    private func startFollowing() {
        guard appeared, UIApplication.shared.applicationState == .active else { return }
        following = true
        feed.start { session.machineDetails.snapshots(machineId: machineId) }
        read()
        startLive()
    }

    private func stopFollowing() {
        // The flag, not just the feed: a read already queued behind one in
        // flight, or a timer set by an action, must not start another RPC
        // while the app is out of the front.
        following = false
        feed.stop()
        readTimer?.invalidate()
        readTimer = nil
        // The driver closes its source when cancelled, which detaches and
        // frees the daemon's slot; a fresh attach paints again on return.
        liveGeneration += 1
        liveTask?.cancel()
        liveTask = nil
        engine = nil
    }

    @objc private func appResignedActive() {
        stopFollowing()
    }

    @objc private func appBecameActive() {
        startFollowing()
    }

    /// A row changed: read again when its turn or its state word did, and say
    /// so when the terminal is gone.
    private func apply(row next: MachineTerminal?) {
        let wasGone = sawRow && row == nil
        row = next
        if next != nil { sawRow = true }
        let gone = sawRow && next == nil
        if gone != wasGone { updateControls() }
        guard let next else { return }
        if readTurn == nil || next.turn != readTurn || next.word != readWord {
            read()
        }
    }

    // MARK: Reading

    private func read() {
        guard following, liveTask == nil else { return }
        if reading {
            readAgain = true
            return
        }
        reading = true
        // What this read is *of*, taken now: the row can advance while the
        // request is in flight, and stamping the newer turn would claim a
        // screen nobody received and skip the catch-up read.
        let stampTurn = row?.turn
        let stampWord = row?.word
        let actions = session.detailActions
        let machineId = machineId
        let address = address
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let read = try await actions.readTerminal(machineId: machineId, address: address)
                self.reading = false
                // A read that lands after the live stream began is the older
                // picture: the engine's screen wins.
                guard self.liveTask == nil else { return }
                self.readTurn = stampTurn
                self.readWord = stampWord
                self.show(read.text)
            } catch {
                self.reading = false
                guard self.liveTask == nil else { return }
                // A failure is content a person can read, not an alert that
                // interrupts one: the text view says what ails it.
                let words = (error as? SessionDetailActions.Failure)?.message ?? Strings.TerminalScreen.readFailed
                self.show("\(Strings.TerminalScreen.readFailed)\n\n\(words)")
            }
            if self.readAgain {
                self.readAgain = false
                self.read()
            }
        }
    }

    /// Replaces the screen's text, keeping the person's place unless they
    /// were at the bottom — a follower stays at the bottom.
    private func show(_ text: String) {
        display(NSAttributedString(string: text, attributes: Self.plainAttributes))
    }

    /// Replaces the screen with what the program asked for: its colours,
    /// bold and italic, its underline and strike, and the cursor's cell.
    private func show(_ screen: TerminalStyledScreen) {
        let attributed = NSMutableAttributedString()
        let font = Self.baseFont
        let bold = Self.font(adding: .traitBold)
        let italic = Self.font(adding: .traitItalic)
        for run in screen.runs {
            var attributes: [NSAttributedString.Key: Any] = [.font: font]
            let foreground = Self.color(screen.foregroundColor(for: run.style))
            // Invisible cells are drawn in the background's colour, as a
            // terminal does, rather than at full strength.
            attributes[.foregroundColor] = run.style.invisible
                ? Self.color(screen.backgroundColor(for: run.style) ?? screen.background)
                : foreground
            if let background = screen.backgroundColor(for: run.style) {
                attributes[.backgroundColor] = Self.color(background)
            }
            if run.style.bold { attributes[.font] = bold }
            if run.style.italic { attributes[.font] = italic }
            if run.style.underline {
                attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
            }
            if run.style.strikethrough {
                attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            attributed.append(NSAttributedString(string: run.text, attributes: attributes))
        }
        Self.markCursor(in: attributed, screen: screen)
        display(attributed)
    }

    /// Puts the cursor's cell at its place: a block of the terminal's own
    /// foreground over the character there, or over a space where the line
    /// was trimmed.
    private static func markCursor(in text: NSMutableAttributedString, screen: TerminalStyledScreen) {
        guard let cursor = screen.cursor, cursor.visible, text.length > 0, cursor.row >= 0, cursor.column >= 0 else { return }
        let string = text.string as NSString
        var start = 0
        for _ in 0..<cursor.row {
            guard start < string.length else { return }
            let line = string.lineRange(for: NSRange(location: start, length: 0))
            guard line.length > 0 else { return }
            start = NSMaxRange(line)
        }
        guard start <= string.length else { return }
        var lineEnd = start
        while lineEnd < string.length, string.character(at: lineEnd) != 10 { lineEnd += 1 }
        let target = min(start + cursor.column, lineEnd)
        let fill = screen.backgroundColor(for: TerminalCellStyle(inverse: true)) ?? screen.foreground
        let attributes: [NSAttributedString.Key: Any] = [
            .backgroundColor: Self.color(fill),
            .foregroundColor: Self.color(screen.background),
        ]
        if target < lineEnd {
            text.addAttributes(attributes, range: NSRange(location: target, length: 1))
        } else {
            // Past the line's last character (trimmed spaces): show the block
            // where the cursor stands.
            text.insert(NSAttributedString(string: " ", attributes: attributes), at: target)
        }
    }

    /// The text beneath the screen, in the app's own ink: the read tier's
    /// plain text and the live screen's default cells both use it.
    private static var plainAttributes: [NSAttributedString.Key: Any] {
        [.font: baseFont, .foregroundColor: UIColor(Palette.text)]
    }

    private static var baseFont: UIFont {
        .monospacedSystemFont(ofSize: 13, weight: .regular)
    }

    private static func font(adding trait: UIFontDescriptor.SymbolicTraits) -> UIFont {
        guard let descriptor = baseFont.fontDescriptor.withSymbolicTraits(baseFont.fontDescriptor.symbolicTraits.union(trait)) else {
            return baseFont
        }
        return UIFont(descriptor: descriptor, size: 13)
    }

    private static func color(_ color: TerminalColor) -> UIColor {
        UIColor(
            red: CGFloat(color.red) / 255,
            green: CGFloat(color.green) / 255,
            blue: CGFloat(color.blue) / 255,
            alpha: 1
        )
    }

    /// The terminal's theme as the embedder gives it: the app's ink and
    /// paper, so a program asking for its colours hears these.
    private static var theme: (foreground: TerminalColor, background: TerminalColor) {
        (terminalColor(UIColor(Palette.text)), terminalColor(UIColor(Palette.background)))
    }

    private static func terminalColor(_ color: UIColor) -> TerminalColor {
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        guard color.getRed(&red, green: &green, blue: &blue, alpha: &alpha) else {
            return TerminalColor(red: 0, green: 0, blue: 0)
        }
        return TerminalColor(
            red: UInt8(clamping: Int((red * 255).rounded())),
            green: UInt8(clamping: Int((green * 255).rounded())),
            blue: UInt8(clamping: Int((blue * 255).rounded()))
        )
    }

    /// The shared half of both shows: keeps the person's place unless they
    /// were at the bottom, and settles the foot once the text has laid out.
    private func display(_ text: NSAttributedString) {
        let wasAtBottom = textView.text.isEmpty
            || textView.contentOffset.y >= textView.contentSize.height - textView.bounds.height - 24
        pinnedToBottom = wasAtBottom
        let offset = textView.contentOffset
        textView.attributedText = text
        // A read can land before the text has its width: at width 0 the
        // text wraps per character, `contentSize` is enormous, and scrolling
        // to its foot leaves the view below the last line — a blank screen
        // for ever. Waiting for a real width is not enough either: a text
        // view can report the previous text's `contentSize` for a moment
        // after the new one is set, so the foot is settled once more after
        // the layout has run.
        if textView.bounds.width > 0 {
            textView.layoutIfNeeded()
            if wasAtBottom {
                scrollToBottom()
            } else {
                textView.contentOffset = offset
            }
        } else {
            scrollToBottomWhenLaidOut = wasAtBottom
        }
        settleAtBottom()
    }

    /// Puts a following reader at the foot once the text view has laid the
    /// text out for real; a no-op for a reader who scrolled away.
    private func settleAtBottom() {
        guard pinnedToBottom else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.pinnedToBottom, self.textView.bounds.width > 0 else { return }
            self.textView.layoutIfNeeded()
            self.scrollToBottom()
        }
    }

    private func scrollToBottom() {
        let height = textView.contentSize.height
        textView.contentOffset = CGPoint(x: 0, y: max(0, height - textView.bounds.height))
    }

    private func readSoon() {
        readTimer?.invalidate()
        let timer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.readTimer = nil
                self?.read()
            }
        }
        timer.tolerance = 0.1
        readTimer = timer
    }

    // MARK: Live

    /// Follows the core's byte stream: one attach on a connection of the
    /// daemon's own, parsed by libghostty-vt. A machine that cannot attach
    /// keeps the read tier.
    private func startLive() {
        guard liveTask == nil, !liveStarting, following else { return }
        liveStarting = true
        let cols = row?.cols ?? 200
        let rows = row?.rows ?? 60
        guard let engine = try? TerminalEngine(
            cols: cols,
            rows: rows,
            foreground: Self.theme.foreground,
            background: Self.theme.background,
            cursor: Self.theme.foreground
        ) else { return }
        self.engine = engine
        liveGeneration += 1
        let generation = liveGeneration
        let actions = session.detailActions
        let machineId = machineId
        let address = address
        Task { @MainActor [weak self] in
            do {
                let id = try await actions.attachTerminal(machineId: machineId, address: address, cols: cols, rows: rows)
                guard let self else {
                    await actions.stopTerminalAttach(machineId: machineId, id: id)
                    return
                }
                self.liveStarting = false
                guard self.following else {
                    await actions.stopTerminalAttach(machineId: machineId, id: id)
                    return
                }
                let source = MachineTerminalAttachSource(actions: actions, machineId: machineId, id: id)
                self.configureForLive(cols: cols)
                self.liveTask = Task { @MainActor [weak self] in
                    do {
                        try await TerminalAttachDriver(engine: engine, source: source, onUpdate: { [weak self] in
                            await MainActor.run { self?.renderLive() }
                        }).run()
                    } catch {
                        // The stream ended or the app left: a read paints the
                        // last screen again on return.
                    }
                    guard let self, self.liveGeneration == generation else { return }
                    self.liveTask = nil
                }
            } catch {
                // No attach (older daemon, core gone): stay on the read tier.
                self?.liveStarting = false
            }
        }
    }

    private func renderLive() {
        guard let engine else { return }
        let wait = 0.08 - Date().timeIntervalSince(lastRender)
        guard wait <= 0 else {
            drawLive(engine)
            return
        }
        // Too soon: coalesce, so the freshest screen is the one drawn and
        // the last update of a burst is never dropped.
        guard !renderScheduled else { return }
        renderScheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in
            guard let self, let engine = self.engine else { return }
            self.renderScheduled = false
            self.drawLive(engine)
        }
    }

    private func drawLive(_ engine: TerminalEngine) {
        lastRender = Date()
        if let screen = try? engine.styledScreen() { show(screen) }
    }

    /// A terminal wider than the phone pans sideways: the text lays out at
    /// the core's own width instead of wrapping into something it never was.
    private func configureForLive(cols: Int) {
        textView.textContainer.widthTracksTextView = false
        textView.textContainer.size = CGSize(width: CGFloat(cols) * 8, height: .greatestFiniteMagnitude)
        textView.alwaysBounceHorizontal = true
    }

    // MARK: Acting

    private var gone: Bool { sawRow && row == nil }

    private func updateControls() {
        let ended = gone
        // A send in flight must not take the keyboard away: disabling a
        // first-responder field ends editing, and a slow machine would make
        // the screen untypable for the call's whole timeout. The send
        // button and the `sending` guard already refuse a second call.
        field.isEnabled = !ended
        if ended {
            field.placeholder = Strings.TerminalScreen.ended
        } else {
            field.placeholder = Strings.TerminalScreen.placeholder
        }
        for button in keyButtons { button.isEnabled = !ended && !sending }
        sendButton.isEnabled = !ended && !sending && !(field.text ?? "").isEmpty
        sendButton.tintColor = UIColor(sendButton.isEnabled ? Palette.roundButtonFill : Palette.textSecondary)
    }

    @objc private func fieldChanged() {
        updateControls()
    }

    private func sendTapped() {
        send(field.text ?? "", force: false)
    }

    private func send(_ text: String, force: Bool) {
        guard !text.isEmpty, !sending, !gone else { return }
        sending = true
        updateControls()
        let actions = session.detailActions
        let machineId = machineId
        let address = address
        Task { @MainActor [weak self] in
            do {
                _ = try await actions.sendToTerminal(machineId: machineId, address: address, text: text, force: force)
                guard let self else { return }
                self.sending = false
                // Clear only what was sent; the person may have typed on.
                if self.field.text == text { self.field.text = "" }
                self.updateControls()
                self.readSoon()
            } catch {
                guard let self else { return }
                self.sending = false
                self.updateControls()
                let words = (error as? SessionDetailActions.Failure)?.message ?? Strings.TerminalScreen.sendFailed
                // A reply can land after the screen was popped; an alert
                // from that controller would go nowhere, and the
                // confirmation would never resume.
                guard self.viewIfLoaded?.window != nil else { return }
                // Only the daemon's working refusal can be overruled with
                // force; a transport error or a lost terminal cannot, and
                // offering to retry it would fail again.
                if !force, words.contains("is working") {
                    let again = await Alerts.confirm(
                        Strings.TerminalScreen.sendAnywayTitle, words,
                        confirmTitle: Strings.TerminalScreen.sendAnyway, on: self
                    )
                    if again { self.send(text, force: true) }
                } else {
                    Alerts.show(Strings.TerminalScreen.sendFailed, words, on: self)
                }
            }
        }
    }

    private func press(_ key: String) {
        guard !sending, !gone else { return }
        sending = true
        updateControls()
        let actions = session.detailActions
        let machineId = machineId
        let address = address
        Task { @MainActor [weak self] in
            do {
                _ = try await actions.pressTerminalKeys(machineId: machineId, address: address, keys: [key])
                guard let self else { return }
                self.sending = false
                self.updateControls()
                self.readSoon()
            } catch {
                guard let self else { return }
                self.sending = false
                self.updateControls()
                let words = (error as? SessionDetailActions.Failure)?.message ?? Strings.TerminalScreen.keysFailed
                guard self.viewIfLoaded?.window != nil else { return }
                Alerts.show(Strings.TerminalScreen.keysFailed, words, on: self)
            }
        }
    }
}

extension TerminalViewController: UITextFieldDelegate {
    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        sendTapped()
        return false
    }
}

extension TerminalViewController: UITextViewDelegate {
    /// A person who scrolls up is reading history: a later read leaves them
    /// where they are until they come back to the foot.
    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard scrollView === textView else { return }
        pinnedToBottom = textView.contentOffset.y >= textView.contentSize.height - textView.bounds.height - 24
    }
}
#endif
