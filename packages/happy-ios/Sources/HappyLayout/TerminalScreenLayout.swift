import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

/// The terminal screen: a read-only screen of monospaced text, the keys a
/// person may press, and the line they type, all above the keyboard.
///
///     | 16 [ mono text, wrapping, scrolling ] 16 |
///     |                                         |  8
///     | (↩)(esc)(tab)(←)(↑)(↓)(→)(^C)  ← scrolls |  34
///     |                                         |  8
///     | 12 [ ╭ type here …                  (↑) ╮ ] 12 |  44
///     |                                         |  max(8, safe bottom)
///
/// The text is content, not a grid: it wraps, because a terminal's own 80
/// columns are 3 pt wide on a phone (measured, 2026-12-01), and the read tier
/// is for answering an agent, not for watching a full-screen program paint.
public struct TerminalScreenLayout: Equatable, Sendable {
    public enum Metrics {
        /// The text's own margin, wider than the controls' so it reads as content.
        public static let textPaddingHorizontal: CGFloat = 16
        public static let textPaddingTop: CGFloat = 12
        public static let textPaddingBottom: CGFloat = 8
        /// The gap between the text and the keys, and between the keys and the composer.
        public static let sectionGap: CGFloat = 8
        public static let keyRowHeight: CGFloat = 34
        public static let keyPaddingHorizontal: CGFloat = 12
        public static let keyGap: CGFloat = 6
        /// The margin around a key's label, so a one-character key is not a
        /// sliver and a word is not cramped.
        public static let keyLabelPadding: CGFloat = 10
        public static let keyMinWidth: CGFloat = 34
        public static let composerPaddingHorizontal: CGFloat = 12
        public static let composerHeight: CGFloat = 44
        /// Inside the composer's rounded field.
        public static let composerInnerPadding: CGFloat = 12
        public static let sendSize: CGFloat = 30
        public static let sendTrailing: CGFloat = 8
        /// `Math.max(8, safeArea.bottom)`, as the composer's foot.
        public static let minBottomPadding: CGFloat = 8
    }

    public struct Input {
        public var size: CGSize
        /// Where the screen starts: the navigation bar's foot.
        public var top: CGFloat
        /// The horizontal safe-area insets: a landscape phone's notch.
        public var safeLeft: CGFloat
        public var safeRight: CGFloat
        public var safeBottom: CGFloat
        /// How much of the screen's foot the keyboard covers.
        public var keyboardOverlap: CGFloat
        /// The composer's own height, measured from its text.
        public var composerHeight: CGFloat
        /// The keys' measured label widths, in drawing order.
        public var keyWidths: [CGFloat]

        public init(
            size: CGSize,
            top: CGFloat = 0,
            safeLeft: CGFloat = 0,
            safeRight: CGFloat = 0,
            safeBottom: CGFloat = 0,
            keyboardOverlap: CGFloat = 0,
            composerHeight: CGFloat = Metrics.composerHeight,
            keyWidths: [CGFloat] = []
        ) {
            self.size = size
            self.top = top
            self.safeLeft = safeLeft
            self.safeRight = safeRight
            self.safeBottom = safeBottom
            self.keyboardOverlap = keyboardOverlap
            self.composerHeight = composerHeight
            self.keyWidths = keyWidths
        }
    }

    /// The text's scrollable view.
    public var text: CGRect
    /// The keys' scroll view, edge to edge; its content is inset by
    /// `keyPaddingHorizontal`, so a row wider than the phone scrolls.
    public var keys: CGRect
    /// Each key inside the scroll view's content.
    public var keyButtons: [CGRect]
    /// How wide that content is.
    public var keyContentWidth: CGFloat
    /// The composer's rounded field, which the send button sits in.
    public var composer: CGRect
    /// The line a person types, inside the composer.
    public var field: CGRect
    public var send: CGRect

    public init(_ input: Input) {
        typealias M = Metrics
        let width = max(0, input.size.width)
        let height = max(0, input.size.height)
        let left = max(0, input.safeLeft)
        let right = max(0, input.safeRight)
        // A keyboard covers the home indicator's area, so the safe inset is
        // inside it; without one, the composer sits above that area.
        let foot = input.keyboardOverlap > 0 ? M.minBottomPadding : max(M.minBottomPadding, input.safeBottom)
        let bottom = height - input.keyboardOverlap - foot
        let composerHeight = max(0, input.composerHeight)
        let composerY = max(0, bottom - composerHeight)
        composer = CGRect(x: left + M.composerPaddingHorizontal, y: composerY, width: max(0, width - left - right - 2 * M.composerPaddingHorizontal), height: composerHeight)

        let keysY = max(0, composer.minY - M.sectionGap - M.keyRowHeight)
        keys = CGRect(x: 0, y: keysY, width: width, height: M.keyRowHeight)

        var x = left + M.keyPaddingHorizontal
        var buttons: [CGRect] = []
        for labelWidth in input.keyWidths {
            let buttonWidth = max(M.keyMinWidth, labelWidth + 2 * M.keyLabelPadding)
            buttons.append(CGRect(x: x, y: 0, width: buttonWidth, height: M.keyRowHeight))
            x += buttonWidth + M.keyGap
        }
        keyButtons = buttons
        keyContentWidth = buttons.isEmpty ? 0 : x - M.keyGap + M.keyPaddingHorizontal + right

        let textY = input.top + M.textPaddingTop
        text = CGRect(
            x: left + M.textPaddingHorizontal,
            y: textY,
            width: max(0, width - left - right - 2 * M.textPaddingHorizontal),
            height: max(0, keys.minY - M.textPaddingBottom - textY)
        )

        send = CGRect(
            x: composer.maxX - M.sendTrailing - M.sendSize,
            y: composer.minY + (composerHeight - M.sendSize) / 2,
            width: M.sendSize,
            height: M.sendSize
        )
        let fieldX = composer.minX + M.composerInnerPadding
        field = CGRect(
            x: fieldX,
            y: composer.minY,
            width: max(0, send.minX - M.sectionGap - fieldX),
            height: composerHeight
        )
    }
}
