import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

/// Home's tab control: a two-segment switch under the chrome that chooses
/// between the session list and the inbox.
///
/// The control takes its own band between the header and the content, so the
/// list (or the inbox) starts below it. The plan hands back both the control's
/// frame and the insets the content then uses, keeping the arithmetic here.
public enum HomeTabsLayout {
    public enum Metrics {
        /// The switch itself, a little shorter than a bar button.
        public static let height: CGFloat = 32
        /// Between the chrome's foot and the switch.
        public static let top: CGFloat = 8
        /// Between the switch and the content's first row.
        public static let gap: CGFloat = 8
        public static let horizontalInset: CGFloat = 16
    }

    public struct Plan: Equatable, Sendable {
        public var frame: CGRect
        /// The material behind the switch, from the chrome's foot to the
        /// switch's own: scrolled rows pass under a blur, not under the text.
        public var backdrop: CGRect
        public var insets: HomeContentInsets
    }

    /// `room` is the list's room without tabs; the plan moves its top down by
    /// the switch's band and keeps its bottom.
    public static func plan(width: CGFloat, safeArea: LayoutInsets, room: HomeListRoom) -> Plan {
        var insets = room.insets
        // Inside a notch or the rounded edge, in landscape too.
        let left = safeArea.left + Metrics.horizontalInset
        let right = safeArea.right + Metrics.horizontalInset
        let top = insets.chromeTop + Metrics.top
        let frame = CGRect(
            x: left,
            y: top,
            width: max(0, width - left - right),
            height: Metrics.height
        )
        let backdrop = CGRect(
            x: 0,
            y: insets.chromeTop,
            width: width,
            height: frame.maxY + Metrics.gap - insets.chromeTop
        )
        insets.chromeTop = frame.maxY + Metrics.gap
        // Content never starts above the switch's foot.
        insets.contentTop = max(insets.contentTop, insets.chromeTop + HomeHeaderLayout.Metrics.contentGap)
        return Plan(frame: frame, backdrop: backdrop, insets: insets)
    }
}
