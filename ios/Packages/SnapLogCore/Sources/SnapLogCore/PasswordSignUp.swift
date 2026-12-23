/// Making an account with a name and password, and "Forgot password?", on the sign-in screen (#31, A1):
/// `viewAuth` in register mode, `noEmailWarning`, `signupBoxesBody` and `viewForgot` in public/app.js,
/// with their words. The two boxes are `ConsentForm`, as on "Before you go on". Tested on Linux in
/// PasswordSignUpTests.swift, on the server's own answers (SignUpAnswers).

/// Under the name on each sign-up form (a password's, Google's and Apple's), in the page's words under
/// the name on its two sign-up forms (`viewAuth` and the Google sign-up in public/app.js).
public enum SignUpName {
    public static let note = "It does not have to be your real name."
}

/// The sign-up form's fields. The boxes and the consent's wording are a `ConsentForm` beside it, so a
/// changed wording is shown and its box unticked as "Before you go on" does (`ConsentForm.show`).
public struct PasswordSignUpForm: Equatable, Sendable {
    /// Kept from the sign-in form and back, as the page keeps `state.authName` and `authPassword`.
    public var name = ""
    public var password = ""
    /// Offered only while the server can send email (`Config.mail`), and optional.
    public var email = ""
    /// The invite code, asked for unless sign-up is open.
    public var code = ""

    public init() {}

    public enum Field: Hashable, Sendable {
        case name, password, email, code
    }

    /// The page's `minlength="8"` on the password in register mode, which the server holds it to too
    /// (`Credentials` in server/app-helpers.js).
    public static let passwordMinimum = 8

    /// What Safari says of a password shorter than that, before the page's submit runs: WebKit's
    /// `validationMessageTooShortText` (Source/WebCore/platform/LocalizedStrings.cpp), with no full stop.
    /// The server's own refusal of it is worded for developers ("password: Too small: expected string to
    /// have >=8 characters").
    public static let passwordTooShort = "Use at least \(passwordMinimum) characters"

    /// Why the form is not sent, as Safari holds the page's form back.
    public enum Hold: Equatable, Sendable {
        /// A `required` field left empty: its `MissingField` sentence is said, and the cursor goes to it.
        case empty(Field)
        /// These words, and the cursor goes to the field.
        case say(String, Field)

        public var field: Field {
            switch self {
            case .empty(let field), .say(_, let field): field
            }
        }

        /// What is said of the field. Signing in words its two empty fields as `.say` (`signInHold`).
        public var words: String {
            switch self {
            case .say(let words, _): words
            case .empty(.name): MissingField.name
            case .empty(.password): MissingField.newPassword
            case .empty(.email): MissingField.email
            case .empty(.code): MissingField.inviteCode
            }
        }
    }

    /// What holds "Sign in" back: both fields are `required` on the page, and nothing else is checked.
    public func signInHold() -> Hold? {
        if name.isEmpty { return .say(MissingField.yourName, .name) }
        if password.isEmpty { return .say(MissingField.yourPassword, .password) }
        return nil
    }

    /// What holds the form back, or nil when it may be sent: the first field, in the page's order, that
    /// Safari finds not valid. The name and the password are `required`; the password must be at least 8
    /// Unicode code points, as the server counts it (zod's `min`, which counts code points). WebKit's
    /// `minlength` counts UTF-16 code units (`HTMLInputElement::tooShort`, `value.length()`), so four
    /// emoji pass in Safari and the server then refuses them in words for developers; the app holds them
    /// back in WebKit's words instead. An address, when offered and typed, must be one by `type="email"`'s
    /// pattern (`EmailField.mismatch`); the invite code is `required` when asked for. The boxes are not
    /// checked: the server's refusal of an unticked one is a plain sentence, as on "Finish signing up".
    public func hold(askingForTheCode: Bool, withEmail: Bool) -> Hold? {
        if name.isEmpty { return .empty(.name) }
        if password.isEmpty { return .empty(.password) }
        if password.unicodeScalars.count < Self.passwordMinimum { return .say(Self.passwordTooShort, .password) }
        if withEmail && EmailField.mismatch(email) { return .say(EmailField.notAnAddress, .email) }
        if askingForTheCode && code.isEmpty { return .empty(.code) }
        return nil
    }

    /// The body, as `viewAuth`'s submit sends it: the name, the password and the code as typed, the two
    /// boxes as they are (an unticked one is refused in the server's words) with the version of the
    /// wording shown, and the address trimmed, only when the field is offered and something is in it.
    public func body(boxes: ConsentForm, askingForTheCode: Bool, withEmail: Bool) -> PasswordSignUpBody {
        let address = EmailField.sent(email)
        let consent = boxes.body
        return PasswordSignUpBody(
            name: name, password: password, adult: consent.adult, healthConsent: consent.healthConsent,
            consentVersion: consent.consentVersion, familyCode: askingForTheCode ? code : nil,
            email: withEmail && !address.isEmpty ? address : nil
        )
    }

