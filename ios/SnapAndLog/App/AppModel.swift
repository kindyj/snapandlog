import Foundation
import Observation
import SnapLogCore

/// The app's state above every screen: whether this version is refused, whether anyone is signed in,
/// and who. It holds the client every screen uses (`api`), and it alone acts on the client's events
/// (`APIEvent`), whichever screen's request caused them. Screens read it from the environment
/// (`@Environment(AppModel.self)`). docs/ios.md, "The app's frame", has the rules for a new screen.
///
/// Marked `@MainActor` though the app's code is on the main actor by default, because SnapAndLogTests
/// compiles this file too (AppModelTests) and that target has no such default.
@MainActor
@Observable
final class AppModel {
    /// Which screen the root shows, unless "Update the app" is up (`updateNeeded`).
    nonisolated enum Phase: Equatable {
        /// At launch, with a token kept from before: GET /api/me says whether it still signs in.
        case checking
        /// That check got no answer, or an answer that says nothing about the sign-in (a 503, a
        /// Cloudflare page): the token is kept, and the person can try again.
        case checkFailed(message: String)
        case signedOut
        /// `user` is set.
        case signedIn
    }

    let api: APIClient
    /// The account's meal photos, fetched through `api` and kept in memory and on disk. The root gives it
    /// to every view (`\.photoLoader`); `forgetAccount()` empties it, unless told to keep it (`begin`).
    let photos: PhotoLoader
    /// Settings' "Download my data" and "Download my photos", held here so that one goes on while another
    /// tab is shown. `start()` and `forgetAccount()` remove their files.
    let downloads: AccountDownloads
    private(set) var phase: Phase = .checking
    /// The person signed in, as the server last said (`publicUser` in server/app.js).
    private(set) var user: User?
    /// The account has not agreed to the consent in force: "Before you go on" is up (`behindConsent`).
    var needsConsent: Bool { user?.needsConsent == true }
    /// Set by an `app_too_old` answer to any request: the root shows "Update the app" over everything.
    private(set) var updateNeeded = false
    /// The oldest version the server takes, when the answer said.
    private(set) var minAppVersion: String?
    /// What the sign-in screen says when a session ended while the app was being used.
    private(set) var signInNote: String?
    /// What the sign-in screen says once the account was deleted (`AccountDeletion.goodbye`), until the
    /// next account begins, as the website's notice after a deletion.
    private(set) var goodbye: String?
    /// What Today says once an account made with an email address begins: where the link went, or that
    /// it could not be sent (`PasswordSignUpForm.notice`), as the page's `state.notice` after its sign-up.
    /// Today takes it once (`takeStartNotice`).
    private(set) var startNotice: String?
    @ObservationIgnored private var started = false
    /// `refreshUser`'s requests, while any is out, and whether another must follow the one out.
    @ObservationIgnored private var refreshing: Task<Void, Never>?
    @ObservationIgnored private var refreshAgain = false

    /// `photoFolder` is where the photos are kept on disk; a test gives a folder of its own.
    init(api: APIClient, photoFolder: URL? = PhotoLoader.defaultFolder) {
        self.api = api
        photos = PhotoLoader(client: api, folder: photoFolder)
        downloads = AccountDownloads(api: api)
    }

    /// Run once, by the root: listens to the client's events, then checks a token kept from before.
    /// With none it sends nothing: the sign-in screen asks for /api/config itself.
    func start() async {
        guard !started else { return }
        started = true
        // A file downloaded in an earlier launch and never saved.
        downloads.clear()
        await api.onEvent { [weak self] event in
            await self?.handle(event)
        }
        await checkSignIn()
    }

    /// "Try again" after the check at launch failed.
    func checkAgain() async {
        phase = .checking
        await checkSignIn()
    }

    /// Signs in. Throws what the client throws, for the sign-in screen to show (`APIError.message(for:)`).
    func signIn(name: String, password: String) async throws {
        signInNote = nil
        let user = try await api.signIn(name: name, password: password)
        begin(user)
    }

