import Foundation
import Network

/*
 * The relay end of a SOCKS5 UDP ASSOCIATE, for the tunnel's own clients
 * (ShadowsocksClient, VlessClient): a UDP port on 127.0.0.1 for the engine's
 * datagrams. Each one ([RSV RSV FRAG][address][port][payload]) goes to
 * onDatagram from its address on; fragments are not carried. toApp sends a
 * datagram back the same way. Only the first sender is taken (the engine,
 * whose control connection gave this session's user and password); the
 * relay lives as long as that connection does.
 */
final class SocksUdpRelay {
    private let queue: DispatchQueue
    private let onDatagram: ([UInt8]) -> Void
    private var listener: NWListener?
    private var app: NWConnection?
    private var over = false
    private var ended: () -> Void = {}

    init(queue: DispatchQueue, onDatagram: @escaping ([UInt8]) -> Void) {
        self.queue = queue
        self.onDatagram = onDatagram
    }

    /* Listens, answers the request on `control` with the port (or a general
     * failure), and ends with it; `ended` then. */
    func start(control c: NWConnection, ended: @escaping () -> Void) {
        self.ended = ended
        listen(c, tries: 3)
    }

    /* A machine under load (a busy test runner, a phone waking up) has
     * refused a fresh port on 127.0.0.1 for a moment, as ShadowsocksClient's
     * listener saw ("can't assign requested address"): the engine then had
     * no UDP through the server for the whole session. Tried again first. */
    private func listen(_ c: NWConnection, tries: Int) {
        let params = NWParameters.udp
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        guard let l = try? NWListener(using: params) else { again(c, tries); return }
        listener = l
        l.newConnectionHandler = { [weak self] d in self?.take(d) }
        l.stateUpdateHandler = { [weak self] state in
            guard let self, self.listener === l else { return }
            switch state {
            case .ready:
                guard let p = l.port?.rawValue, p > 0 else { l.cancel(); self.again(c, tries); return }
                c.send(content: Data([5, 0, 0, 1, 127, 0, 0, 1, UInt8(p >> 8), UInt8(p & 0xff)]), completion: .idempotent)
                self.watch(c)
            case .failed:
                l.cancel()
                self.again(c, tries)
            default:
                break
            }
        }
        l.start(queue: queue)
    }

    private func again(_ c: NWConnection, _ tries: Int) {
        listener = nil
        guard tries > 1, !over else { fail(c); return }
        queue.asyncAfter(deadline: .now() + 0.5) { [weak self] in
            guard let self, !self.over else { return }
            self.listen(c, tries: tries - 1)
        }
    }

    func toApp(_ m: [UInt8]) {
        queue.async { [weak self] in
            guard let self, !self.over, let a = self.app else { return }
            a.send(content: Data([0, 0, 0] + m), completion: .idempotent)
        }
    }

    func stop() {
        queue.async { [weak self] in
            guard let self, !self.over else { return }
            self.over = true
            self.listener?.cancel()
            self.app?.cancel()
            self.listener = nil
            self.app = nil
            self.ended()
        }
    }

    private func fail(_ c: NWConnection) {
        c.send(content: Data([5, 1, 0, 1, 0, 0, 0, 0, 0, 0]), completion: .contentProcessed { _ in c.cancel() })
        stop()
    }

    /* The control connection: nothing more is said on it; its end is the
     * association's. */
    private func watch(_ c: NWConnection) {
        // Held here: the association lives as long as this connection does.
        c.receive(minimumIncompleteLength: 1, maximumLength: 512) { _, _, complete, error in
            if complete || error != nil { c.cancel(); self.stop(); return }
            self.watch(c)
        }
    }

    private func take(_ d: NWConnection) {
        guard !over, app == nil else { d.cancel(); return }
        app = d
        d.start(queue: queue)
        receive(d)
    }

    private func receive(_ d: NWConnection) {
        d.receiveMessage { [weak self] data, _, _, error in
            guard let self, !self.over else { return }
            if let data, data.count >= 4 {
                let b = Array(data)
                if b[2] == 0 { self.onDatagram(Array(b[3...])) }
            }
            if error == nil { self.receive(d) }
        }
    }
}
