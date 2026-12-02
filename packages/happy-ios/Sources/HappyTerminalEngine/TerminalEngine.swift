#if canImport(GhosttyVt)
import Foundation
import GhosttyVt

/// A terminal's state, driven by the bytes an attach delivers.
///
/// libghostty-vt parses the stream and owns the grid, modes, scrollback and
/// replies (DA/DSR and the like are handed back through a callback); this
/// wrapper is the small surface the app needs: create at a size, write bytes,
/// read the screen as text, and read it again with the styling the program
/// asked for.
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

    public init(
        cols: Int,
        rows: Int,
        foreground: TerminalColor? = nil,
        background: TerminalColor? = nil,
        cursor: TerminalColor? = nil
    ) throws {
        guard cols > 0, cols <= Int(UInt16.max), rows > 0, rows <= Int(UInt16.max) else {
            throw EngineError.createFailed(-1)
        }
        var pointer: GhosttyTerminal?
        let result = ghostty_terminal_new(nil, &pointer, UInt16(cols), UInt16(rows))
        guard result == GHOSTTY_SUCCESS, let pointer else { throw EngineError.createFailed(Int32(result.rawValue)) }
        // The library ships a palette but no foreground or background: those
        // are the embedder's theme, and a program that asks (OSC 10/11) must
        // hear the same colors the screen is drawn with.
        if var color = foreground.map(\.ghosttyColor) {
            _ = ghostty_terminal_set(pointer, GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND, &color)
        }
        if var color = background.map(\.ghosttyColor) {
            _ = ghostty_terminal_set(pointer, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND, &color)
        }
        if var color = cursor.map(\.ghosttyColor) {
            _ = ghostty_terminal_set(pointer, GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, &color)
        }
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
            return String(decoding: try format(terminal, options: options), as: UTF8.self)
        }
    }

    /// The screen with the styling its program asked for: foreground and
    /// background colors, bold, faint, italic, underline and strikethrough,
    /// plus where the cursor is — everything a renderer needs to draw the
    /// grid rather than its words.
    public func styledScreen() throws -> TerminalStyledScreen {
        try queue.sync {
            guard let terminal else { throw EngineError.formatFailed(-1) }
            var options = GhosttyFormatterTerminalOptions()
            options.size = MemoryLayout<GhosttyFormatterTerminalOptions>.size
            // VT keeps every SGR the program emitted (and the formatter's
            // own resets), which the parser below turns into runs.
            options.emit = GHOSTTY_FORMATTER_FORMAT_VT
            options.trim = true
            let bytes = try format(terminal, options: options)

            var cursorX: UInt16 = 0
            var cursorY: UInt16 = 0
            var cursorVisible = false
            var palette = [GhosttyColorRgb](repeating: GhosttyColorRgb(r: 0, g: 0, b: 0), count: 256)
            var foreground = GhosttyColorRgb(r: 0, g: 0, b: 0)
            var background = GhosttyColorRgb(r: 0, g: 0, b: 0)
            _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_CURSOR_X, &cursorX)
            _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_CURSOR_Y, &cursorY)
            _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_CURSOR_VISIBLE, &cursorVisible)
            _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_COLOR_PALETTE, &palette)
            _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND, &foreground)
            _ = ghostty_terminal_get(terminal, GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND, &background)

            return TerminalStyledScreen(
                runs: StyledTextParser.parse(bytes),
                cursor: TerminalStyledScreen.Cursor(row: Int(cursorY), column: Int(cursorX), visible: cursorVisible),
                palette: palette.map { TerminalColor(red: $0.r, green: $0.g, blue: $0.b) },
                foreground: TerminalColor(red: foreground.r, green: foreground.g, blue: foreground.b),
                background: TerminalColor(red: background.r, green: background.g, blue: background.b)
            )
        }
    }

    /// Runs the formatter and hands back its bytes; the caller decodes them.
    private func format(_ terminal: GhosttyTerminal, options: GhosttyFormatterTerminalOptions) throws -> [UInt8] {
        var options = options
        var formatter: GhosttyFormatter?
        let made = ghostty_formatter_terminal_new(nil, &formatter, terminal, options)
        guard made == GHOSTTY_SUCCESS, let formatter else { throw EngineError.formatFailed(Int32(made.rawValue)) }
        defer { ghostty_formatter_free(formatter) }
        var out: UnsafeMutablePointer<UInt8>?
        var length = 0
        let formatted = ghostty_formatter_format_alloc(formatter, nil, &out, &length)
        guard formatted == GHOSTTY_SUCCESS else { throw EngineError.formatFailed(Int32(formatted.rawValue)) }
        // An untouched screen formats to nothing, and the library then hands
        // back no buffer at all.
        guard let out, length > 0 else { return [] }
        defer { ghostty_free(nil, out, length) }
        return Array(UnsafeBufferPointer(start: out, count: length))
    }
}

