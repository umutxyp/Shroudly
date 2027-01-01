import XCTest

/* "DNS server" (Shared/CustomDns.swift): what is typed, read as Android and
 * the desktop read it, and each kind asked for real. */
final class CustomDnsTests: XCTestCase {
    func testParse() {
        XCTAssertEqual(CustomDns.parse("doh", "https://dns.google/dns-query").spec, DnsSpec(kind: "doh", host: "dns.google", port: 443, path: "/dns-query"))
        XCTAssertEqual(CustomDns.parse("doh", "dns.nextdns.io/abc123").spec?.path, "/abc123")
        XCTAssertEqual(CustomDns.parse("doh", "https://1.1.1.1").spec?.path, "/dns-query")
        XCTAssertEqual(CustomDns.parse("doh", "http://dns.google/dns-query").error, "url")
        XCTAssertEqual(CustomDns.parse("dot", "tls://dns.quad9.net").spec, DnsSpec(kind: "dot", host: "dns.quad9.net", port: 853))
        XCTAssertEqual(CustomDns.parse("tcp", "8.8.8.8:5353").spec?.port, 5353)
        XCTAssertEqual(CustomDns.parse("udp", "[2606:4700:4700::1111]:53").spec?.host, "2606:4700:4700::1111")
        XCTAssertEqual(CustomDns.parse("udp", "300.1.1.1").error, "host")
        XCTAssertEqual(CustomDns.parse("udp", "1.1.1.1:99999").error, "port")
        XCTAssertEqual(CustomDns.parse("tcp", "  ").error, "empty")
        XCTAssertEqual(CustomDns.parse("tcp", "https://x.example").error, "url")
    }

    /* These ask real servers, and the machine the tests run on is now and then
     * cut off for a few seconds: no answer in time is asked again, twice. Any
     * other error, and a wrong answer, fails at once. */
    private func ask(_ kind: String, _ text: String, engine: EngineHTTPS.Path? = nil) async throws -> [String] {
        for _ in 0..<2 {
            do { return try await askOnce(kind, text, engine: engine) } catch let e as URLError where e.code == .timedOut || e.code == .cannotFindHost {
                try await Task.sleep(nanoseconds: 3_000_000_000)
            }
        }
        return try await askOnce(kind, text, engine: engine)
    }

    private func askOnce(_ kind: String, _ text: String, engine: EngineHTTPS.Path?) async throws -> [String] {
        let spec = try XCTUnwrap(CustomDns.parse(kind, text).spec)
        let c = CustomDnsClient(spec, bootstrap: { name in
            // As the tunnel does: the server's own name through a resolver by address.
            let b = CustomDnsClient(DnsSpec(kind: "udp", host: "1.1.1.1", port: 53), bootstrap: { _ in nil })
            return Dns.addressesV4((try? await b.query(Dns.query(name, type: 1, id: 7))) ?? []).first
        }, engine: { engine })
        let a = try await c.query(Dns.query("example.com", type: 1, id: 4242))
        XCTAssertEqual(a[0], 0x10); XCTAssertEqual(a[1], 0x92, "under the query's id")
        return Dns.addressesV4(a)
    }

    func testEachKindAnswers() async throws {
        for (k, t) in [("doh", "https://dns.google/dns-query"), ("dot", "dns.quad9.net"), ("tcp", "8.8.8.8"), ("udp", "1.1.1.1")] {
            let got = try await ask(k, t)
            XCTAssertFalse(got.isEmpty, "\(k) \(t)")
        }
    }

    func testDohThroughTheEngine() async throws {
        let e = try TestEngine()
        defer { e.engine.stop() }
        let got = try await ask("doh", "https://cloudflare-dns.com/dns-query", engine: EngineHTTPS.Path(port: e.port, user: e.auth.user, pass: e.auth.pass))
        XCTAssertFalse(got.isEmpty)
    }

    /* A server on 127.0.0.1 that takes the question and then goes on sending
     * what `next` gives, every `gap`, until the other side closes. */
    private func dripping(every gap: TimeInterval, _ next: @escaping @Sendable ([UInt8]) -> [UInt8]) -> (port: Int, closed: XCTestExpectation) {
        let listener = socket(AF_INET, SOCK_STREAM, 0)
        var a = TestNet.sockaddrV4("127.0.0.1", 0)
        _ = withUnsafePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(listener, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        listen(listener, 4)
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        _ = withUnsafeMutablePointer(to: &a) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(listener, $0, &len) } }
        let closed = expectation(description: "the connection was closed")
        Thread.detachNewThread {
            let c = accept(listener, nil, nil)
            close(listener)
            guard c >= 0 else { return }
            var one: Int32 = 1
            setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
            let n = TestNet.recv(c, 2)
            let q = n.count == 2 ? TestNet.recv(c, Int(n[0]) << 8 | Int(n[1])) : []
            let until = Date().addingTimeInterval(20)
            while Date() < until {
                let d = next(q)
                if d.withUnsafeBufferPointer({ Darwin.send(c, $0.baseAddress, $0.count, 0) }) <= 0 { closed.fulfill(); break }
                Thread.sleep(forTimeInterval: gap)
            }
            close(c)
        }
        return (Int(UInt16(bigEndian: a.sin_port)), closed)
    }

    private func lookUp(_ port: Int) async -> (answered: Bool, took: TimeInterval) {
        let c = CustomDnsClient(DnsSpec(kind: "tcp", host: "127.0.0.1", port: port), bootstrap: { _ in nil })
        let began = Date()
        let a = try? await c.query(Dns.query("example.com", type: 1, id: 7))
        return (a != nil, Date().timeIntervalSince(began))
    }

    /* Each read has its time, and a byte now and then starts it again: such a
     * server held a question for as long as it liked. */
    func testAServerThatDripsHoldsNoQuestion() async {
        let s = dripping(every: 0.4) { _ in [0] }
        let r = await lookUp(s.port)
        XCTAssertFalse(r.answered)
        XCTAssertLessThan(r.took, CustomDns.timeout + 1.5, "the time is the whole question's, not each read's")
        await fulfillment(of: [s.closed], timeout: 5)
    }

    /* Answers to other questions are passed over, a few of them. */
    func testAnswersToOtherQuestionsEnd() async {
        let s = dripping(every: 0.05) { _ in
            let other = Dns.query("other.example", type: 1, id: 9)
            return [UInt8(other.count >> 8), UInt8(other.count & 0xff)] + other
        }
        let r = await lookUp(s.port)
        XCTAssertFalse(r.answered)
        XCTAssertLessThan(r.took, CustomDns.timeout - 0.5, "given up before the time runs out")
        await fulfillment(of: [s.closed], timeout: 5)
    }
}
