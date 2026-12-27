import XCTest

/* A version that must be updated before it can be used again (UpdateLock). */
final class UpdateLockTests: XCTestCase {
    private var d: UserDefaults!
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    override func setUp() {
        UserDefaults.standard.removePersistentDomain(forName: "update-lock-tests")
        d = UserDefaults(suiteName: "update-lock-tests")
    }
    override func tearDown() { UserDefaults.standard.removePersistentDomain(forName: "update-lock-tests") }

    func testOnlyAnOlderVersionIsLocked() {
        XCTAssertEqual(UpdateLock.needs(mine: "2.7.19", below: "2.7.20"), "2.7.20")
        XCTAssertNil(UpdateLock.needs(mine: "2.7.20", below: "2.7.20"))
        XCTAssertNil(UpdateLock.needs(mine: "2.10.0", below: "2.7.20"))
        XCTAssertNil(UpdateLock.needs(mine: "2.7.19", below: nil))
        XCTAssertNil(UpdateLock.needs(mine: "", below: "2.7.20"), "a version that is not known locks nothing")
    }

    func testTheKeyIsAPlainVersionOnly() {
        XCTAssertEqual(RemoteConfig.updateBelow(["updateBelow": "2.7.20"]), "2.7.20")
        for bad in [[:], ["updateBelow": 3], ["updateBelow": "2.7"], ["updateBelow": "2.7.20-x"], ["updateBelow": "2.7.20\n"], ["updateBelow": ["2.7.20"]]] as [[String: Any]] {
            XCTAssertNil(RemoteConfig.updateBelow(bad), "\(bad)")
        }
    }

    /* The App Store's copy only where its own store has that version: not
     * where Shroudly was taken down, nor while the version is in review. */
    func testNotWhereTheStoreHasNothingNewer() {
        XCTAssertTrue(UpdateLock.canGet("2.7.20", source: .appStore, store: "2.7.20"))
        XCTAssertTrue(UpdateLock.canGet("2.7.20", source: .appStore, store: "2.8.0"))
        XCTAssertFalse(UpdateLock.canGet("2.7.20", source: .appStore, store: "2.7.19"))
        XCTAssertFalse(UpdateLock.canGet("2.7.20", source: .appStore, store: nil))
        XCTAssertTrue(UpdateLock.canGet("2.7.20", source: .testing, store: nil))
        XCTAssertTrue(UpdateLock.canGet("2.7.20", source: .other, store: nil))
    }

    func testProtectionOnlyToFetchIt() {
        func may(_ after: TimeInterval) -> Bool { UpdateLock.mayRun(d, mine: "2.7.19", now: now.addingTimeInterval(after)) }
        XCTAssertTrue(may(0), "not locked")
        UpdateLock.set("2.7.20", d)
        XCTAssertEqual(UpdateLock.locked(d, mine: "2.7.19"), "2.7.20")
        XCTAssertTrue(may(0), "just told: time to fetch it")
        XCTAssertTrue(may(UpdateLock.fetch - 1))
        XCTAssertFalse(may(UpdateLock.fetch), "time is up")
        XCTAssertFalse(may(-86_400), "a clock set back gives no more time")
        UpdateLock.pressed(d, mine: "2.7.19", now: now.addingTimeInterval(5000))
        XCTAssertTrue(may(5001), "the button was pressed")
        XCTAssertFalse(may(5000 + UpdateLock.fetch))
        UpdateLock.set("2.7.21", d)
        XCTAssertTrue(may(9000), "another version: its own time")
    }

    func testTheNewVersionIsNotLockedByWhatTheOldOneLeft() {
        UpdateLock.set("2.7.20", d)
        XCTAssertNil(UpdateLock.locked(d, mine: "2.7.20"))
        XCTAssertTrue(UpdateLock.mayRun(d, mine: "2.7.20", now: now))
        UpdateLock.set(nil, d)
        XCTAssertNil(UpdateLock.locked(d, mine: "2.7.19"))
    }
}
