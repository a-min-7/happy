import Foundation
import HappyWire

/// The models a machine can be asked for, from its CCR gateway's catalogue,
/// as the daemon publishes them in `daemonState.models`.
///
/// The list belongs to the machine, not the account: each host runs its own
/// gateway. It is taken as the daemon lists it — a model whose backend is
/// down stays listed, and a spawn against it shows the gateway's error in
/// the chat — so nothing here filters, probes or reorders beyond the default.
public struct ModelCatalogue: Equatable, Sendable {
    /// One option per model: the key is the id the spawn sends, the name is
    /// what the picker shows, and the provider is its menu section.
    public var models: [ModeOption]
    /// What a new session starts on when the person picks nothing.
    public var defaultModel: String?

    public init(models: [ModeOption], defaultModel: String? = nil) {
        self.models = models
        self.defaultModel = defaultModel
    }

    /// From a machine record's decrypted `daemonState`; nil when the machine
    /// publishes none — an older daemon, or a host without a gateway.
    public static func from(daemonState: JSONValue?) -> ModelCatalogue? {
        var seen = Set<String>()
        let models = (daemonState?["models"]?.arrayValue ?? []).compactMap { entry -> ModeOption? in
            guard let id = entry["id"]?.stringValue, !id.isEmpty, seen.insert(id).inserted else { return nil }
            let named = entry["provider"]?.stringValue
            let provider = named?.isEmpty == false ? named! : provider(of: id)
            return ModeOption(key: id, name: shortName(id), modelId: id, providerId: provider, providerName: provider)
        }
        guard !models.isEmpty else { return nil }
        let fallback = daemonState?["defaultModel"]?.stringValue
        return ModelCatalogue(models: models, defaultModel: fallback?.isEmpty == false ? fallback : nil)
    }

    /// `wangfu/Qwen3.6-35B-A3B-oQ4-mtp` is `wangfu`'s.
    public static func provider(of id: String) -> String {
        guard let slash = id.firstIndex(of: "/"), slash > id.startIndex else { return "other" }
        return String(id[..<slash])
    }

    /// What the picker calls it: `Qwen3.6-35B-A3B-oQ4-mtp`, with the
    /// provider as its section title rather than repeated on every row.
    public static func shortName(_ id: String) -> String {
        guard let slash = id.firstIndex(of: "/"), slash < id.index(before: id.endIndex) else { return id }
        return String(id[id.index(after: slash)...])
    }
}
