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
}
#endif
