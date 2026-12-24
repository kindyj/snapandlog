import AVFoundation
import SnapLogCore
import SwiftUI

/// "Scan a barcode": `viewScan`, `startCamera` and `lookUpBarcode` in public/app.js, with their words. The
/// camera reads the codes in view (`BarcodeScanner`), or the number under the barcode is typed; either is
/// looked up (GET /api/foods/barcode/:code), and the screen then shows where the answer leads, in place,
/// as the page does: the product, the question for a store's own number, or for a barcode nobody knows,
/// the label screen. Back from any of them is the Log screen, as the page's `backFromBarcode` goes back
/// to it, but from the label's form and from a food from a label, which step back in place (below).
///
/// - The camera starts with the screen. iOS asks for it the first time, with the purpose string in
///   ios/project.yml; turned off, restricted, missing, or unable to scan, the line under the camera says
///   so in the page's words where it has them, and the number can be typed. "Use the camera again" is
///   offered whenever the camera is off and this device can scan.
/// - Every 250 ms the codes in view are looked at (`BarcodeScan.Watch`): a grocery barcode is looked up
///   first, then a product number in another code; a code with no product number is said once under the
///   camera, and the hint comes back two seconds after it leaves.
/// - The camera stops for a lookup, and when the app goes to the background; back in the foreground on
///   this screen, it starts again, as the page does on `visibilitychange`.
/// - While the lookup is out the screen is covered, and neither Back nor a swipe leaves it. A refusal the
///   page shows on this screen (a wrong number, the server's storage full, no connection) is said under
///   the number, in the server's words, with the camera off.
/// - Once a code with no product number other than a case's has been in view, "Photograph the label" is
///   offered under the line, and stays until the screen is left, whether the camera starts again or not,
///   as the page's flag stays until its scan screen opens again. It opens the label screen for a food with
///   no barcode.
///
/// A product leads to the amount screen (`ProductAmountView`), whose "Add it" saves the food to the day
/// and closes back to Today. The question's Yes keeps the database's answer as the person's own and leads
/// to the amount screen on it; its No leads to the label screen for the barcode, as a store's own number.
///
/// The label screen (LabelViews.swift) shows its photos, then its form ("Check the label"). With a barcode
/// the form saves the numbers as the person's own and leads to the amount screen on them, starting at one
/// serving; with none it leads to the amount screen on the food ("Food from a label"), saved nowhere. The
/// form's Back returns to the photos, and the food's Back, like its "Check the numbers again", returns to
/// the form as it was, as the page's steps do; on those two steps a swipe leaves nothing, since it would
/// leave for the Log screen instead. "Label" on the Log screen opens this screen on the label screen for a
/// food with no barcode, with no camera (`Start.label`).
///
/// From "Use up what's left" (`onFood`), the food goes back to that screen instead, wherever the amount screen
/// would have been shown, and Back is that screen; the label screen then says "No label? Name the food
/// instead".
struct BarcodeView: View {
    let day: String
    /// From "Use up what's left": takes the food, scanned, kept or from its label, in place of the amount
    /// screen.
    let onFood: ((Product) -> Void)?
    /// Called once a scanned food is added to the day.
    let onAdded: () -> Void

    /// Where the screen begins: the camera, or the label screen for a food with no barcode.
    nonisolated enum Start {
        case scan, label
    }

    /// The field with the cursor: the typed number, the amount eaten, or one of the label form's.
    nonisolated enum Field: Hashable {
        case typed, amount
        case label(LabelField)
    }

    /// What the screen shows: the scanner and the typed number, or where a lookup led.
    nonisolated enum Stage: Equatable {
        case scan
        case product(Product)
        case question(Product, offer: String)
        /// The label screen: its photos, or its form once `label.form` is set.
        case label(LabelScreen)
        /// A food from a label with no barcode, on the amount screen.
        case labelFood(Product)
    }