    /// The invite code is asked for unless sign-up is open: `askCode` in `viewAuth`.
    public static func asksForTheCode(_ config: Config) -> Bool {
        config.signup != .open
    }

    /// The address is offered only while the server can send email: `withEmail` in `viewAuth`.
    public static func asksForTheEmail(_ config: Config) -> Bool {
        config.mail
    }

    /// The line under the address: `noEmailWarning(!askCode)` and the sentence after it. While sign-up
    /// is open, an account needs a confirmed address (or a linked Google account) for the AI (#65).
    public static func emailNote(_ config: Config) -> String {
        let warning = asksForTheCode(config)
            ? "Without a confirmed email address, a forgotten password cannot be reset."
            : "Without a confirmed email address, a forgotten password cannot be reset, and the AI cannot be used\(config.google ? " unless a Google account is linked" : "")."
        return warning + " It is used only to send links: one to confirm it, and one to reset your password if you ask."
    }

    /// What Today says after an account is made with an address (`state.notice` after the page's
    /// sign-up), or nil when none was given.
    public static func notice(after answer: PasswordSignedUp, sent body: PasswordSignUpBody) -> String? {
        guard let given = body.email else { return nil }
        if answer.emailSent == true {
            return "A link is on its way to \(answer.user.email?.address ?? given); it can take a minute or two. Open it within 24 hours to confirm the address. If nothing comes, look in your spam folder."
        }
        return #"Your email address is saved, but no link can be sent just now: too many emails have been asked for. Press "Send the link again" in Settings later."#
    }

    /// Under the buttons of the providers that are on, on "Create a new account", as the page says under
    /// Google's button there: what "Finish signing up" asks after Apple's sheet or Google's page
    /// (`AppleSignUpView`, `GoogleSignUpView`), one line for both, naming the buttons shown. Nil when
    /// neither is on.
    public static func providersNote(askingForTheCode: Bool, apple: Bool, google: Bool) -> String? {
        let after: String
        switch (apple, google) {
        case (true, true): after = "After you continue with Apple or Google"
        case (true, false): after = "After you continue with Apple"
        case (false, true): after = "After you continue with Google"
        case (false, false): return nil
        }
        return askingForTheCode
            ? "\(after), you will be asked for a name and the invite code, and to tick two boxes."
            : "\(after), you will be asked for a name, and to tick two boxes."
    }
}

/// What the sign-up screen does with a refusal of POST /api/register.
public enum PasswordSignUpRefusal: Equatable, Sendable {
    /// Show the server's words above the button, with everything typed kept: an unticked box, a wrong
    /// invite code, an address that is not one, a name that shows as blank, the day's sign-ups full, a
    /// full database, no connection.
    case show(String)
    /// 409: a name taken, or the consent's wording changed since it was shown. Show the words, and fetch
    /// /api/config again: what is said then is `ConsentForm.afterConflict`, as on "Finish signing up".
    case showAndCheckTheWording(String)
    /// Nothing: a request cancelled.
    case nothing

    public static func from(_ error: any Error) -> PasswordSignUpRefusal {
        guard let message = APIError.message(for: error) else { return .nothing }
        if (error as? APIError)?.kind == .conflict { return .showAndCheckTheWording(message) }
        return .show(message)
    }
}

/// An email address field, `<input type="email" maxlength="254">` on the page's sign-up and "Forgot
/// password" forms, as Safari holds and checks it (EmailInputType.cpp in WebKit).
public enum EmailField {
    /// The field's `maxlength`, counted in UTF-16 code units as a browser counts it.
    public static let maxLength = 254

    /// What Safari says of a value that is not an address, before the page's submit runs: WebKit's
    /// `validationMessageTypeMismatchForEmailText`, with no full stop.
    public static let notAnAddress = "Enter an email address"

    /// What the field keeps of what is typed or pasted: at most `maxLength` UTF-16 code units, cut at the
    /// end of a whole character, as `AccountName.limited` cuts a name.
    public static func limited(_ text: String) -> String {
        var kept = text
        while kept.utf16.count > maxLength { kept.removeLast() }
        return kept
    }

    /// The field's value as Safari holds it (`EmailInputType::sanitizeValue`): line breaks taken out, and
    /// ASCII white space (space, tab, line feed, carriage return, form feed) cut from both ends. Spaces
    /// alone are an empty value, which a `required` field refuses as it refuses nothing.
    public static func value(_ typed: String) -> String {
        let scalars = typed.unicodeScalars.filter { $0 != "\n" && $0 != "\r" }
        guard let first = scalars.firstIndex(where: { !isASCIIWhitespace($0) }),
              let last = scalars.lastIndex(where: { !isASCIIWhitespace($0) })
        else { return "" }
        var kept = String.UnicodeScalarView()
        kept.append(contentsOf: scalars[first...last])
        return String(kept)
    }

