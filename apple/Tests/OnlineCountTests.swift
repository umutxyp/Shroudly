import XCTest

/* The live count (Shared/OnlineCount.swift, Tunnel/Pinger.swift): the
 * desktop's request to the byte, its pace, and the server's answer read. */
final class OnlineCountTests: XCTestCase {
    func testRequestIsTheDesktops() {
        let r = String(decoding: OnlineCount.request("/v1/ping", body: OnlineCount.body("abc"), version: "2.6.52", acceptLanguage: "tr"), as: UTF8.self)
        XCTAssertEqual(r, "POST /v1/ping HTTP/1.1\r\nHost: shroudly.codeshare.me\r\nConnection: keep-alive\r\nContent-Length: 12\r\n" +
            "content-type: application/json\r\nSec-Fetch-Site: none\r\nSec-Fetch-Mode: no-cors\r\nSec-Fetch-Dest: empty\r\n" +
            "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Shroudly/2.6.52 " +
            "Chrome/150.0.7871.250 Electron/43.8.1 Safari/537.36\r\nAccept-Encoding: gzip, deflate, br, zstd\r\nAccept-Language: tr\r\n\r\n" +
            "{\"id\":\"abc\"}")
    }

    func testElectronIsTheDesktops() throws {
        // apple/Tests → the repository's package.json
        let pkg = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("package.json")
        let text = try String(contentsOf: pkg, encoding: .utf8)
        XCTAssertTrue(text.contains("\"electron\": \"\(OnlineCount.electron)\""), "package.json moved to another Electron: update OnlineCount.electron and .chrome")
    }

    func testPace() {
        XCTAssertEqual(OnlineCount.nextDelay("{\"ok\":true,\"interval\":120}"), 120)
        XCTAssertEqual(OnlineCount.nextDelay("{\"ok\":true}"), 60)
        XCTAssertEqual(OnlineCount.nextDelay("{\"interval\":5}"), 30)
        XCTAssertEqual(OnlineCount.nextDelay("{\"interval\":99999}"), 900)
        XCTAssertNil(OnlineCount.nextDelay("<html>"))
        XCTAssertEqual(OnlineCount.online(in: "{\"online\": 1204,\"interval\":60}"), 1204)
        XCTAssertNil(OnlineCount.online(in: "{}"))
    }

    func testChromiumLocale() {
        XCTAssertEqual(OnlineCount.chromiumLocale(["tr-TR"]), "tr")
        XCTAssertEqual(OnlineCount.chromiumLocale(["en-AU"]), "en-GB")
        XCTAssertEqual(OnlineCount.chromiumLocale(["en"]), "en-US")
        XCTAssertEqual(OnlineCount.chromiumLocale(["zh-Hant-HK"]), "zh-TW")
        XCTAssertEqual(OnlineCount.chromiumLocale(["es-MX"]), "es-419")
        XCTAssertEqual(OnlineCount.chromiumLocale(["pt-PT"]), "pt-PT")
        XCTAssertEqual(OnlineCount.chromiumLocale(["ky-KG", "ru-RU"]), "ru", "a language Chromium lacks: the next one")
        XCTAssertEqual(OnlineCount.chromiumLocale(["xx"]), "en-US")
    }

    func testAnswerReadKeepAliveAndGzip() throws {
        let plain = Array("HTTP/1.1 200 OK\r\nContent-Length: 13\r\n\r\n{\"online\":42}".utf8)
        XCTAssertEqual(Pinger.response(plain, ended: false)?.text, "{\"online\":42}", "ends by its length, the stream stays open")
        XCTAssertNil(Pinger.response(Array(plain.dropLast(3)), ended: false), "not all there yet")

        let json = Data("{\"online\":7}".utf8)
        let raw = try (json as NSData).compressed(using: .zlib) as Data
        var gz = Data([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]) + raw
        gz += Data(repeating: 0, count: 8)   // CRC and size: not checked here
        let head = "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: \(gz.count)\r\n\r\n"
        XCTAssertEqual(Pinger.response(Array(head.utf8) + [UInt8](gz), ended: false)?.text, "{\"online\":7}")
        let br = Array("HTTP/1.1 200 OK\r\nContent-Encoding: br\r\nContent-Length: 2\r\n\r\nxx".utf8)
        XCTAssertNotNil(Pinger.response(br, ended: false))
        XCTAssertNil(Pinger.response(br, ended: false)?.text, "Brotli cannot be read here")
    }

    // The map (2.7.16): the country goes with the ping as the desktop sends it, nothing else.
    func testBodyWithCountry() {
        XCTAssertEqual(OnlineCount.body("abc", cc: "TR"), "{\"id\":\"abc\",\"cc\":\"TR\"}")
        XCTAssertEqual(OnlineCount.body("abc", cc: "tr"), "{\"id\":\"abc\"}")
        XCTAssertEqual(OnlineCount.body("abc", cc: "TUR"), "{\"id\":\"abc\"}")
        XCTAssertEqual(OnlineCount.body("abc", cc: nil), "{\"id\":\"abc\"}")
    }

    // The device's own city, only in the country the ping named, kept for the map.
    func testPlace() throws {
        let mine = "{\"online\":5,\"interval\":60,\"place\":{\"cc\":\"VN\",\"city\":\"Da Nang\",\"lat\":16.1,\"lon\":108.2}}"
        let p = try XCTUnwrap(OnlineCount.place(in: mine, cc: "VN"))
        XCTAssertEqual(p.city, "Da Nang"); XCTAssertEqual(p.lat, 16.1); XCTAssertEqual(p.lon, 108.2)
        XCTAssertNil(OnlineCount.place(in: mine, cc: "US"))
        XCTAssertNil(OnlineCount.place(in: mine, cc: nil))
        XCTAssertNil(OnlineCount.place(in: "{\"online\":5}", cc: "VN"))
        XCTAssertNil(OnlineCount.place(in: mine.replacingOccurrences(of: "16.1", with: "99"), cc: "VN"))
        let name = "OnlineCountTests.place"
        let d = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { d.removePersistentDomain(forName: name) }
        XCTAssertNil(OnlineCount.place(d))
        OnlineCount.keep(p, d)
        XCTAssertEqual(OnlineCount.place(d), p)
    }

    // The map's answer is larger than a ping's: read whole, a ping's stays small.
    func testMapAnswerIsReadWhole() throws {
        let cities = (0..<800).map { "{\"cc\":\"TR\",\"city\":\"City \($0)\",\"lat\":41.0,\"lon\":28.9,\"n\":\($0 + 1)}" }.joined(separator: ",")
        let json = Data("{\"countries\":{\"TR\":320400},\"cities\":[\(cities)]}".utf8)
        XCTAssertGreaterThan(json.count, OnlineCount.maxBody * 4)
        var gz = Data([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]) + (try (json as NSData).compressed(using: .zlib) as Data)
        gz += Data(repeating: 0, count: 8)
        XCTAssertEqual(Pinger.decode(gz, "gzip", max: OnlineCount.maxMap), json)
        XCTAssertNil(Pinger.decode(gz, "gzip"))
    }
}
