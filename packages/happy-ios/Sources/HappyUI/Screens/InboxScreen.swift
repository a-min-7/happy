#if canImport(UIKit)
import HappyCore
import HappyLayout
import HappyStore
import UIKit

/// The inbox: every machine's chats that want an answer and terminals with
/// turns nobody has seen, in one list, the most owed on top.
///
/// The rules live in `InboxDerivation`; this screen only draws its sections
/// — a machine's heading and its rows — and opens the chat or the terminal a
/// row names. It follows the account's home feed, so a machine that reports
/// a blocked terminal while the screen is open shows it without a reload.
final class InboxViewController: UIViewController {
    private let context: AppContext
    private let session: AccountSession

    private let scroll = UIScrollView()
    private let content = UIView()
    private let emptyTitle = UILabel()
    private let emptyDetail = UILabel()
    private var headerViews: [UILabel] = []
    private var rowViews: [InboxRowView] = []
    private var sections: [InboxSection] = []
    private var feed: Task<Void, Never>?

    init(context: AppContext, session: AccountSession) {
        self.context = context
        self.session = session
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    deinit { feed?.cancel() }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = Strings.Inbox.title
        view.backgroundColor = UIColor(Palette.background)
        view.accessibilityIdentifier = "inbox"

        scroll.alwaysBounceVertical = true
        scroll.showsHorizontalScrollIndicator = false
        scroll.contentInsetAdjustmentBehavior = .never
        view.addSubview(scroll)
        scroll.addSubview(content)

        emptyTitle.text = Strings.Inbox.emptyTitle
        emptyTitle.font = .systemFont(ofSize: 20, weight: .semibold)
        emptyTitle.textColor = UIColor(Palette.text)
        emptyTitle.textAlignment = .center
        emptyDetail.text = Strings.Inbox.emptyDetail
        emptyDetail.font = .systemFont(ofSize: 15)
        emptyDetail.textColor = UIColor(Palette.textSecondary)
        emptyDetail.textAlignment = .center
        emptyDetail.numberOfLines = 0
        for label in [emptyTitle, emptyDetail] { view.addSubview(label) }
        updateEmptyState()

        follow()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        updateEmptyState()
        view.setNeedsLayout()
    }

    private func follow() {
        feed = Task { [weak self, session] in
            for await snapshot in session.homeFeed.snapshots() {
                let now = Int64(Date().timeIntervalSince1970 * 1000)
                let derived = await Task.detached(priority: .userInitiated) {
                    InboxDerivation.derive(snapshot, now: now)
                }.value
                guard let self, !Task.isCancelled, derived != self.sections else { return }
                self.sections = derived
                self.rebuild()
            }
        }
    }

    private func rebuild() {
        for view in headerViews { view.removeFromSuperview() }
        for view in rowViews { view.removeFromSuperview() }
        headerViews = []
        rowViews = []
        for section in sections {
            let header = UILabel()
            header.text = section.machineName.localizedUppercase
            header.font = .systemFont(ofSize: 12, weight: .semibold)
            header.textColor = UIColor(Palette.textSecondary)
            header.accessibilityIdentifier = "inbox-section:\(section.machineId ?? "")"
            content.addSubview(header)
            headerViews.append(header)

            for item in section.items {
                let row = InboxRowView(item: item)
                row.accessibilityIdentifier = Self.identifier(for: item)
                row.onOpen = { [weak self] in self?.open(item) }
                content.addSubview(row)
                rowViews.append(row)
            }
        }
        updateEmptyState()
        view.setNeedsLayout()
    }

    private func updateEmptyState() {
        let empty = sections.isEmpty
        emptyTitle.isHidden = !empty
        emptyDetail.isHidden = !empty
        scroll.isHidden = empty
    }

    private func open(_ item: InboxItem) {
        switch item.kind {
        case .session(let id):
            push(.session(id: id), context: context)
        case .terminal(let machineId, let address):
            push(.terminal(machineId: machineId, address: address), context: context)
        }
    }

