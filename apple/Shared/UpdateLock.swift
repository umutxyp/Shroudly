import Foundation

/*
 * A version that is no longer to be used (the remote settings' updateBelow,
 * the desktop's electron/remote-config.js): nothing in Shroudly works until
 * it has been updated. The window shows the update's box, which cannot be
 * closed (App/ContentView.swift, App/Popup.swift), and protection runs only
 * for `fetch` after this version was told so and after the box's button was
 * pressed: where the App Store is blocked, the update itself comes through
 * Shroudly. Otherwise the tunnel stops itself, and nothing starts it: not
 * the window, a widget, Control Center, a shortcut nor the system. That it
 * was on is kept: the new version starts with it.
 *
 * Not locked: a copy from the App Store unless the store of this user's own
 * country was seen to have that version (a country where Shroudly was taken
 * down has nothing to update to). TestFlight and GitHub always have it.
 *
 * The app decides (it reads the remote settings and asks the store,
 * StoreUpdateCheck.required) and leaves the answer in the app group for the
 * tunnel and the widgets. electron/update-lock.js and android/.../
 * UpdateLock.kt do the same.
 */
enum UpdateLock {
    static let fetch: TimeInterval = 15 * 60

    enum Key {
        static let needs = "lockNeeds"
        static let since = "lockFor"
        static let until = "lockUntil"
        static let wanted = "lockWanted"
        static let idle = "lockIdle"
        /* The words of the tunnel's notice (TorNotice.post): it has no strings of its own. */
        static let text = "lockText"
    }

    /* Said by a widget or a shortcut that may not start protection. */
    struct Needed: LocalizedError {
        let version: String
        var errorDescription: String? { tr("updateRequired", ["version": version]) }
    }

    // ── the rules, pure ───────────────────────────────────────────────────

    static func needs(mine: String, below: String?) -> String? {
        guard let below, !mine.isEmpty, RemoteConfig.cmpVersion(mine, below) < 0 else { return nil }
        return below
    }

    /* Whether this copy can get that version. store: the version the user's
     * own App Store was seen to have, nil for none or not known. */
    static func canGet(_ needs: String, source: StoreUpdate.Source, store: String?) -> Bool {
        guard source == .appStore else { return true }
        guard let store else { return false }
        return RemoteConfig.cmpVersion(store, needs) >= 0
    }

    /* Not more than `fetch`, whatever the clock was set to meanwhile. */
    static func mayRun(now: TimeInterval, until: TimeInterval) -> Bool {
        let left = until - now
        return left > 0 && left <= fetch
    }

    // ── this device ───────────────────────────────────────────────────────

    static var mine: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "" }

    /* The app's answer: the version needed, or nil. */
    static func set(_ version: String?, _ d: UserDefaults = AppGroup.defaults) {
        if d.string(forKey: Key.needs) != version { d.set(version, forKey: Key.needs) }
    }

    /* The version this copy needs at least, or nil: it may be used. Compared
     * again here, so what an older version left behind locks nothing. */
    static func locked(_ d: UserDefaults = AppGroup.defaults, mine: String = Self.mine) -> String? {
        needs(mine: mine, below: d.string(forKey: Key.needs))
    }

    /* Whether protection may run (or start) now. */
    static func mayRun(_ d: UserDefaults = AppGroup.defaults, mine: String = Self.mine, now: Date = Date()) -> Bool {
        guard let v = locked(d, mine: mine) else { return true }
        // Told for the first time: time to fetch the update.
        if d.string(forKey: Key.since) != v { pressed(d, mine: mine, now: now) }
        return mayRun(now: now.timeIntervalSince1970, until: d.double(forKey: Key.until))
    }

    /* The user pressed the button that fetches the update. */
    static func pressed(_ d: UserDefaults = AppGroup.defaults, mine: String = Self.mine, now: Date = Date()) {
        guard let v = locked(d, mine: mine) else { return }
        d.set(v, forKey: Key.since)
        d.set(now.timeIntervalSince1970 + fetch, forKey: Key.until)
    }

    /* The tunnel is up for the system's sake only (PacketTunnelProvider.idle):
     * nothing goes through it. */
    static var idle: Bool {
        get { AppGroup.defaults.bool(forKey: Key.idle) }
        set { if idle != newValue { AppGroup.defaults.set(newValue, forKey: Key.idle) } }
    }

    /* Protection was on when this version was stopped: the new one starts it. */
    static var wanted: Bool {
        get { AppGroup.defaults.bool(forKey: Key.wanted) }
        set { if wanted != newValue { AppGroup.defaults.set(newValue, forKey: Key.wanted) } }
    }
}
