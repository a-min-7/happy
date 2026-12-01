import Foundation
import HappyWire
import XCTest
@testable import HappyCore

/// What a machine's daemon publishes from its CCR gateway, as the app reads
/// it: the list as given, its providers as menu sections, and the default.
final class ModelCatalogueTests: XCTestCase {
    private func state(models: [JSONValue], defaultModel: JSONValue? = nil) -> JSONValue {
        var values: [String: JSONValue] = ["models": .array(models)]
        if let defaultModel { values["defaultModel"] = defaultModel }
        return .object(values)
    }

    func testEachModelBecomesAnOptionWithItsProvider() throws {
        let catalogue = try XCTUnwrap(ModelCatalogue.from(daemonState: state(models: [
            .object(["id": .string("wangfu/Qwen3.6-35B-A3B-oQ4-mtp"), "provider": .string("wangfu")]),
            .object(["id": .string("DeepSeek/deepseek-flash"), "provider": .string("DeepSeek")]),
        ], defaultModel: .string("wangfu/Qwen3.6-35B-A3B-oQ4-mtp"))))
        XCTAssertEqual(catalogue.models.map(\.key), ["wangfu/Qwen3.6-35B-A3B-oQ4-mtp", "DeepSeek/deepseek-flash"])
        XCTAssertEqual(catalogue.models.map(\.name), ["Qwen3.6-35B-A3B-oQ4-mtp", "deepseek-flash"])
        XCTAssertEqual(catalogue.models.map(\.providerId), ["wangfu", "DeepSeek"])
        XCTAssertEqual(catalogue.models.map(\.modelId), ["wangfu/Qwen3.6-35B-A3B-oQ4-mtp", "DeepSeek/deepseek-flash"])
        XCTAssertEqual(catalogue.defaultModel, "wangfu/Qwen3.6-35B-A3B-oQ4-mtp")
    }

    func testAProviderIsSplitFromTheIdWhenTheDaemonDoesNotSay() throws {
        let catalogue = try XCTUnwrap(ModelCatalogue.from(daemonState: state(models: [
            .object(["id": .string("solo")]),
        ])))
        XCTAssertEqual(catalogue.models.first?.providerId, "other")
        XCTAssertEqual(catalogue.models.first?.name, "solo")
    }

    func testOneEntryPerIdAndMalformedEntriesAreSkipped() throws {
        let catalogue = try XCTUnwrap(ModelCatalogue.from(daemonState: state(models: [
            .object(["id": .string("a/one")]),
            .object(["id": .string("a/one")]),
            .object([:]),
            .object(["id": .string("")]),
            .object(["id": .string("b/two")]),
        ])))
        XCTAssertEqual(catalogue.models.map(\.key), ["a/one", "b/two"])
    }

    func testNoModelsIsNoCatalogue() {
        XCTAssertNil(ModelCatalogue.from(daemonState: nil))
        XCTAssertNil(ModelCatalogue.from(daemonState: .object([:])))
        XCTAssertNil(ModelCatalogue.from(daemonState: state(models: [])))
        // An old daemon: daemonState without the field.
        XCTAssertNil(ModelCatalogue.from(daemonState: .object(["status": .string("running")])))
    }

    func testTheDefaultIsOptional() throws {
        let catalogue = try XCTUnwrap(ModelCatalogue.from(daemonState: state(models: [.object(["id": .string("a/one")])], defaultModel: .string(""))))
        XCTAssertNil(catalogue.defaultModel)
    }
}
