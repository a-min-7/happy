import Foundation
import HappyWire

/// One poll of the daemon's attach: the core's bytes after a cursor, the
/// cursor for the next poll, and whether the stream has ended.
public struct MachineAttachPoll: Equatable, Sendable {
    public struct Chunk: Equatable, Sendable {
        public var seq: Int
        public var data: Data

        public init(seq: Int, data: Data) {
            self.seq = seq
            self.data = data
        }
    }

    public var chunks: [Chunk]
    public var next: Int
    public var closed: Bool

    public init(chunks: [Chunk], next: Int, closed: Bool) {
        self.chunks = chunks
        self.next = next
        self.closed = closed
    }

    /// From the daemon's answer. A chunk that is not base64 is dropped: the
    /// bytes are the terminal, and half a chunk is a corrupted screen.
    public static func decode(_ value: JSONValue) -> MachineAttachPoll {
        let chunks = (value["chunks"]?.arrayValue ?? []).compactMap { entry -> Chunk? in
            guard let seq = entry["seq"]?.numberValue, seq.isFinite, seq >= 0, seq < 9_007_199_254_740_992,
                  let text = entry["data"]?.stringValue, let data = Data(base64Encoded: text)
            else { return nil }
            return Chunk(seq: Int(seq), data: data)
        }
        let next = value["next"]?.numberValue
        return MachineAttachPoll(
            chunks: chunks,
            next: next.map { $0.isFinite && $0 >= 0 && $0 < 9_007_199_254_740_992 ? Int($0) : 0 } ?? 0,
            closed: value["closed"]?.boolValue ?? false
        )
    }
}