    private static func identifier(for item: InboxItem) -> String {
        switch item.kind {
        case .session(let id): return "inbox-row:session:\(id)"
        case .terminal(let machineId, let address): return "inbox-row:terminal:\(machineId):\(address)"
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let bounds = view.bounds
        let safe = view.safeAreaInsets
        // The bar is transparent and the screen sits under it: the list's
        // top is kept clear by an inset, not by moving its content.
        // The list clears the bar and switch above it and the dock below.
        if scroll.contentInset.top != safe.top {
            scroll.contentInset.top = safe.top
            scroll.verticalScrollIndicatorInsets.top = safe.top
        }
        if scroll.contentInset.bottom != safe.bottom {
            scroll.contentInset.bottom = safe.bottom
            scroll.verticalScrollIndicatorInsets.bottom = safe.bottom
        }
        scroll.frame = bounds
        let width = bounds.width
        let plan = InboxLayout.plan(sectionRows: sections.map(\.items.count), width: width)
        content.frame = CGRect(x: 0, y: 0, width: width, height: plan.contentHeight)
        scroll.contentSize = content.bounds.size

        var header = 0
        var row = 0
        for section in sections where !section.items.isEmpty {
            if header < headerViews.count {
                // The plan already carries the list's top inset.
                headerViews[header].frame = plan.headers[header]
                    .insetBy(dx: InboxLayout.Metrics.horizontalInset, dy: 0)
                header += 1
            }
            for _ in section.items where row < rowViews.count {
                rowViews[row].frame = plan.rows[row]
                row += 1
            }
        }

        // Centred in what the person can see: under the bar and switch, above
        // the dock — not the view's middle, which those cover.
        let visible = CGRect(x: 0, y: safe.top, width: bounds.width, height: max(0, bounds.height - safe.top - safe.bottom))
        let centre = CGPoint(x: visible.midX, y: visible.midY)
        let inset = InboxLayout.Metrics.horizontalInset
        emptyTitle.frame = CGRect(x: inset, y: centre.y - 44, width: bounds.width - 2 * inset, height: 28)
        emptyDetail.frame = CGRect(x: inset + 8, y: centre.y - 8, width: bounds.width - 2 * inset - 16, height: 96)
    }
}

/// One row: a state dot, its title and where it lives. A control, so the
/// whole row opens its chat or terminal.
private final class InboxRowView: UIControl {
    let item: InboxItem
    var onOpen: (() -> Void)?
    private let dot = UIView()
    private let title = UILabel()
    private let subtitle = UILabel()

    init(item: InboxItem) {
        self.item = item
        super.init(frame: .zero)
        isAccessibilityElement = true
        accessibilityLabel = [item.title, item.subtitle].filter { !$0.isEmpty }.joined(separator: ", ")
        accessibilityTraits = .button
        addTarget(self, action: #selector(tapped), for: .touchUpInside)

        dot.layer.cornerRadius = InboxLayout.Metrics.dotSize / 2
        dot.backgroundColor = Self.color(for: item.reason)
        addSubview(dot)

        title.text = item.title
        title.font = .systemFont(ofSize: 16, weight: .semibold)
        title.textColor = UIColor(Palette.text)
        title.lineBreakMode = .byTruncatingTail
        addSubview(title)

        subtitle.text = item.subtitle
        subtitle.font = .systemFont(ofSize: 13)
        subtitle.textColor = UIColor(Palette.textSecondary)
        subtitle.lineBreakMode = .byTruncatingMiddle
        addSubview(subtitle)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    @objc private func tapped() { onOpen?() }

    override func layoutSubviews() {
        super.layoutSubviews()
        let size = InboxLayout.Metrics.dotSize
        let inset = InboxLayout.Metrics.horizontalInset
        dot.frame = CGRect(x: inset, y: (bounds.height - size) / 2, width: size, height: size)
        let textX = inset + size + InboxLayout.Metrics.dotGap
        let width = bounds.width - textX - inset
        title.frame = CGRect(x: textX, y: 10, width: width, height: 21)
        subtitle.frame = CGRect(x: textX, y: 31, width: width, height: 18)
    }

    /// The dot's color, by what the row asks of a person: orange while an
    /// answer is owed, blue for something read-nothing-yet, grey for work.
    private static func color(for reason: InboxItem.Reason) -> UIColor {
        switch reason {
        case .permission, .question, .blocked: return UIColor(red: 1, green: 0.58, blue: 0, alpha: 1)
        case .unread, .done: return UIColor(red: 0, green: 0.48, blue: 1, alpha: 1)
        case .working: return UIColor(Palette.textSecondary)
        }
    }

    override var isHighlighted: Bool {
        didSet { alpha = isHighlighted ? 0.6 : 1 }
    }
}
#endif
