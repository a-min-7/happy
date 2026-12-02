import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif

/// The inbox's vertical plan: a machine's heading, then its rows, section
/// after section, with the list's own top and bottom breathing room.
///
/// Pure geometry: the screen measures nothing here, and the test pins exact
/// frames. A section with no rows has no heading, so `sectionRows` carries
/// counts only for the sections that show.
public enum InboxLayout {
    public enum Metrics {
        public static let rowHeight: CGFloat = 56
        public static let headerHeight: CGFloat = 30
        public static let topInset: CGFloat = 12
        public static let bottomInset: CGFloat = 32
        public static let horizontalInset: CGFloat = 16
        /// The coloured dot at a row's head, and the gap after it.
        public static let dotSize: CGFloat = 8
        public static let dotGap: CGFloat = 12
    }

    public struct Plan: Equatable, Sendable {
        /// One per section, in section order.
        public var headers: [CGRect]
        /// One per row, in section order.
        public var rows: [CGRect]
        /// The scroll view's content height.
        public var contentHeight: CGFloat
    }

    public static func plan(sectionRows: [Int], width: CGFloat) -> Plan {
        var headers: [CGRect] = []
        var rows: [CGRect] = []
        var y = Metrics.topInset
        for count in sectionRows where count > 0 {
            headers.append(CGRect(x: 0, y: y, width: width, height: Metrics.headerHeight))
            y += Metrics.headerHeight
            for _ in 0..<count {
                rows.append(CGRect(x: 0, y: y, width: width, height: Metrics.rowHeight))
                y += Metrics.rowHeight
            }
        }
        return Plan(headers: headers, rows: rows, contentHeight: y + Metrics.bottomInset)
    }
}