    /// True when a value is an address by the HTML standard's "valid email address", which WebKit checks
    /// (`emailPattern`): one or more of the letters, digits and ``.!#$%&'*+/=?^_`{|}~-`` before the `@`,
    /// and after it labels of 1 to 63 letters, digits and hyphens joined by dots, none starting or ending
    /// with a hyphen. ASCII only. The server's own check is stricter (it wants a dot and a top level of
    /// letters, and no dot at either end before the `@`), and refuses what passes here in its own words.
    public static func isAddress(_ value: String) -> Bool {
        let scalars = Array(value.unicodeScalars)
        guard let at = scalars.firstIndex(of: "@"), at > 0 else { return false }
        guard scalars[..<at].allSatisfy(isLocal) else { return false }
        return scalars[(at + 1)...].split(separator: ".", omittingEmptySubsequences: false).allSatisfy(isLabel)
    }

    /// True when Safari would hold the form back for this field (`typeMismatch`): a value that is there
    /// and is not an address. An empty value is not a mismatch.
    public static func mismatch(_ typed: String) -> Bool {
        let held = value(typed)
        return !held.isEmpty && !isAddress(held)
    }

    /// What is sent: the field's value trimmed, as the page's `email.value.trim()`.
    public static func sent(_ typed: String) -> String {
        JS.trim(value(typed))
    }

    private static func isASCIIWhitespace(_ s: Unicode.Scalar) -> Bool {
        s == " " || s == "\n" || s == "\t" || s == "\r" || s == "\u{0C}"
    }

    private static func isLetterOrDigit(_ s: Unicode.Scalar) -> Bool {
        let v = s.value
        return (0x61...0x7A).contains(v) || (0x41...0x5A).contains(v) || (0x30...0x39).contains(v)
    }

    private static func isLocal(_ s: Unicode.Scalar) -> Bool {
        isLetterOrDigit(s) || ".!#$%&'*+/=?^_`{|}~-".unicodeScalars.contains(s)
    }

    private static func isLabel(_ label: ArraySlice<Unicode.Scalar>) -> Bool {
        guard let first = label.first, let last = label.last, label.count <= 63 else { return false }
        return isLetterOrDigit(first) && isLetterOrDigit(last) && label.allSatisfy { isLetterOrDigit($0) || $0 == "-" }
    }
}

/// "Forgot password" (`viewForgot`): an address, and a link sent to it when it is confirmed on an
/// account. The answer is the same whether or not it is.
public enum ForgotPassword {
    public static let title = "Forgot password"
    public static let intro = "Type the email address you confirmed on your account, and we will email it a link to choose a new password."

    /// What holds the form back, as Safari holds the page's: the address is `required`, and must be one.
    public static func hold(_ typed: String) -> PasswordSignUpForm.Hold? {
        if EmailField.value(typed).isEmpty { return .empty(.email) }
        if EmailField.mismatch(typed) { return .say(EmailField.notAnAddress, .email) }
        return nil
    }

    /// The body for what was typed, trimmed.
    public static func body(_ typed: String) -> ForgotPasswordBody {
        ForgotPasswordBody(email: EmailField.sent(typed))
    }

    /// What replaces the form once the server has taken the ask, naming the address as it was sent.
    public static func sent(to address: String) -> String {
        "If \(address) is confirmed on an account here, an email with a link to choose a new password is on its way. " +
            "It can take a minute or two; look in your spam folder too. The link works once, for 1 hour. " +
            "If one came in the last hour and you have not used it, use the newest: while it works, a new one may not be sent. " +
            "Once it has run out, ask again."
    }

    /// The line under the form. The page's says "An account made with Google has no password: sign in
    /// with Google."; an account made with Sign in with Apple has no password either. With Sign in with
    /// Google off for the app (`Config.googleApp`), a Google account signs in on the website only.
    public static func noPassword(apple: Bool, google: Bool) -> String {
        let start = "Only an account with a confirmed email address can be reset this way."
        switch (apple, google) {
        case (true, true):
            return "\(start) An account made with Google or Apple has no password: sign in with Google or Apple."
        case (true, false):
            return "\(start) An account made with Google or Apple has no password: sign in with Google on the website, or with Apple here."
        case (false, true):
            return "\(start) An account made with Google has no password: sign in with Google."
        case (false, false):
            return "\(start) An account made with Google has no password: sign in with Google on the website."
        }
    }
}
