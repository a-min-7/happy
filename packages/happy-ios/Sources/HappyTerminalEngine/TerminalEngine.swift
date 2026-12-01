#if canImport(GhosttyVt)
import Foundation
import GhosttyVt

/// A terminal's state, driven by the bytes an attach delivers.
///
/// libghostty-vt parses the stream and owns the grid, modes, scrollback and
/// replies (DA/DSR and the like are handed back through a callback); this
/// wrapper is the small surface the app needs: create at a size, write bytes,
/// read the screen as text, and later walk cells for rendering.
///
/// The C library is not thread-safe per terminal. The engine serialises its
/// own calls on a private queue, and every method is safe to call from any
/// thread.
public final class TerminalEngine: @unchecked Sendable {
    // `@unchecked`: the pointer is mutable, but every call to the C library
    // happens on `queue`, so the engine is safe to hand across tasks.
    private let queue = DispatchQueue(label: "happy.terminal-engine")
    private var terminal: GhosttyTerminal?

    public let cols: Int
    public let rows: Int

    public enum EngineError: Error, Equatable {
        case createFailed(Int32)
        case formatFailed(Int32)
    }

    public init(cols: Int, rows: Int) throws {
        guard cols > 0, cols <= Int(UInt16.max), rows > 0, rows <= Int(UInt16.max) else {
            throw EngineError.createFailed(-1)
        }
        var pointer: GhosttyTerminal?
        let result = ghostty_terminal_new(nil, &pointer, UInt16(cols), UInt16(rows))
        guard result == GHOSTTY_SUCCESS, let pointer else { throw EngineError.createFailed(Int32(result.rawValue)) }
        terminal = pointer
        self.cols = cols
        self.rows = rows
    }

    deinit {
        if let terminal { ghostty_terminal_free(terminal) }
    }

    /// Feeds bytes exactly as the core emitted them.
    public func write(_ bytes: [UInt8]) {
        guard !bytes.isEmpty else { return }
        queue.sync {
            guard let terminal else { return }
            bytes.withUnsafeBufferPointer { buffer in
                ghostty_terminal_vt_write(terminal, buffer.baseAddress, buffer.count)
            }
        }
    }

    /// The screen as plain text, soft wraps unwrapped and trailing spaces
    /// trimmed — what a person reading a terminal would see, without styling.
    public func plainText() throws -> String {
        try queue.sync {
            guard let terminal else { throw EngineError.formatFailed(-1) }
            var options = GhosttyFormatterTerminalOptions()
            options.size = MemoryLayout<GhosttyFormatterTerminalOptions>.size
            options.emit = GHOSTTY_FORMATTER_FORMAT_PLAIN
            options.trim = true
            var formatter: GhosttyFormatter?
            let made = ghostty_formatter_terminal_new(nil, &formatter, terminal, options)
            guard made == GHOSTTY_SUCCESS, let formatter else { throw EngineError.formatFailed(Int32(made.rawValue)) }
            defer { ghostty_formatter_free(formatter) }
            var out: UnsafeMutablePointer<UInt8>?
            var length = 0
            let formatted = ghostty_formatter_format_alloc(formatter, nil, &out, &length)
            guard formatted == GHOSTTY_SUCCESS else { throw EngineError.formatFailed(Int32(formatted.rawValue)) }
            // An untouched screen formats to nothing, and the library then
            // hands back no buffer at all.
            guard let out, length > 0 else { return "" }
            defer { ghostty_free(nil, out, length) }
            return String(decoding: UnsafeBufferPointer(start: out, count: length), as: UTF8.self)
        }
    }
}
#endif