// MARK: - Styled screen

/// An RGB terminal color.
public struct TerminalColor: Equatable, Sendable {
    public var red: UInt8
    public var green: UInt8
    public var blue: UInt8

    public init(red: UInt8, green: UInt8, blue: UInt8) {
        self.red = red
        self.green = green
        self.blue = blue
    }

    /// The library's own color shape, for the calls that take one.
    var ghosttyColor: GhosttyColorRgb {
        GhosttyColorRgb(r: red, g: green, b: blue)
    }
}

/// Where a cell's color comes from: the terminal's default, its 256-color
/// palette, or an RGB the program named outright.
public enum TerminalColorSpec: Equatable, Sendable {
    case `default`
    case palette(Int)
    case rgb(TerminalColor)
}

/// One cell's style, as the program's SGR described it.
public struct TerminalCellStyle: Equatable, Sendable {
    public var foreground: TerminalColorSpec
    public var background: TerminalColorSpec
    public var bold: Bool
    public var faint: Bool
    public var italic: Bool
    public var underline: Bool
    public var strikethrough: Bool
    public var inverse: Bool
    public var invisible: Bool

    public init(
        foreground: TerminalColorSpec = .default,
        background: TerminalColorSpec = .default,
        bold: Bool = false,
        faint: Bool = false,
        italic: Bool = false,
        underline: Bool = false,
        strikethrough: Bool = false,
        inverse: Bool = false,
        invisible: Bool = false
    ) {
        self.foreground = foreground
        self.background = background
        self.bold = bold
        self.faint = faint
        self.italic = italic
        self.underline = underline
        self.strikethrough = strikethrough
        self.inverse = inverse
        self.invisible = invisible
    }
}

/// A stretch of the screen that shares one style.
public struct TerminalStyledRun: Equatable, Sendable {
    public var text: String
    public var style: TerminalCellStyle

    public init(text: String, style: TerminalCellStyle) {
        self.text = text
        self.style = style
    }
}

/// The screen as the renderer draws it.
public struct TerminalStyledScreen: Equatable, Sendable {
    /// The text in reading order, one run per style change; lines are the
    /// terminal's rows, soft-wrapped ones included.
    public var runs: [TerminalStyledRun]
    /// Where the program's cursor is, in cells.
    public var cursor: Cursor?
    /// The terminal's current 256-color palette, with OSC overrides applied.
    public var palette: [TerminalColor]
    public var foreground: TerminalColor
    public var background: TerminalColor

    public struct Cursor: Equatable, Sendable {
        public var row: Int
        public var column: Int
        public var visible: Bool

        public init(row: Int, column: Int, visible: Bool) {
            self.row = row
            self.column = column
            self.visible = visible
        }
    }

    public init(
        runs: [TerminalStyledRun],
        cursor: Cursor?,
        palette: [TerminalColor],
        foreground: TerminalColor,
        background: TerminalColor
    ) {
        self.runs = runs
        self.cursor = cursor
        self.palette = palette
        self.foreground = foreground
        self.background = background
    }

    /// The screen's words, for a reader or a test that does not care how it
    /// is painted.
    public var text: String { runs.map(\.text).joined() }