    /// The camera: off, being started (iOS may be asking the person), or on.
    nonisolated enum Camera: Equatable {
        case off, starting, on
    }

    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismiss) private var dismiss
    @State private var stage: Stage
    /// The part of the day the food goes in: the Log screen's, then as chosen on the amount screen.
    @State private var slot: String?
    /// What the label screen holds: its photos and its form.
    @State private var label = LabelDraft()
    /// "Photograph the label" is offered under the camera's line (the page's `s.labelOffer`).
    @State private var labelOffer = false
    /// "starting" from the first frame, as the page's `startScan` draws the screen with the camera
    /// starting; `startCamera` then says what it comes to.
    @State private var camera: Camera
    /// The camera has been started once, when the screen first appeared.
    @State private var began = false
    /// Moves each time the camera starts, so what a camera stopped since says is not heard.
    @State private var session = 0
    /// The session whose camera is looking, which the loop watches; nil while none is.
    @State private var looking: Int?
    /// The app went to the background, or "Before you go on" came up, with the camera on (`s.paused`).
    @State private var paused = false
    /// The line under the camera (`scanNote`).
    @State private var note = BarcodeScan.starting
    @State private var feed = ScanFeed()
    /// Why this device can never scan, worked out once: no "Use the camera again" then.
    @State private var deviceProblem: BarcodeScan.CameraProblem?
    @State private var typed = ""
    /// The typed number's `MissingField` sentence, after "Look it up" with nothing typed.
    @State private var held: Held<Field>?
    /// A refusal said on the scan page, or Yes refused on the question.
    @State private var error: String?
    /// What the overlay says while a request is out (the lookup, Yes, or the meal saved); nil when none is.
    @State private var busy: String?
    /// Counts the codes the camera found, for the tap the phone gives (the page's `navigator.vibrate(60)`).
    @State private var hits = 0
    @FocusState private var focus: Field?

    /// `slot` is the Log screen's part of the day, or nil for the one the clock says (`entrySlot`).
    init(day: String, slot: String?, start: Start = .scan, onFood: ((Product) -> Void)? = nil, onAdded: @escaping () -> Void) {
        self.day = day
        self.onFood = onFood
        self.onAdded = onAdded
        _slot = State(initialValue: slot ?? Slots.slotForTime(Date()))
        _stage = State(initialValue: start == .scan ? .scan : .label(LabelScreen(.noBarcode)))
        _camera = State(initialValue: start == .scan ? .starting : .off)
        _began = State(initialValue: start != .scan)
        _deviceProblem = State(initialValue: Self.standingIn ? nil : BarcodeCamera.deviceProblem)
    }

    var body: some View {
        Page {
            switch stage {
            case .scan:
                scanPage
            case .product(let product):
                ProductAmountView(product: product, day: day, slot: $slot, busy: $busy, focus: $focus, onAdded: onAdded)
            case .question(let product, let offer):
                StoreQuestionView(product: product, error: error) {
                    keep(product, offer: offer)
                } no: {
                    notTheirs(product)
                }
            case .label(let screen):
                if label.form != nil {
                    LabelFormView(barcode: screen.barcode, form: labelForm, busy: $busy, focus: $focus) { done in
                        labelDone(done, screen)
                    }
                } else {
                    LabelPhotosView(
                        screen: screen, draft: $label, busy: $busy,
                        noLabel: onFood == nil ? LabelScreen.noLabel : LabelScreen.noLabelNameIt
                    ) { dismiss() }
                }
            case .labelFood(let food):
                ProductAmountView(
                    product: food, day: day, slot: $slot, busy: $busy, focus: $focus, onAdded: onAdded, onCheckAgain: { backToLabel() }
                )
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        // While a request is out, nothing leaves the screen: not Back, not a swipe. On a step that goes
        // back in place, Back is the screen's own, and a swipe, which would leave for the Log screen, does
        // nothing.
        .navigationBarBackButtonHidden(busy != nil || stepsBack)
        .background { SwipeBackLock(locked: busy != nil || stepsBack) }
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            if busy == nil, stepsBack {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        stepBack()
                    } label: {
                        Image(systemName: "chevron.backward")
                    }
                    .accessibilityLabel("Back")
                    .accessibilityIdentifier("label-back")
                }
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { focus = nil }
            }
        }
        .overlay {
            if let busy {
                BusyOverlay(busy)
            }
        }
        .sensoryFeedback(.impact, trigger: hits)
        .onAppear {
            guard !began else { return }
            began = true
            startCamera()
        }
        .task(id: looking) { await watch() }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background where camera != .off:
                stopCamera()
                paused = true
            case .active:
                resume()
            default:
                break
            }
        }
        // Behind "Before you go on" the camera is off, as the page's is.
        .onChange(of: model.needsConsent) { _, asks in
            if !asks {
                resume()
            } else if camera != .off {
                stopCamera()
                paused = true
            }
        }
    }

    private var title: String {
        switch stage {
        case .scan: "Scan a barcode"
        case .product(let product), .labelFood(let product): ProductAmount.title(product)
        case .question: "Is this your food?"
        case .label(let screen): label.form == nil ? screen.title : LabelForm.title
        }
    }

    /// Where a lookup's answer leads. A barcode nobody knows opens the label screen afresh, with the
    /// server's words as its error when the databases were not asked.
    private func show(_ outcome: BarcodeOutcome) {
        switch outcome {
        case .product(let product): showProduct(product)
        case .question(let product, let offer): stage = .question(product, offer: offer)
        case .notKnown(let notKnown): openLabel(LabelScreen(.notKnown(notKnown)))
        }
    }

    /// `showProduct`: the amount screen on it, or "Use up what's left" with it.
    private func showProduct(_ product: Product) {
        if let onFood {
            onFood(product)
        } else {
            stage = .product(product)
        }
    }

    // MARK: The label

    /// `showLabel`: the label screen, with no photos and no form, saying `screen`'s error if it has one.
    private func openLabel(_ screen: LabelScreen) {
        label = LabelDraft(error: screen.openingError)
        stage = .label(screen)
    }

    /// The label form shown in place.
    private var labelForm: Binding<LabelForm> {
        Binding(get: { label.form ?? LabelForm() }, set: { label.form = $0 })
    }

    /// The label's form and a food from a label step back in place, not out to the Log screen.
    private var stepsBack: Bool {
        switch stage {
        case .label: label.form != nil
        case .labelFood: true
        default: false
        }
    }

    /// The page's "‹ Back" on those steps: from the form to the photos, which stay (`l.form = null`); from
    /// the food to the form, as it was (`backToLabel`).
    private func stepBack() {
        guard busy == nil else { return }
        focus = nil
        switch stage {
        case .label:
            label.form = nil
            label.error = nil
        case .labelFood:
            backToLabel()
        default:
            break
        }
    }

    /// "Check the numbers again", or Back on a food from a label: its form, as it was. Only a food with no
    /// barcode is shown this way, so its label screen is the one for a food with none.
    private func backToLabel() {
        focus = nil
        stage = .label(LabelScreen(.noBarcode))
    }

    /// The form's button done: with a barcode, the amount screen on the numbers as the server kept them,
    /// starting at one serving (`showProduct`), and the label's photos and form gone; with none, the amount
    /// screen on the food, the form kept for "Check the numbers again". "Use up what's left" takes either.
    private func labelDone(_ done: Product, _ screen: LabelScreen) {
        if let onFood {
            onFood(done)
        } else if screen.barcode == nil {
            stage = .labelFood(done)
        } else {
            label = LabelDraft()
            stage = .product(done)
        }
    }

    /// "Photograph the label" under the camera: the camera stops, and the label screen opens for a food
    /// with no barcode.
    private func photographTheLabel() {
        guard busy == nil else { return }
        focus = nil
        error = nil
        stopCamera()
        openLabel(LabelScreen(.noBarcode))
    }

    // MARK: The scan page

    @ViewBuilder private var scanPage: some View {
        if camera != .off {
            scanBox
        }
        if !note.isEmpty {
            Text(note)
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("scan-note")
        }
        if labelOffer {
            WideButton(ProductAmount.photographTheLabel) { photographTheLabel() }
        }
        if camera == .off, deviceProblem == nil {
            WideButton("Use the camera again") { tryTheCameraAgain() }
        }
        Card {
            LabelledField(label: "Or type the number under the barcode") {
                TextField("Or type the number under the barcode", text: typedField, prompt: Theme.placeholder("e.g. 051500255162"))
                    .keyboardType(.numberPad)
                    .autocorrectionDisabled()
                    .accessibilityLabel("Or type the number under the barcode")
                    .accessibilityIdentifier("scan-typed")
                    .focused($focus, equals: .typed)
                    .onSubmit { lookUpTyped() }
            }
            HeldLine(held, at: .typed)
            WideButton("Look it up") { lookUpTyped() }
        }
        .onChange(of: typed) { held = nil }
        .dropsRefusal(for: held) { _ in error = nil }
        if let error {
            ErrorLine(error)
        }
    }

    /// `.scanbox` and `.scanaim` in public/style.css: the camera's picture, 4:3 and rounded, with a box to
    /// hold the barcode in, 12% in from the sides and 32% from the top and bottom, the rest dimmed.
    private var scanBox: some View {
        ZStack {
            Color.black
            if camera == .on {
                scanner(session: session)
            }
            GeometryReader { box in
                let aim = CGRect(
                    x: box.size.width * 0.12, y: box.size.height * 0.32,
                    width: box.size.width * 0.76, height: box.size.height * 0.36
                )
                // The page's `box-shadow: 0 0 0 9999px`: everything but the box, dimmed.
                Path { path in
                    path.addRect(CGRect(origin: .zero, size: box.size))
                    path.addRoundedRect(in: aim, cornerSize: CGSize(width: 10, height: 10))
                }
                .fill(Color.black.opacity(0.3), style: FillStyle(eoFill: true))
                RoundedRectangle(cornerRadius: 10)
                    .strokeBorder(Color.white.opacity(0.9), lineWidth: 3)
                    .frame(width: aim.width, height: aim.height)
                    .position(x: aim.midX, y: aim.midY)
            }
            .allowsHitTesting(false)
        }
        .aspectRatio(4.0 / 3.0, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .accessibilityElement()
        .accessibilityLabel("Camera")
        .accessibilityIdentifier("scan-box")
    }

    /// The scanner for this start of the camera, or in a Debug build's UI tests, its stand-in.
    @ViewBuilder private func scanner(session id: Int) -> some View {
        #if DEBUG
        if let frames = ScanStandIn.frames(forStart: id) {
            StandInCamera(frames: frames, feed: feed) { started(id) }
                .id(id)
        } else {
            BarcodeScanner(feed: feed, onStart: { started(id) }, onProblem: { stopped(id, $0) })
                .id(id)
        }
        #else
        BarcodeScanner(feed: feed, onStart: { started(id) }, onProblem: { stopped(id, $0) })
            .id(id)
        #endif
    }

    /// A Debug build's UI tests stand in for the camera (`SNAPLOG_TEST_SCAN`).
    private static var standingIn: Bool {
        #if DEBUG
        if ScanStandIn.plays != nil { return true }
        #endif
        return false
    }

    /// The field keeps at most 20 UTF-16 units, as the page's `maxlength="20"`.
    private var typedField: Binding<String> {
        Binding(get: { typed }, set: { typed = BarcodeScan.typedLimited($0) })
    }

    // MARK: The camera

    /// `startCamera`: "Starting the camera…", then the camera if this device has one it can scan with and
    /// the person allows it; else why not.
    private func startCamera() {
        session += 1
        looking = nil
        feed.codes = []
        camera = .starting
        note = BarcodeScan.starting
        if Self.standingIn {
            camera = .on
            return
        }
        if let deviceProblem {
            giveUp(deviceProblem)
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            open()
        case .notDetermined:
            // iOS asks the person, with the purpose string, the first time only.
            let asked = session
            Task {
                let allowed = await AVCaptureDevice.requestAccess(for: .video)
                guard asked == session, camera == .starting else { return }
                if allowed {
                    open()
                } else {
                    giveUp(.turnedOff)
                }
            }
        default: // denied, or restricted by Screen Time or a profile
            giveUp(.turnedOff)
        }
    }

    /// Allowed: the scanner, unless something still restricts the camera.
    private func open() {
        guard BarcodeCamera.isAvailable else {
            giveUp(.turnedOff)
            return
        }
        camera = .on
    }

    /// The scanner of this start is looking: the hint, and the loop.
    private func started(_ id: Int) {
        guard id == session, camera == .on else { return }
        note = ScanCodes.scanHint
        looking = id
    }

    /// The scanner of this start would not start, or stopped.
    private func stopped(_ id: Int, _ problem: BarcodeScan.CameraProblem) {
        guard id == session, camera != .off else { return }
        giveUp(problem)
    }

    /// `giveUp`: the camera off, and why, under where it was.
    private func giveUp(_ problem: BarcodeScan.CameraProblem) {
        stopCamera()
        note = problem.message
    }

    /// `stopCamera`: the scanner goes, and the loop with it.
    private func stopCamera() {
        camera = .off
        looking = nil
        feed.codes = []
    }

    /// The camera on again, if it was stopped with the screen left as it is and nothing keeps it off now.
    private func resume() {
        guard paused, scenePhase != .background, !model.needsConsent else { return }
        paused = false
        if stage == .scan, busy == nil { startCamera() }
    }

    /// "Use the camera again" (`retry`).
    private func tryTheCameraAgain() {
        error = nil
        startCamera()
    }

    /// The page's `tick`, every 250 ms while this start's camera is looking: what is in view, through
    /// `BarcodeScan.Watch`. A new watch for each start, as the page's `told` is.
    private func watch() async {
        guard let id = looking else { return }
        var seen = BarcodeScan.Watch()
        let clock = ContinuousClock()
        let start = clock.now
        while !Task.isCancelled, looking == id, busy == nil {
            switch seen.look(at: feed.codes, now: start.duration(to: clock.now)) {
            case .lookUp(let code)?:
                hits += 1
                lookUp(code)
                return
            case .tell(let kind)?:
                note = ScanCodes.noProductNote(kind)
                // Kept once set, as the page's flag is, though this watch ends when the camera stops.
                if seen.labelOffer { labelOffer = true }
            case .hint?:
                note = ScanCodes.scanHint
            case nil:
                break
            }
            try? await Task.sleep(for: BarcodeScan.tick)
        }
    }

    // MARK: Looking it up

    /// `lookUpTyped`: nothing typed is said under the field, the cursor put in it; not 8 to 14 digits is
    /// said, the camera still looking; else the digits are looked up.
    private func lookUpTyped() {
        guard busy == nil else { return }
        switch BarcodeScan.typed(typed) {
        case .empty:
            held = Held(.typed, MissingField.barcodeNumber)
            focus = .typed
        case .notANumber:
            error = ScanCodes.typedNumberError
        case .lookUp(let code):
            focus = nil
            lookUp(code)
        }
    }

    /// `lookUpBarcode`: the camera stops, and the answer shows where it leads. A refusal that leads
    /// nowhere else is said on this screen.
    private func lookUp(_ code: String) {
        guard busy == nil else { return }
        stopCamera()
        error = nil
        // A code the camera found: what the field was asked for is no longer wanted.
        held = nil
        busy = "Looking up the barcode…"
        Task {
            do {
                let answer = try await model.api.lookUpBarcode(code)
                busy = nil
                show(BarcodeOutcome(answer))
            } catch {
                busy = nil
                if let refusal = error as? APIError, let outcome = BarcodeOutcome(code: code, refusal: refusal) {
                    show(outcome)
                } else {
                    self.error = APIError.message(for: error)
                }
            }
        }
    }

    // MARK: Is this your food?

    /// "Yes, that is what I have": the database's answer kept as the person's own numbers for the barcode
    /// (`yes` in `viewQuestion`), then the amount screen on them. A refusal is said above Yes. iOS is asked
    /// for time to finish should the person switch apps: tried again after a lost answer, Yes is refused
    /// as already done.
    private func keep(_ product: Product, offer: String) {
        guard busy == nil else { return }
        error = nil
        busy = "Saving…"
        Task {
            do {
                let kept = try await withTimeInTheBackground("Keep a barcode's numbers") {
                    try await model.api.keepBarcode(product.barcode ?? "", offer: offer)
                }
                busy = nil
                showProduct(kept)
            } catch {
                busy = nil
                self.error = APIError.message(for: error)
            }
        }
    }

    /// "No, it is something else": the label screen for the barcode, as a store's own number, with the
    /// page's reason (`no` in `viewQuestion`).
    private func notTheirs(_ product: Product) {
        guard busy == nil else { return }
        error = nil
        openLabel(LabelScreen(.notKnown(.notTheirs(product))))
    }
}
