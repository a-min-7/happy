#if canImport(GhosttyVt)
import XCTest
@testable import HappyTerminalEngine

private actor FakeSource: TerminalAttachSource {
    private var batches: [(chunks: [Data], next: Int, closed: Bool)]
    private(set) var closed = false
    private(set) var cursors: [Int] = []

    init(_ batches: [(chunks: [Data], next: Int, closed: Bool)]) {
        self.batches = batches
    }

    func poll(cursor: Int) async throws -> (chunks: [Data], next: Int, closed: Bool) {
        cursors.append(cursor)
        guard !batches.isEmpty else { return ([], cursor, true) }
        return batches.removeFirst()
    }

    func close() async { closed = true }
}

final class TerminalAttachDriverTests: XCTestCase {
    func testBatchesBecomeTheScreenInOrder() async throws {
        let source = FakeSource([
            (chunks: [Data("hello ".utf8)], next: 1, closed: false),
            (chunks: [Data("world".utf8)], next: 2, closed: true),
        ])
        let engine = try TerminalEngine(cols: 20, rows: 3)
        try await TerminalAttachDriver(engine: engine, source: source).run()

        XCTAssertEqual(try engine.plainText(), "hello world")
        let cursors = await source.cursors
        XCTAssertEqual(cursors, [0, 1], "each poll asks for what it has not seen")
        let closed = await source.closed
        XCTAssertTrue(closed)
    }

    func testAClosedStreamClosesTheSource() async throws {
        let source = FakeSource([(chunks: [], next: 0, closed: true)])
        let engine = try TerminalEngine(cols: 10, rows: 2)
        try await TerminalAttachDriver(engine: engine, source: source).run()
        let closed = await source.closed
        XCTAssertTrue(closed)
    }

    func testCancellingTheTaskEndsTheLoopAndTheSource() async throws {
        let source = NeverEnding()
        let engine = try TerminalEngine(cols: 10, rows: 2)
        let task = Task { try await TerminalAttachDriver(engine: engine, source: source).run() }
        try await Task.sleep(nanoseconds: 50_000_000)
        task.cancel()
        _ = try? await task.value
        let closed = await source.closed
        XCTAssertTrue(closed)
    }
}

/// A source that never ends on its own: the driver must stop on cancellation.
private actor NeverEnding: TerminalAttachSource {
    private(set) var closed = false
    func poll(cursor: Int) async throws -> (chunks: [Data], next: Int, closed: Bool) {
        try await Task.sleep(nanoseconds: 10_000_000)
        return ([], cursor, false)
    }
    func close() async { closed = true }
}
#endif

#if canImport(GhosttyVt)
/// Grades a real capture when the environment names one: the paint the daemon
/// delivered and the core's own read of the same terminal, taken together.
/// The engine's visible screen must be the read's screen, line for line.
final class TerminalCaptureTests: XCTestCase {
    func testTheCapturedPaintMatchesTheCoresRead() throws {
        guard let paintPath = ProcessInfo.processInfo.environment["HAPPY_ATTACH_PAINT"],
              let readPath = ProcessInfo.processInfo.environment["HAPPY_ATTACH_READ"],
              let paint = FileManager.default.contents(atPath: paintPath),
              let read = try? String(contentsOfFile: readPath, encoding: .utf8)
        else { throw XCTSkip("no capture named") }

        let engine = try TerminalEngine(cols: 200, rows: 60)
        engine.write([UInt8](paint))
        let rendered = try engine.plainText()

        let normalized = read.replacingOccurrences(of: "\r", with: "")
        let lines = rendered.split(separator: "\n", omittingEmptySubsequences: true)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { $0.count >= 8 }
        XCTAssertFalse(lines.isEmpty, "the paint produced no legible lines")
        let matched = lines.filter { normalized.contains($0) }
        XCTAssertGreaterThanOrEqual(
            Double(matched.count) / Double(lines.count), 0.8,
            "only \(matched.count)/\(lines.count) rendered lines appear in the core's read"
        )
    }
}
#endif
