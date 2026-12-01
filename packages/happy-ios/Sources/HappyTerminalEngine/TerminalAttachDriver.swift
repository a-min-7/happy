#if canImport(GhosttyVt)
import Foundation

/// One poll of an attach source: the bytes after a cursor and whether the
/// stream has ended. The app bridges the daemon's `terminal-attach-poll` to
/// this, so the engine never learns about the relay.
public protocol TerminalAttachSource: Sendable {
    /// The chunk bytes after `cursor`, waiting up to the daemon's own poll
    /// window, plus the cursor for the next call and whether the stream ended.
    func poll(cursor: Int) async throws -> (chunks: [Data], next: Int, closed: Bool)
    /// Ends the attach; called when the driver stops for any reason.
    func close() async
}

/// Drives a terminal attach into an engine: poll, write, advance the cursor,
/// until the stream closes or the task is cancelled — and always close the
/// source, so a screen that goes away never leaves the daemon holding a slot.
public final class TerminalAttachDriver: Sendable {
    public let engine: TerminalEngine
    private let source: any TerminalAttachSource
    /// Called after bytes were written, so a screen knows to redraw.
    private let onUpdate: (@Sendable () async -> Void)?

    public init(engine: TerminalEngine, source: any TerminalAttachSource, onUpdate: (@Sendable () async -> Void)? = nil) {
        self.engine = engine
        self.source = source
        self.onUpdate = onUpdate
    }

    /// Follows the stream to its end. Throws what the source throws; the
    /// source is closed either way.
    public func run() async throws {
        var cursor = 0
        do {
            while !Task.isCancelled {
                let batch = try await source.poll(cursor: cursor)
                for chunk in batch.chunks { engine.write([UInt8](chunk)) }
                if !batch.chunks.isEmpty { await onUpdate?() }
                cursor = batch.next
                if batch.closed { break }
            }
        } catch {
            await source.close()
            throw error
        }
        await source.close()
    }
}
#endif
