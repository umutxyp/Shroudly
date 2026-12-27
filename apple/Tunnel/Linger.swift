import Foundation

/*
 * The app is done sending on a connection through the user's own server, and
 * what the server still sends is waited for: as long as something comes, and
 * this long after the last of it (Android: Linger.kt; computers:
 * electron/shadowsocks.js, vless.js). A server gone without a word (the phone
 * went from Wi-Fi to mobile data) never closes anything, and its connection
 * stayed until protection ended.
 */
enum Linger {
    static let quietSeconds = 60.0

    /* On the connection's own queue. last: when the server was heard last;
     * over: the connection has ended by itself; end: ends it. */
    static func watch(on queue: DispatchQueue, quiet: Double = quietSeconds, last: @escaping () -> DispatchTime,
                      over: @escaping () -> Bool, end: @escaping () -> Void) {
        // From now on, however long ago the server spoke last.
        let from = DispatchTime.now()
        func look() {
            if over() { return }
            let at = max(from, last()) + quiet
            if at <= .now() { end() } else { queue.asyncAfter(deadline: at) { look() } }
        }
        look()
    }
}