    /// The color a cell draws with, after the default, the palette and an
    /// inverse cell are all resolved.
    public func foregroundColor(for style: TerminalCellStyle) -> TerminalColor {
        let base = resolve(style.foreground, fallback: foreground)
        let backgroundBase = style.background == .default ? nil : resolve(style.background, fallback: background)
        if style.inverse { return backgroundBase ?? background }
        return base
    }

    /// The fill behind a cell, or nil for the terminal's own background.
    public func backgroundColor(for style: TerminalCellStyle) -> TerminalColor? {
        let own = style.background == .default ? nil : resolve(style.background, fallback: background)
        if style.inverse { return resolve(style.foreground, fallback: foreground) }
        return own
    }

    private func resolve(_ spec: TerminalColorSpec, fallback: TerminalColor) -> TerminalColor {
        switch spec {
        case .default: return fallback
        case .rgb(let color): return color
        case .palette(let index):
            return palette.indices.contains(index) ? palette[index] : fallback
        }
    }

    /// Where the cursor stands in `text`, the screen's own text: the UTF-16
    /// index it sits at and how many spaces must be inserted there first —
    /// the trailing spaces the formatter trimmed from its line. Nil when the
    /// cursor is hidden.
    ///
    /// The index is in characters, not cells, so a line of double-width
    /// characters (CJK, emoji) puts the block early; the cell size is the
    /// font's business, not this text's. A cursor below the last line with
    /// text (its blank rows are trimmed too) stands at the text's end.
    public func cursorPlacement(in text: String) -> CursorPlacement? {
        guard let cursor, cursor.visible, cursor.row >= 0, cursor.column >= 0 else { return nil }
        let string = text as NSString
        var start = 0
        for _ in 0..<cursor.row {
            guard start < string.length else { return CursorPlacement(index: string.length, spaces: 0) }
            let line = string.lineRange(for: NSRange(location: start, length: 0))
            guard line.length > 0 else { return nil }
            start = NSMaxRange(line)
        }
        var end = start
        while end < string.length, string.character(at: end) != 10, string.character(at: end) != 13 { end += 1 }
        let column = cursor.column
        let lineLength = end - start
        if column < lineLength { return CursorPlacement(index: start + column, spaces: 0) }
        return CursorPlacement(index: end, spaces: column - lineLength)
    }

    /// A cursor's place in the text: `index` is where its block goes, after
    /// `spaces` inserted spaces bring the line out to its column.
    public struct CursorPlacement: Equatable, Sendable {
        public var index: Int
        public var spaces: Int

        public init(index: Int, spaces: Int) {
            self.index = index
            self.spaces = spaces
        }
    }
}

// MARK: - SGR parsing

/// Turns the VT formatter's output back into styled runs.
///
/// The formatter is our own producer, so the stream is a narrow one: the
/// screen's text with SGR sequences where the style changes. Other escapes
/// (a cursor position, an OSC title, a hyperlink) are skipped rather than
/// shown — the engine reads the cursor from the terminal, not the stream.
enum StyledTextParser {
    static func parse(_ bytes: [UInt8]) -> [TerminalStyledRun] {
        var runs: [TerminalStyledRun] = []
        var style = TerminalCellStyle()
        var text = [UInt8]()
        var index = 0

        func flush() {
            guard !text.isEmpty else { return }
            let string = String(decoding: text, as: UTF8.self)
            text.removeAll(keepingCapacity: true)
            guard !string.isEmpty else { return }
            if var last = runs.last, last.style == style {
                last.text += string
                runs[runs.count - 1] = last
            } else {
                runs.append(TerminalStyledRun(text: string, style: style))
            }
        }

        while index < bytes.count {
            let byte = bytes[index]
            guard byte == 0x1B else {
                text.append(byte)
                index += 1
                continue
            }
            flush()
            index += 1
            guard index < bytes.count else { break }
            switch bytes[index] {
            case UInt8(ascii: "["):
                index += 1
                let start = index
                while index < bytes.count, (0x30...0x3F).contains(bytes[index]) { index += 1 }
                let parameterEnd = index
                while index < bytes.count, (0x20...0x2F).contains(bytes[index]) { index += 1 }
                guard index < bytes.count else { break }
                let final = bytes[index]
                index += 1
                if final == UInt8(ascii: "m") {
                    let parameters = String(decoding: bytes[start..<parameterEnd], as: UTF8.self)
                    style = SGR.apply(parameters, to: style)
                }
            case UInt8(ascii: "]"):
                // OSC … BEL, or OSC … ESC \.
                index += 1
                while index < bytes.count, bytes[index] != 0x07, bytes[index] != 0x1B { index += 1 }
                if index < bytes.count, bytes[index] == 0x1B { index += 1 }
                index += 1
            default:
                index += 1
            }
        }
        flush()
        return runs
    }
}

