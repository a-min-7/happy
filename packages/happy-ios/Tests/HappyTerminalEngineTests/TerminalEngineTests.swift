#if canImport(GhosttyVt)
import XCTest
@testable import HappyTerminalEngine

/// The engine as the attach tier will use it: bytes in, the screen out.
final class TerminalEngineTests: XCTestCase {
    func testBytesBecomeTheScreen() throws {
        let engine = try TerminalEngine(cols: 20, rows: 4)
        engine.write(Array("hello\r\nworld".utf8))
        let text = try engine.plainText()
        XCTAssertEqual(text, "hello\nworld")
    }

    func testTheGridWrapsAtItsWidth() throws {
        let engine = try TerminalEngine(cols: 5, rows: 3)
        engine.write(Array("abcdef".utf8))
        XCTAssertEqual(try engine.plainText(), "abcde\nf")
    }

    func testANSIStylingAndCursorMovesApply() throws {
        let engine = try TerminalEngine(cols: 10, rows: 3)
        // Bold red text, then a carriage return and an overwrite.
        engine.write(Array("\u{1B}[1;31mred\u{1B}[0m\rxx".utf8))
        XCTAssertEqual(try engine.plainText(), "xxd")
    }

    func testAnEmptyStreamIsAnEmptyScreen() throws {
        let engine = try TerminalEngine(cols: 8, rows: 2)
        XCTAssertEqual(try engine.plainText(), "")
    }

    // MARK: Styled screen

    func testStyledRunsCarryTheColoursAndTraitsTheProgramAskedFor() throws {
        let engine = try TerminalEngine(cols: 24, rows: 3)
        engine.write(Array("\u{1B}[1;31mred\u{1B}[0m plain".utf8))
        let screen = try engine.styledScreen()
        XCTAssertEqual(screen.text, "red plain")
        let red = try XCTUnwrap(screen.runs.first)
        XCTAssertEqual(red.text, "red")
        XCTAssertEqual(red.style.foreground, .palette(1))
        XCTAssertTrue(red.style.bold)
        let plain = try XCTUnwrap(screen.runs.last)
        XCTAssertEqual(plain.text, " plain")
        XCTAssertEqual(plain.style.foreground, .default)
        XCTAssertFalse(plain.style.bold)
    }

    func testExtendedColoursInBothSpellings() throws {
        let engine = try TerminalEngine(cols: 16, rows: 3)
        engine.write(Array("\u{1B}[38;5;196mled\u{1B}[0m \u{1B}[38;2;1;2;3mrgb\u{1B}[0m".utf8))
        let styles = try engine.styledScreen().runs.map(\.style.foreground)
        XCTAssertEqual(styles, [.palette(196), .default, .rgb(TerminalColor(red: 1, green: 2, blue: 3))])
    }

    func testStylesThatMatterForDrawingAreRead() throws {
        let engine = try TerminalEngine(cols: 40, rows: 3)
        engine.write(Array("\u{1B}[2;3;4;9mfancy\u{1B}[0m".utf8))
        let style = try XCTUnwrap(try engine.styledScreen().runs.first?.style)
        XCTAssertTrue(style.faint)
        XCTAssertTrue(style.italic)
        XCTAssertTrue(style.underline)
        XCTAssertTrue(style.strikethrough)
    }

    func testTheStyledTextIsThePlainText() throws {
        let engine = try TerminalEngine(cols: 12, rows: 3)
        engine.write(Array("one \u{1B}[32mtwo\u{1B}[0m".utf8))
        XCTAssertEqual(try engine.styledScreen().text, try engine.plainText())
    }

    func testTheEmbedderThemeIsReadBackFromTheTerminal() throws {
        let foreground = TerminalColor(red: 234, green: 234, blue: 234)
        let background = TerminalColor(red: 29, green: 31, blue: 33)
        let engine = try TerminalEngine(cols: 8, rows: 2, foreground: foreground, background: background)
        let screen = try engine.styledScreen()
        XCTAssertEqual(screen.palette.count, 256)
        XCTAssertEqual(screen.foreground, foreground)
        XCTAssertEqual(screen.background, background)
        XCTAssertNotEqual(screen.palette[1], screen.palette[2])
    }

    func testTheCursorIsWhereTheProgramLeftIt() throws {
        let engine = try TerminalEngine(cols: 10, rows: 3)
        engine.write(Array("abc".utf8))
        let cursor = try XCTUnwrap(try engine.styledScreen().cursor)
        XCTAssertEqual(cursor.row, 0)
        XCTAssertEqual(cursor.column, 3)
        XCTAssertTrue(cursor.visible)
    }

    func testInverseSwapsTheResolvedColours() throws {
        let engine = try TerminalEngine(cols: 10, rows: 2)
        engine.write(Array("\u{1B}[7mhi\u{1B}[0m".utf8))
        let screen = try engine.styledScreen()
        let style = try XCTUnwrap(screen.runs.first?.style)
        XCTAssertEqual(screen.foregroundColor(for: style), screen.background)
        XCTAssertEqual(screen.backgroundColor(for: style), screen.foreground)
    }

    func testHyperlinksAreSkippedRatherThanShown() throws {
        let engine = try TerminalEngine(cols: 30, rows: 2)
        engine.write(Array("\u{1B}]8;;https://example.com\u{1B}\\link\u{1B}]8;;\u{1B}\\ after".utf8))
        XCTAssertEqual(try engine.styledScreen().text, "link after")
    }

    /// The formatter normalises colours; the parser is still tested on the
    /// colon-spelled form with an empty colourspace, should one arrive.
    func testTheParserReadsAnEmptyColorspaceTrueColour() {
        let style = SGR.apply("38:2::0:128:255", to: TerminalCellStyle())
        XCTAssertEqual(style.foreground, .rgb(TerminalColor(red: 0, green: 128, blue: 255)))
    }

    func testAParameterAfterAnExtendedColourStillApplies() throws {
        let engine = try TerminalEngine(cols: 10, rows: 2)
        engine.write(Array("\u{1B}[38;5;196;1mx".utf8))
        let style = try XCTUnwrap(try engine.styledScreen().runs.first?.style)
        XCTAssertEqual(style.foreground, .palette(196))
        XCTAssertTrue(style.bold)
    }

    func testTheCursorPlacementInTheText() throws {
        let first = try TerminalEngine(cols: 10, rows: 3)
        first.write(Array("abc".utf8))
        let atEnd = try XCTUnwrap(try first.styledScreen().cursorPlacement(in: try first.styledScreen().text))
        XCTAssertEqual(atEnd.index, 3)
        XCTAssertEqual(atEnd.spaces, 0)

        let second = try TerminalEngine(cols: 30, rows: 3)
        second.write(Array("ab\r\ncd".utf8))
        let below = try XCTUnwrap(try second.styledScreen().cursorPlacement(in: try second.styledScreen().text))
        XCTAssertEqual(below.index, 6)
        XCTAssertEqual(below.spaces, 0)

        second.write(Array("\u{1B}[1;2H".utf8))
        let screen = try second.styledScreen()
        let midLine = try XCTUnwrap(screen.cursorPlacement(in: screen.text))
        // A column past the trimmed end pads out to it.
        second.write(Array("\u{1B}[1;20H".utf8))
        let far = try XCTUnwrap(try second.styledScreen().cursorPlacement(in: try second.styledScreen().text))
        XCTAssertEqual(far.index, 2)
        XCTAssertEqual(far.spaces, 17)
        XCTAssertEqual(midLine.index, 1)
        XCTAssertEqual(midLine.spaces, 0)
    }
}
#endif