    /// Makes an account with a name and password (POST /api/register, #31 A1) and signs it in, as
    /// `signIn` signs one in; when an address was given, Today then says where its link went. Throws what
    /// the client throws, for the sign-up form (`PasswordSignUpRefusal`).
    func signUp(_ body: PasswordSignUpBody) async throws {
        signInNote = nil
        let answer = try await api.signUp(body)
        begin(answer.user)
        startNotice = PasswordSignUpForm.notice(after: answer, sent: body)
    }

    /// What Today says when it first shows after a sign-up (`startNotice`), given once.
    func takeStartNotice() -> String? {
        defer { startNotice = nil }
        return startNotice
    }

    /// Switching between signing in, making an account and "Forgot password?" clears what the screen
    /// said, as the page's `state.error = ""` does: "Please sign in." too.
    func clearSignInNote() {
        signInNote = nil
    }

    /// Sign in with Apple's sign-in (POST /api/apple/signin): an account here with this Apple account is
    /// signed in, as `signIn` signs one in, and nil comes back; for an Apple account nobody here has, the
    /// sign-up to finish comes back and nothing changes. Throws what the client throws.
    func signInWithApple(_ body: AppleSignInBody) async throws -> AppleSignUpPending? {
        signInNote = nil
        switch try await api.signInWithApple(body) {
        case .signedIn(let user):
            begin(user)
            return nil
        case .needsSignUp(let pending):
            return pending
        }
    }

    /// Finishes the sign-up an Apple sign-in began (POST /api/apple/signup), and signs the new account
    /// in. Throws what the client throws, for the sign-up screen (`AppleSignUpRefusal`).
    func signUpWithApple(_ body: AppleSignUpBody) async throws {
        let user = try await api.signUpWithApple(body)
        begin(user)
    }

    /// Sign in with Google's sign-in (POST /api/google/signin, #351): an account here with this Google
    /// account is signed in, as `signIn` signs one in, and nil comes back; for a Google account nobody
    /// here has, the sign-up to finish comes back and nothing changes. Throws what the client throws.
    func signInWithGoogle(_ body: GoogleTokenBody) async throws -> GoogleSignUpPending? {
        signInNote = nil
        switch try await api.signInWithGoogle(body) {
        case .signedIn(let user):
            begin(user)
            return nil
        case .needsSignUp(let pending):
            return pending
        }
    }

    /// Finishes the sign-up a Google sign-in began (POST /api/google/signup), and signs the new account
    /// in. Throws what the client throws, for the sign-up screen (`GoogleSignUpRefusal`).
    func signUpWithGoogle(_ body: GoogleSignUpBody) async throws {
        let user = try await api.signUpWithGoogle(body)
        begin(user)
    }

    /// Deletes the account with `request`, DELETE /api/me with the password, or POST
    /// /api/me/delete/apple or /api/me/delete/google with a fresh Apple or Google sign-in. Once the
    /// server says it is done, the client has let go of the token, everything held of the account goes,
    /// its photos on disk too, and sign-in says it was deleted. A refusal throws and changes nothing
    /// (`AccountDeletion.refusal`).
    func deleteAccount(_ request: APIRequest) async throws {
        let deleted = try await api.deleteAccount(request)
        forgetAccount()
        signInNote = nil
        goodbye = deleted.appleByHand ? AccountDeletion.goodbyeAppleByHand : AccountDeletion.goodbye
        phase = .signedOut
    }

    /// Signs this phone out at once, whatever the network: the client forgets the token before anything
    /// else (so an answer still out for this account is thrown away), then everything here is forgotten.
    /// The website waits for the server's answer and stays signed in if there is none; the app does not,
    /// as its token is gone from the phone either way (`APIClient.signOut`).
    func signOut() async {
        await api.signOut()
        forgetAccount()
        signInNote = nil
        phase = .signedOut
    }

    /// Ends every session of the account, this phone's too (POST /api/logout/all, `SignOutEverywhere`).
    /// Once the server says they are ended, the client has let go of the token, and everything here is
    /// forgotten, the photos on disk too, as at a sign-out. Throws what the client throws, and then
    /// nothing changes: the phone stays signed in, as the website does, as the other sessions may not
    /// have ended either.
    func signOutEverywhere() async throws {
        try await api.signOutEverywhere()
        forgetAccount()
        signInNote = nil
        phase = .signedOut
    }

