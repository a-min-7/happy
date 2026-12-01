import Foundation
import HappyCore

extension Strings {
    /// The terminal screen: a read-only view of a terminal that is not a chat,
    /// with the one line a person types into it. Not in happy-app's catalogs:
    /// every language's are in `TranslationCatalog.nativeSources`
    /// (`terminalScreenSources`).
    enum TerminalScreen {
        static var placeholder: String { localized("native.terminal.placeholder", "Type into the terminal") }
        static var send: String { localized("native.terminal.send", "Send") }
        static var sendAnywayTitle: String { localized("native.terminal.sendAnywayTitle", "Send anyway?") }
        static var sendAnyway: String { localized("native.terminal.sendAnyway", "Send anyway") }
        static var readFailed: String { localized("native.terminal.readFailed", "Could not read the terminal.") }
        static var ended: String { localized("native.terminal.ended", "This terminal is no longer running.") }
        static var sendFailed: String { localized("native.terminal.sendFailed", "The text did not go in.") }
        static var keysFailed: String { localized("native.terminal.keysFailed", "The key did not go in.") }
        /// The chat's request for a session waiting in its terminal.
        static var openButton: String { localized("native.terminal.openButton", "Open the terminal") }
    }
}
