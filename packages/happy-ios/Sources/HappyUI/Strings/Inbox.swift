import Foundation
import HappyCore

extension Strings {
    /// The inbox: everything on every machine that waits on a person.
    enum Inbox {
        static var title: String { localized("native.inbox.title", "Inbox") }
        static var emptyTitle: String { localized("native.inbox.emptyTitle", "Nothing waiting") }
        static var emptyDetail: String { localized("native.inbox.emptyDetail", "Chats that need an answer, and terminals with turns you have not seen, show up here.") }
        static var open: String { localized("native.inbox.open", "Inbox") }
    }
}
