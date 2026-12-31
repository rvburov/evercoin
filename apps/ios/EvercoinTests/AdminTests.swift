import Foundation
import XCTest
@testable import EvercoinDomain

// Администратор: «Доступ» и расход помощника, как AdminTest в Android
final class AdminTests: XCTestCase {
    private let olga = Invitation(id: 5, name: "Olga", login: "olga", until: "2027-01-05")

    // Запросы проверяет AdminTest в Android; здесь — разбор ответа /admin/people
    func testPeopleFromTheServer() {
        let member = teammate(["id": 2, "login": "maria", "name": "Maria", "role": "member", "status": "blocked",
                               "createdAt": "2026-11-20T10:00:00.000Z"])
        XCTAssertEqual(member, Teammate(id: 2, name: "Maria", login: "maria", blocked: true, since: "2026-11-20"))
        XCTAssertTrue(teammate(["id": 1, "login": "owner", "name": "Owner", "role": "admin", "status": "active",
                                "createdAt": "2026-11-01T10:00:00.000Z"]).admin)
        let invite = invitation(["id": 5, "login": "olga", "name": "Olga", "createdAt": "2026-12-29T10:00:00.000Z",
                                 "expiresAt": "2027-01-05T10:00:00.000Z"])
        XCTAssertEqual(invite, olga)
        // Логин занят и участником, и приглашением; свой прежний при правке — нет
        let people = People(members: [member], invites: [invite])
        XCTAssertTrue(people.taken("olga"))
        XCTAssertTrue(people.taken("maria"))
        XCTAssertFalse(people.taken("maria", except: "maria"))
        XCTAssertFalse(people.taken("nina"))
        XCTAssertEqual(centsOf(1_234_567), 123)
        XCTAssertEqual(centsOf(2_000_000), 200)
    }

    func testLoginsAndDollarsLikeTheWeb() {
        XCTAssertTrue(loginOk("maria.k"))
        XCTAssertTrue(loginOk("a_1"))
        XCTAssertFalse(loginOk("ma"))
        XCTAssertFalse(loginOk("Maria"))
        XCTAssertFalse(loginOk(".maria"))
        XCTAssertEqual(cleanName("  Maria   K "), "Maria K")
        XCTAssertEqual(usd(150, english: true), "$1.50")
        XCTAssertEqual(usd(200, english: true, short: true), "$2")
        XCTAssertEqual(usd(150, english: false), "1,50 $")
        XCTAssertEqual(usd(1000, english: false, short: true), "10 $")
    }
}