    /// Asks the server for the person again (GET /api/me), since the website or another phone can change
    /// the account while the app stays open: each time the app comes back to the front (`SignedInView`),
    /// when Today is loaded again by hand, after an AI use, and after a refusal that says the account is
    /// not as the app last saw it. A failure leaves the account as it was; an ended session and an app too
    /// old are the client's events, as for any request.
    ///
    /// Returns once an answer asked for after the call has come. One request is out at a time: a call made
    /// meanwhile has another follow it, since the one out may have been answered before what the caller
    /// wants to know of.
    func refreshUser() async {
        guard phase == .signedIn else { return }
        if let refreshing {
            refreshAgain = true
            await refreshing.value
            return
        }
        let task = Task {
            repeat {
                refreshAgain = false
                await askForUser()
            } while refreshAgain
            refreshing = nil
        }
        refreshing = task
        await task.value
    }

    /// One GET /api/me. When a save's answer changed the account while it was out, it may be from before
    /// that save, so it is dropped and the account is asked for once more.
    private func askForUser() async {
        guard phase == .signedIn else { return }
        let asked = user
        guard let fresh = try? await api.me(), phase == .signedIn else { return }
        if user != asked {
            refreshAgain = true
        } else if fresh != asked {
            user = fresh
        }
    }

    /// Keeps the account as a route that changed it answered (`{ user }`), as `state.user = (await
    /// api(...)).user` does in public/app.js: POST /api/me/consent, PUT /api/me/name from Settings
    /// (#336), and the goal card's PUT /api/me, PUT /api/plan and DELETE /api/plan. Only while that
    /// account is the one signed in.
    func update(_ fresh: User) {
        guard phase == .signedIn, user?.id == fresh.id else { return }
        user = fresh
    }

    private func checkSignIn() async {
        guard await api.isSignedIn else {
            phase = .signedOut
            return
        }
        do {
            let checked = try await api.checkSignIn()
            // The account an earlier launch showed, with the token it kept: the photos on disk are its
            // own, so they stay. Any other way an account begins empties them.
            begin(checked.user, keepingPhotos: checked.sameAsEarlierLaunch)
        } catch let error as APIError {
            switch error.kind {
            // The client's event has already put up "Update the app", or sign-in.
            case .appTooOld, .notSignedIn:
                break
            // Not an answer about the sign-in, so it is not signed out: the token is kept.
            default:
                phase = .checkFailed(message: error.message)
            }
        } catch {
            // StaleAnswer: the token was let go of meanwhile, by something that set the phase itself.
            // CancellationError: the root's task lasts as long as the app, so it is not cancelled.
        }
    }

    /// Starts showing an account: whatever was held of another goes first. `keepingPhotos` only at the
    /// check at launch, when the token checked is the one an earlier launch kept
    /// (`APIClient.checkSignIn`): the photos on disk are then this account's.
    private func begin(_ user: User, keepingPhotos: Bool = false) {
        forgetAccount(keepingPhotos: keepingPhotos)
        self.user = user
        signInNote = nil
        goodbye = nil
        phase = .signedIn
    }

    /// Forgets everything held of the account, as `forgetAccountData` in public/app.js: called when a
    /// session ends and when one begins, so nothing of one account is ever shown for the next. Account
    /// data a later screen keeps beyond its own view (a cache, a draft) is cleared here too.
    private func forgetAccount(keepingPhotos: Bool = false) {
        user = nil
        startNotice = nil
        downloads.clear()
        // At once: a photo asked for before this is kept nowhere, and memory and disk are emptied.
        if !keepingPhotos { photos.clear() }
    }

    private func handle(_ event: APIEvent) async {
        switch event {
        case .appTooOld(let minimum):
            updateNeeded = true
            minAppVersion = minimum
        case .sessionEnded:
            // The client has already forgotten the token.
            let wasSignedIn = phase == .signedIn
            forgetAccount()
            phase = .signedOut
            // The words the website shows then: the 401's own. Not at launch, where the website says nothing.
            signInNote = wasSignedIn ? "Please sign in." : nil
        case .aiUseAnswered:
            // As `api()` in public/app.js (issue #65): the account is asked for again, so what it says
            // is left is the server's. A failure leaves the account as it was.
            guard user?.ai != nil else { return }
            await refreshUser()
        }
    }
}
