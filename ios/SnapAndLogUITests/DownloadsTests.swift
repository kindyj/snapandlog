import XCTest

/// Settings' "Your data" card (`DownloadsCard`, C9 of #31), on the real server's answers and files kept in
/// Fixtures/download-answers (printed on 2026-12-22, for an account with one meal and its photo). The share
/// sheet is the system's: the tests see it open and close it, and only a phone shows what it does.
final class DownloadsTests: ScreenshotTestCase {
    private let answers = "download-answers"
    private let token = "a-made-up-token-for-the-ui-tests"

    /// The page's card between the email address and Sign out. A download goes on while Today is shown, no
    /// second can be started, and its file waits in the card; made again with Settings shown, the share
    /// sheet opens by itself.
    @MainActor
    func testMyDataIsDownloadedAndHandedToTheShareSheet() throws {
        let server = try signedIn()
        let hold = StubHold()
        let whole = try StubAnswer.fixture("GET api_export.json", scenario: answers)
        server.answer("GET", "/api/export", whole.held(by: hold), whole)
        let app = openSettings(server)

        let data = app.buttons["Download my data"]
        let photos = app.buttons["Download my photos"]
        let signOut = app.buttons["Sign out"]
        reach(signOut, app)
        pause(1)
        snap("settings-downloads")
        XCTAssertTrue(app.staticTexts["Your data"].exists)
        XCTAssertTrue(app.staticTexts["A file of your meals and foods, weigh-ins, goal settings, saved barcodes and AI use."].exists)
        XCTAssertTrue(app.staticTexts["A ZIP file with each meal photo as a picture. It can be big, so use Wi-Fi."].exists)
        XCTAssertLessThan(app.staticTexts["email-status"].frame.minY, data.frame.minY, "the card is not under the email address")
        XCTAssertLessThan(photos.frame.minY, signOut.frame.minY, "the card is not above Sign out")

        reach(data, app)
        data.tap()
        let underWay = app.staticTexts["Downloading your data…"].waitForExistence(timeout: 10)
        snap("settings-downloads-under-way")
        XCTAssertTrue(underWay, "the download under way is not shown")
        XCTAssertFalse(data.isEnabled, "a second download can be started")
        XCTAssertFalse(photos.isEnabled, "a second download can be started")
        let request = try XCTUnwrap(server.waitForRequest("GET", "/api/export"))
        XCTAssertEqual(request.header("Authorization"), "Bearer \(token)")
        XCTAssertNotNil(request.header("Snaplog-App-Version"))

        // Today meanwhile: the answer comes, and no share sheet opens over it.
        app.tabBars.buttons["Today"].tap()
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 10))
        hold.release()
        XCTAssertTrue(waitFor { server.answered.contains { $0.target == "/api/export" } }, "the download was not answered")
        pause(2)
        XCTAssertFalse(shareSheet(app).exists, "the share sheet opened over Today")

        app.tabBars.buttons["Settings"].tap()
        let save = app.buttons["Save or share your data file"]
        reach(save, app)
        snap("settings-downloads-ready")
        XCTAssertTrue(data.isEnabled)
        save.tap()
        let opened = shareSheetOpens(app)
        snap("settings-downloads-share-data")
        XCTAssertTrue(opened, "the share sheet did not open: \(app.debugDescription)")
        closeShareSheet(app)

        // Closed with nothing saved: the file is still offered. Made again, the sheet opens by itself.
        XCTAssertTrue(save.exists, "a file not saved is gone")
        reach(data, app)
        data.tap()
        XCTAssertTrue(shareSheetOpens(app), "the share sheet did not open by itself")
        XCTAssertEqual(server.requests("GET", "/api/export").count, 2)
        closeShareSheet(app)
    }

    /// The photos: each refusal in the page's words, and one cut off, which is never offered.
    @MainActor
    func testEachRefusalOfThePhotos() throws {
        let server = try signedIn()
        let route = "/api/export/photos"
        let whole = try StubAnswer.fixture("GET api_export_photos.json", scenario: answers)
        var cut = whole
        cut.body = whole.body.dropLast(200)
        let app = openSettings(server)
        let photos = app.buttons["Download my photos"]
        reach(photos, app)

        server.answer("GET", route, try .fixture("photos-used-up.json", scenario: answers))
        photos.tap()
        let usedUp = app.staticTexts.matching(NSPredicate(
            format: "label BEGINSWITH %@ AND label ENDSWITH %@",
            "You have used today's photo downloads. You can download them again after ", ". Your data download is not limited."
        )).firstMatch
        let capped = usedUp.waitForExistence(timeout: 10)
        reach(photos, app)
        snap("settings-downloads-photos-used-up")
        XCTAssertTrue(capped, "the day's cap was not said")

        let refusals: [(answer: StubAnswer, words: String, name: String)] = [
            (try .fixture("photos-busy.json", scenario: answers), "Your photos are already being prepared. Wait for that download to finish.", "busy"),
            (try .fixture("photos-too-many.json", scenario: answers), "There are too many photos for one download.", "too-many"),
            (try .fixture("photos-unreachable.json", scenario: answers), "Your photos could not be fetched just now. Please try again in a few minutes.", "unreachable"),
            (.json(#"{"error":"Something went wrong on the server."}"#, status: 500), "Something went wrong on the server. Try again.", "failed"),
            (cut, "The download was cut off before it finished, so nothing was kept. It still counts as one of today's 3 photo downloads. Try again.", "cut-off"),
        ]
        for (answer, words, name) in refusals {
            server.answer("GET", route, answer)
            reach(photos, app)
            photos.tap()
            // A predicate, as XCTest refuses to look up a text over 128 characters by itself.
            let said = app.staticTexts.matching(NSPredicate(format: "label == %@", words)).firstMatch.waitForExistence(timeout: 10)
            // The others look the same but for the words, and a picture takes seconds on a slow runner.
            if name == "cut-off" { snap("settings-downloads-photos-cut-off") }
            XCTAssertTrue(said, "not said: \(words)")
            XCTAssertFalse(usedUp.exists, "the refusal before is still said")
            XCTAssertFalse(app.buttons["Save or share your photos file"].exists, "a file is offered after: \(words)")
            XCTAssertFalse(shareSheet(app).exists)
        }
    }

    /// The photos stopped, downloaded and handed to the share sheet, and asked for with no server.
    @MainActor
    func testThePhotosStoppedThenDownloaded() throws {
        let server = try signedIn()
        let route = "/api/export/photos"
        let whole = try StubAnswer.fixture("GET api_export_photos.json", scenario: answers)
        let app = openSettings(server)
        let photos = app.buttons["Download my photos"]

        // Stopped: nothing said, nothing kept, and it can be started again.
        let hold = StubHold()
        server.answer("GET", route, whole.held(by: hold))
        reach(photos, app)
        photos.tap()
        let stop = app.buttons["Stop the download"]
        XCTAssertTrue(stop.waitForExistence(timeout: 10), "no way to stop the download")
        reach(stop, app)
        snap("settings-downloads-photos-under-way")
        XCTAssertTrue(app.staticTexts["If you stop it, or it is cut off, it still counts as one of today's 3 photo downloads."].exists)
        stop.tap()
        XCTAssertTrue(stop.waitForNonExistence(timeout: 5), "the download was not stopped")
        XCTAssertTrue(photos.isEnabled)
        XCTAssertFalse(app.staticTexts["No connection to the server."].exists, "stopping it was said to be a failure")
        hold.release()
        pause(1)
        XCTAssertFalse(app.buttons["Save or share your photos file"].exists, "a stopped download left a file")

        server.answer("GET", route, whole)
        reach(photos, app)
        photos.tap()
        let opened = shareSheetOpens(app)
        snap("settings-downloads-share-photos")
        XCTAssertTrue(opened, "the share sheet did not open")
        closeShareSheet(app)

        // No server: the page's words, and the file from before is still offered.
        server.stop()
        reach(photos, app)
        photos.tap()
        let offline = app.staticTexts["No connection to the server."].waitForExistence(timeout: 15)
        snap("settings-downloads-no-connection")
        XCTAssertTrue(offline, "no connection was not said")
        XCTAssertTrue(app.buttons["Save or share your photos file"].exists)
    }

    /// The photos arrive while the data file's share sheet is open: that sheet stays, and both files are
    /// offered in the card after it.
    @MainActor
    func testAFileThatArrivesLeavesTheOpenShareSheetAlone() throws {
        let server = try signedIn()
        let hold = StubHold()
        let route = "/api/export/photos"
        server.answer("GET", "/api/export", try .fixture("GET api_export.json", scenario: answers))
        server.answer("GET", route, try .fixture("GET api_export_photos.json", scenario: answers).held(by: hold))
        let app = openSettings(server)
        let data = app.buttons["Download my data"]
        reach(data, app)
        data.tap()
        XCTAssertTrue(shareSheetOpens(app), "the share sheet did not open by itself")
        closeShareSheet(app)

        let photos = app.buttons["Download my photos"]
        reach(photos, app)
        photos.tap()
        XCTAssertNotNil(server.waitForRequest("GET", route))
        let saveData = app.buttons["Save or share your data file"]
        reach(saveData, app)
        saveData.tap()
        XCTAssertTrue(shareSheetOpens(app), "the share sheet did not open")
        XCTAssertTrue(names("snapandlog-export", app).waitForExistence(timeout: 5), "the sheet does not name its file: \(app.debugDescription)")

        hold.release()
        XCTAssertTrue(waitFor { server.answered.contains { $0.target == route } }, "the photos were not answered")
        pause(3)
        snap("settings-downloads-second-file")
        XCTAssertFalse(names("snapandlog-photos", app).exists, "the photos' share sheet replaced the open one")
        XCTAssertTrue(names("snapandlog-export", app).exists, "the open share sheet is gone")
        closeShareSheet(app)
        XCTAssertTrue(saveData.exists, "the data file is no longer offered")
        XCTAssertTrue(app.buttons["Save or share your photos file"].exists, "the photos file is not offered")
    }

    /// The data's one refusal of its own.
    @MainActor
    func testMyDataAlreadyBeingPrepared() throws {
        let server = try signedIn()
        server.answer("GET", "/api/export", try .fixture("data-busy.json", scenario: answers))
        let app = openSettings(server)
        let data = app.buttons["Download my data"]
        reach(data, app)
        data.tap()
        let said = app.staticTexts["Your data is already being prepared. Wait for that download to finish."].waitForExistence(timeout: 10)
        snap("settings-downloads-data-busy")
        XCTAssertTrue(said, "the refusal was not said")
        XCTAssertFalse(app.buttons["Save or share your data file"].exists)
    }

    // MARK: Helpers

    @MainActor
    private func signedIn() throws -> StubServer {
        let server = try startServer(answers, "settings-answers")
        server.answer("GET", "/api/me", try .fixture("me-sam.json", scenario: "settings-answers"))
        server.answer("GET", "/api/days/\(TodayTests.day(0))", try .fixture("day-empty.json", scenario: "today-answers"))
        return server
    }

    @MainActor
    private func openSettings(_ server: StubServer) -> XCUIApplication {
        let app = launchApp(server, token: token)
        XCTAssertTrue(app.staticTexts["Nothing logged for this day."].waitForExistence(timeout: 30))
        app.tabBars.buttons["Settings"].tap()
        return app
    }

    /// The system's share sheet, by the identifier of its list or its "Save to Files".
    @MainActor
    private func shareSheet(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == 'ActivityListView' OR label == 'Save to Files'")).firstMatch
    }

    /// What shows a file's name, which the share sheet does at its top.
    @MainActor
    private func names(_ file: String, _ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", file)).firstMatch
    }

    /// Whether the sheet comes up. It is there before it is drawn, and its close button after.
    @MainActor
    private func shareSheetOpens(_ app: XCUIApplication) -> Bool {
        guard shareSheet(app).waitForExistence(timeout: 15), closeButton(app).waitForExistence(timeout: 15) else { return false }
        pause(1)
        return true
    }

    @MainActor
    private func closeButton(_ app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "identifier == 'header.closeButton' OR label == 'Close'")).firstMatch
    }

    @MainActor
    private func closeShareSheet(_ app: XCUIApplication) {
        closeButton(app).tap()
        XCTAssertTrue(shareSheet(app).waitForNonExistence(timeout: 10), "the share sheet did not close")
    }
}