/// SGR parameters to a style, one parameter group at a time. Colon and
/// semicolon spellings of the same sequence are both taken: the formatter
/// writes the plain one, and programs inside may use either.
enum SGR {
    static func apply(_ parameters: String, to style: TerminalCellStyle) -> TerminalCellStyle {
        var style = style
        let parts = parameters.isEmpty
            ? ["0"]
            : parameters.split(separator: ";", omittingEmptySubsequences: false).map(String.init)
        var index = 0
        while index < parts.count {
            let token = parts[index]
            // A colon-spelled group (38:5:1) arrives as one part.
            let group = token.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
            let code = Int(group.first ?? "") ?? 0
            index += 1
            switch code {
            case 0: style = TerminalCellStyle()
            case 1: style.bold = true
            case 2: style.faint = true
            case 3: style.italic = true
            case 4, 21: style.underline = true
            case 7: style.inverse = true
            case 8: style.invisible = true
            case 9: style.strikethrough = true
            case 22: style.bold = false; style.faint = false
            case 23: style.italic = false
            case 24: style.underline = false
            case 27: style.inverse = false
            case 28: style.invisible = false
            case 29: style.strikethrough = false
            case 30...37: style.foreground = .palette(code - 30)
            case 39: style.foreground = .default
            case 40...47: style.background = .palette(code - 40)
            case 49: style.background = .default
            case 90...97: style.foreground = .palette(code - 90 + 8)
            case 100...107: style.background = .palette(code - 100 + 8)
            case 38, 48, 58:
                // Extended color: the rest of this group, or the following
                // parts when the plain spelling used semicolons. 58 is the
                // underline's color — not drawn here, but its arguments must
                // be consumed, or `2` would read as faint and `5` as blink.
                var arguments = Array(group.dropFirst())
                if arguments.isEmpty {
                    while index < parts.count {
                        arguments.append(parts[index])
                        index += 1
                        if extendedColorComplete(arguments) { break }
                    }
                }
                guard let color = extendedColor(arguments) else { continue }
                if code == 38 { style.foreground = color }
                else if code == 48 { style.background = color }
            default:
                continue
            }
        }
        return style
    }

    private static func extendedColorComplete(_ arguments: [String]) -> Bool {
        guard let kind = arguments.first else { return true }
        switch kind {
        case "5": return arguments.count >= 2
        case "2":
            // 2;r;g;b — or 2;;r;g;b with an empty colorspace id.
            let rest = arguments.dropFirst()
            let space = rest.first?.isEmpty == true
            return rest.count >= (space ? 4 : 3)
        default: return true
        }
    }

    private static func extendedColor(_ arguments: [String]) -> TerminalColorSpec? {
        guard let kind = arguments.first else { return nil }
        switch kind {
        case "5":
            guard arguments.count >= 2, let index = Int(arguments[1]) else { return nil }
            return .palette(index)
        case "2":
            let values = arguments.dropFirst().filter { !$0.isEmpty }.compactMap(Int.init)
            guard values.count >= 3 else { return nil }
            return .rgb(TerminalColor(
                red: UInt8(clamping: values[0]),
                green: UInt8(clamping: values[1]),
                blue: UInt8(clamping: values[2])
            ))
        default:
            return nil
        }
    }
}
#endif
