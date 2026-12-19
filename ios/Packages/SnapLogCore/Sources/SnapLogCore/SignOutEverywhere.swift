/// Settings' "Signed in somewhere else?" card (#31, A10): `signOut(true)` in `viewSettings` in
/// public/app.js, and POST /api/logout/all in server/account-routes.js, which ends every session of the
/// account, this phone's too. Unlike Sign out, it waits for the server's answer, as the page does:
/// without one the other sessions may not have ended, so the phone stays signed in and says why
/// (`APIClient.signOutEverywhere`).
public enum SignOutEverywhere {
    public static let title = "Signed in somewhere else?"
    public static let button = "Sign out everywhere"
    public static let note = "Signs this account out of every phone and browser, this one too. For a lost phone, or a sign-in left on someone else's computer."
}
