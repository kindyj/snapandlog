import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import SnapLogCore
import Testing

// The Log screen (#31, A5): the body of POST /api/analyze as `sendToAi` in public/app.js sends it, the
// answer read as the server sends it (LogAnswers.swift), the editor's draft built from it as
// `draftFromEstimate` builds it, what the screen offers each account (`viewCompose` and its notices), and
// the weight field's line. The website has no unit tests for these. The drafts' bodies below were read
// from Node 22.23.5 running `draftFromEstimate`, `blankItem` and `num` cut from public/app.js at commit
// 5d18664 on these same answers, with `save` in `viewMeal` building the body, keys in order.

private func decode<T: Decodable>(_ type: T.Type, _ text: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(text.utf8))
}

private func user(_ text: String) throws -> User {
    try decode(UserAnswer.self, text).user
}

/// The text a body is sent as, keys in order (`APIRequest`'s encoder).
private func sent(_ body: some Encodable) throws -> String {
    String(decoding: try #require(try APIRequest.post("/api/meals", json: body).body), as: UTF8.self)
}

/// An allowance from the server's answer with one key changed, for the cases the capture has no account for.
private func allowance(_ text: String, replacing old: String, with new: String) throws -> AIAllowance {
    try #require(try user(text.replacingOccurrences(of: old, with: new)).ai)
}

private let thumb = "data:image/jpeg;base64,THUMB"

// ---- the request

@Test func anEstimateIsAskedForAsThePageAsks() throws {
    let photo = EstimateRequest(image: "data:image/jpeg;base64,AI", note: "Salmon with rice, roasted asparagus ", weightG: 399.73)
    let request = try APIRequest.post("/api/analyze", json: photo)
    #expect(request.method == "POST")
    #expect(request.path == "/api/analyze")
    // The words as typed, trailing space and all: the server trims them.
    #expect(try sent(photo) == #"{"image":"data:image/jpeg;base64,AI","note":"Salmon with rice, roasted asparagus ","weight_g":399.73}"#)
    // Words alone: `image: null`, and no weight is no `weight_g`, as JSON.stringify leaves out undefined.
    #expect(try sent(EstimateRequest(image: nil, note: "two scrambled eggs on toast", weightG: nil))
        == #"{"image":null,"note":"two scrambled eggs on toast"}"#)
}

@Test func anEstimateWaitsAsLongAsAnAICall() throws {
    let request = try APIRequest.post("/api/analyze", json: EstimateRequest(image: nil, note: "rice", weightG: nil))
    #expect(request.timeout == 130)
    #expect(AIUse.mayUse(method: request.method, path: request.path))
}

// ---- the answer

@Test func anEstimateIsReadAsTheServerSendsIt() throws {
    let photo = try decode(EstimateAnswer.self, ServerAnswers.estimatePhoto)
    #expect(photo.comparison == nil)
    #expect(photo.estimate.isFood)
    #expect(photo.estimate.title == "Salmon, rice and asparagus")
    #expect(photo.estimate.confidence == "medium")
    #expect(photo.estimate.notes.hasPrefix("The salmon looks about 5 oz"))
    #expect(photo.estimate.items.count == 4)
    #expect(photo.estimate.items[1] == MealItem(name: "White rice", portion: "1 cup", grams: 158, calories: 205, proteinG: 4.3, carbsG: 45, fatG: 0.4))

    let none = try decode(EstimateAnswer.self, ServerAnswers.estimateNotFood)
    #expect(!none.estimate.isFood)
    #expect(none.estimate.title == "")
    #expect(none.estimate.items.isEmpty)
    #expect(none.estimate.confidence == "low")
}

@Test func anAdminsEstimateIsReadWithItsComparison() throws {
    let admin = try decode(EstimateAnswer.self, ServerAnswers.estimateAdmin)
    let anyone = try decode(EstimateAnswer.self, ServerAnswers.estimatePhoto)
    #expect(admin.estimate == anyone.estimate)
    let comparison = try #require(admin.comparison)
    #expect(comparison.id == 1)
    #expect(comparison.results.map(\.model) == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"])

    // A compared model that failed is a result with an error and no estimate; it is still read.
    let failed = try decode(EstimateAnswer.self, ServerAnswers.estimateAdminOneFailed)
    #expect(failed.comparison?.id == 2)
    #expect(failed.comparison?.results.map(\.model) == ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"])
    #expect(failed.estimate.title == "Scrambled eggs on toast")
}

@Test func eachRefusalIsShownInTheServersWords() throws {
    let cases: [(Int, String, APIError.Kind)] = [
        (400, ServerAnswers.estimateNothing, .refused),
        (400, ServerAnswers.estimateBadWeight, .refused),
        (422, ServerAnswers.estimateDeclined, .refused),
        (503, ServerAnswers.estimateSpendLimit, .unavailable),
        (429, ServerAnswers.estimateMonthOut, .tooMany),
        (403, ServerAnswers.estimateNeedsEmail, .needsEmail),
        (429, ServerAnswers.estimateSeatOut, .tooMany),
    ]
    for (status, body, kind) in cases {
        let failure = try #require(APIError.from(status: status, body: Data(body.utf8), retryAfter: nil))
        let said = try decode([String: AnyJSON].self, body)
        #expect(failure.kind == kind, "\(body)")
        #expect(APIError.message(for: failure) == said["error"]?.text, "\(body)")
    }
    let declined = try #require(APIError.from(status: 422, body: Data(ServerAnswers.estimateDeclined.utf8), retryAfter: nil))
    #expect(declined.message == "The AI declined to estimate that. You can enter the meal by hand.")
}

/// Just enough of any JSON value to read an answer's `error` text.
private enum AnyJSON: Decodable {
    case text(String)
    case other

    init(from decoder: any Decoder) throws {
        let value = try decoder.singleValueContainer()
        self = (try? value.decode(String.self)).map(AnyJSON.text) ?? .other
    }

    var text: String? {
        if case .text(let text) = self { return text }
        return nil
    }
}

// ---- the draft: draftFromEstimate

@Test func aPhotosEstimateOpensAsThePageOpensIt() throws {
    let answer = try decode(EstimateAnswer.self, ServerAnswers.estimatePhoto)
    let draft = MealDraft(
        estimate: answer, day: "2026-12-08", slot: "dinner", thumb: thumb, note: "Salmon with rice, roasted asparagus ", weightG: 399.73
    )
    #expect(draft.id == nil)
    #expect(draft.day == "2026-12-08")
    #expect(draft.slot == "dinner")
    #expect(draft.source == .photo)
    #expect(draft.title == "Salmon, rice and asparagus")
    #expect(draft.note == "Salmon with rice, roasted asparagus")
    #expect(draft.photo == .jpeg(thumb))
    #expect(draft.weightG == 399.73)
    #expect(draft.ai == MealDraft.AINote(
        isFood: true, confidence: "medium",
        notes: "The salmon looks about 5 oz beside the fork. A teaspoon of oil is counted for the asparagus, which looks roasted."
    ))
    #expect(draft.comparison == nil)
    #expect(draft.heading == "Check the estimate")
    #expect(draft.saveLabel == "Save meal")
    #expect(draft.items.map(\.grams) == ["142", "158", "96", "4.5"])
    #expect(draft.items.map(\.protein) == ["31", "4.3", "2.1", "0"])
    #expect(try sent(try #require(draft.body())) == #"{"day":"2026-12-08","items":[{"calories":291,"carbs_g":0,"fat_g":18,"grams":142,"name":"Baked salmon fillet","portion":"5 oz","protein_g":31},{"calories":205,"carbs_g":45,"fat_g":0.4,"grams":158,"name":"White rice","portion":"1 cup","protein_g":4.3},{"calories":19,"carbs_g":3.7,"fat_g":0.1,"grams":96,"name":"Roasted asparagus","portion":"6 spears","protein_g":2.1},{"calories":40,"carbs_g":0,"fat_g":4.5,"grams":4.5,"name":"Olive oil","portion":"1 tsp","protein_g":0}],"note":"Salmon with rice, roasted asparagus","slot":"dinner","source":"photo","thumb":"data:image/jpeg;base64,THUMB","title":"Salmon, rice and asparagus"}"#)
}

// Review of #325, follow-up 3: an estimate from words alone has no photo, so it saves as a typed meal
// (`source: image ? "photo" : "manual"`) with `thumb: null`.
@Test func anEstimateFromWordsAloneSavesWithNoPhoto() throws {
    let answer = try decode(EstimateAnswer.self, ServerAnswers.estimateWords)
    let draft = MealDraft(estimate: answer, day: "2026-12-08", slot: "breakfast", thumb: nil, note: "two scrambled eggs on toast", weightG: nil)
    #expect(draft.source == .manual)
    #expect(draft.photo == .none)
    #expect(draft.weightG == nil)
    #expect(draft.heading == "Check the estimate")
    #expect(try sent(try #require(draft.body())) == #"{"day":"2026-12-08","items":[{"calories":182,"carbs_g":2,"fat_g":13.8,"grams":122,"name":"Scrambled eggs","portion":"2 large eggs","protein_g":12.2},{"calories":80,"carbs_g":14,"fat_g":1,"grams":32,"name":"Whole wheat toast","portion":"1 slice","protein_g":4}],"note":"two scrambled eggs on toast","slot":"breakfast","source":"manual","thumb":null,"title":"Scrambled eggs on toast"}"#)
}

@Test func aPhotoWithNoFoodOpensWithOneBlankFood() throws {
    let answer = try decode(EstimateAnswer.self, ServerAnswers.estimateNotFood)
    let draft = MealDraft(estimate: answer, day: "2026-12-08", slot: "lunch", thumb: thumb, note: "", weightG: nil)
    #expect(draft.source == .photo)
    #expect(draft.title == "")
    #expect(draft.items.count == 1)
    #expect(draft.items[0].name == "")
    #expect(draft.items[0].grams == "")
    #expect([draft.items[0].calories, draft.items[0].protein, draft.items[0].carbs, draft.items[0].fat] == ["0", "0", "0", "0"])
    #expect(draft.ai?.isFood == false)
    // Nothing named, so Save sends nothing and says so.
    #expect(draft.body() == nil)
}

@Test func aFoodTheAIGaveNoWeightOpensWithTheWeightEmpty() throws {
    let estimate = Estimate(
        isFood: true, title: "Coffee and a cookie",
        items: [
            MealItem(name: "Black coffee", portion: "1 mug", grams: 0, calories: 5, proteinG: 0.3, carbsG: 0, fatG: 0),
            MealItem(name: "Chocolate chip cookie", portion: "1 large", grams: 40, calories: 196, proteinG: 2.2, carbsG: 26, fatG: 9.6),
        ],
        confidence: "low", notes: "The cookie looks about 4 inches across."
    )
    let answer = EstimateAnswerForTests.make(estimate)
    let draft = MealDraft(estimate: answer, day: "2026-12-08", slot: "snack", thumb: nil, note: "coffee and a cookie", weightG: nil)
    #expect(draft.items.map(\.grams) == ["", "40"])
    #expect(try sent(try #require(draft.body())) == #"{"day":"2026-12-08","items":[{"calories":5,"carbs_g":0,"fat_g":0,"grams":null,"name":"Black coffee","portion":"1 mug","protein_g":0.3},{"calories":196,"carbs_g":26,"fat_g":9.6,"grams":40,"name":"Chocolate chip cookie","portion":"1 large","protein_g":2.2}],"note":"coffee and a cookie","slot":"snack","source":"manual","thumb":null,"title":"Coffee and a cookie"}"#)
}

/// An `EstimateAnswer` with no comparison, read as the server would send it.
private enum EstimateAnswerForTests {
    static func make(_ estimate: Estimate) -> EstimateAnswer {
        func number(_ x: Double?) -> String { x.map(JS.string) ?? "null" }
        let items = estimate.items.map { item in
            #"{"name":"\#(item.name)","portion":"\#(item.portion)","grams":\#(number(item.grams)),"calories":\#(number(item.calories)),"protein_g":\#(number(item.proteinG)),"carbs_g":\#(number(item.carbsG)),"fat_g":\#(number(item.fatG))}"#
        }
        let text = #"{"estimate":{"is_food":\#(estimate.isFood),"title":"\#(estimate.title)","items":[\#(items.joined(separator: ","))],"confidence":"\#(estimate.confidence)","notes":"\#(estimate.notes)"}}"#
        // The answer is read back exactly as built: a test of the builder too.
        return try! JSONDecoder().decode(EstimateAnswer.self, from: Data(text.utf8))
    }
}

// Review of #325, follow-up 3: an admin's estimate is saved linked to its comparison, with the usual
// model's estimate as the one used: what the page sends when the admin picks no other model. The server
// then fills in the comparison's `meal_id` and `picked_model`; without them it would take the meal and
// leave the comparison unlinked.
@Test func anAdminsEstimateIsSavedLinkedToItsComparison() throws {
    let answer = try decode(EstimateAnswer.self, ServerAnswers.estimateAdmin)
    let draft = MealDraft(
        estimate: answer, day: "2026-12-08", slot: "dinner", thumb: thumb, note: "Salmon with rice, roasted asparagus", weightG: 399.73
    )
    #expect(draft.comparison == MealDraft.ComparisonLink(id: 1, pickedModel: "claude-opus-5-5"))
    #expect(try sent(try #require(draft.body())) == #"{"comparison_id":1,"day":"2026-12-08","items":[{"calories":291,"carbs_g":0,"fat_g":18,"grams":142,"name":"Baked salmon fillet","portion":"5 oz","protein_g":31},{"calories":205,"carbs_g":45,"fat_g":0.4,"grams":158,"name":"White rice","portion":"1 cup","protein_g":4.3},{"calories":19,"carbs_g":3.7,"fat_g":0.1,"grams":96,"name":"Roasted asparagus","portion":"6 spears","protein_g":2.1},{"calories":40,"carbs_g":0,"fat_g":4.5,"grams":4.5,"name":"Olive oil","portion":"1 tsp","protein_g":0}],"note":"Salmon with rice, roasted asparagus","picked_model":"claude-opus-5-5","slot":"dinner","source":"photo","thumb":"data:image/jpeg;base64,THUMB","title":"Salmon, rice and asparagus"}"#)

    let words = try decode(EstimateAnswer.self, ServerAnswers.estimateAdminOneFailed)
    let fromWords = MealDraft(estimate: words, day: "2026-12-08", slot: "breakfast", thumb: nil, note: "two scrambled eggs on toast", weightG: nil)
    #expect(try sent(try #require(fromWords.body())) == #"{"comparison_id":2,"day":"2026-12-08","items":[{"calories":182,"carbs_g":2,"fat_g":13.8,"grams":122,"name":"Scrambled eggs","portion":"2 large eggs","protein_g":12.2},{"calories":80,"carbs_g":14,"fat_g":1,"grams":32,"name":"Whole wheat toast","portion":"1 slice","protein_g":4}],"note":"two scrambled eggs on toast","picked_model":"claude-opus-5-5","slot":"breakfast","source":"manual","thumb":null,"title":"Scrambled eggs on toast"}"#)
}

@Test func aSavedMealNeverNamesAComparison() throws {
    // `comparison_id: d.id ? undefined : d.compare?.id`: only a new meal links one.
    var draft = MealDraft(
        estimate: try decode(EstimateAnswer.self, ServerAnswers.estimateAdmin), day: "2026-12-08", slot: "dinner", thumb: thumb,
        note: "", weightG: nil
    )
    draft.id = 4
    let body = try sent(try #require(draft.body()))
    #expect(!body.contains("comparison_id"))
    #expect(!body.contains("picked_model"))
}

// ---- "Ask the AI again": askAgain in viewMeal

/// The photo's estimate as the Log screen opens it: 14.1 oz typed, 399.73 g sent.
private func photoDraft(_ answer: String = ServerAnswers.estimatePhoto) throws -> MealDraft {
    MealDraft(
        estimate: try decode(EstimateAnswer.self, answer), day: "2026-12-08", slot: "dinner", thumb: thumb,
        note: "Salmon with rice, roasted asparagus ", weightG: 399.73, image: Data([0xFF, 0xD8, 0xFF, 0xE0]), weight: "14.1", unit: "oz"
    )
}

/// The request `askAgain()` would send.
private func request(_ draft: MealDraft) throws -> EstimateRequest {
    guard case .send(let request)? = draft.askAgain() else {
        Issue.record("nothing would be sent")
        throw CancellationError()
    }
    return request
}

@Test func askingAgainSendsTheSamePhotoWithTheWordsAndTheWeightAsTheyAreNow() throws {
    var draft = try photoDraft()
    #expect(try sent(try request(draft))
        == #"{"image":"data:image/jpeg;base64,/9j/4A==","note":"Salmon with rice, roasted asparagus","weight_g":399.73}"#)
    // The words go as typed, and the weight in the unit chosen now. Changes to the name and the foods are not sent.
    draft.note = "It is trout "
    draft.weight = "12"
    draft.title = "Fish"
    draft.items.removeLast()
    #expect(try sent(try request(draft)) == #"{"image":"data:image/jpeg;base64,/9j/4A==","note":"It is trout ","weight_g":340.19}"#)
    draft.weightUnit = "g"
    #expect(try request(draft).weightG == 12)
    // The weight taken out: none is sent.
    draft.weight = " "
    #expect(try sent(try request(draft)) == #"{"image":"data:image/jpeg;base64,/9j/4A==","note":"It is trout "}"#)
}

@Test func askingAgainAboutWordsAloneSendsNoPhoto() throws {
    var draft = MealDraft(
        estimate: try decode(EstimateAnswer.self, ServerAnswers.estimateWords), day: "2026-12-08", slot: "breakfast", thumb: nil,
        note: "two scrambled eggs on toast", weightG: nil
    )
    #expect(try sent(try request(draft)) == #"{"image":null,"note":"two scrambled eggs on toast"}"#)
    // With nothing left to ask about the page still sends it, and shows the server's refusal.
    draft.note = ""
    #expect(try sent(try request(draft)) == #"{"image":null,"note":""}"#)
}

@Test func aWeightThatIsNotOneIsSaidAndNothingIsSent() throws {
    var draft = try photoDraft()
    draft.weight = "about 12"
    #expect(draft.askAgain() == .refuse(FoodWeight.notANumber))
    draft.weight = "0"
    #expect(draft.askAgain() == .refuse(FoodWeight.outOfRange))
}

@Test func onlyAnUnsavedEstimateCanBeAskedAboutAgain() throws {
    var draft = try photoDraft()
    draft.id = 4
    #expect(draft.askAgain() == nil)
    #expect(MealDraft.numbers(day: "2026-12-08", slot: "snack", note: "a banana").askAgain() == nil)
}

@Test func theNewEstimateTakesThePlaceOfTheOldOne() throws {
    var draft = try photoDraft(ServerAnswers.estimateAdmin)
    #expect(draft.comparison != nil)
    draft.slot = "lunch"
    draft.title = "Fish"
    draft.items[0].calories = "1"
    draft.note = "two scrambled eggs on toast "
    draft.weight = "12"
    let again = draft.estimatedAgain(try decode(EstimateAnswer.self, ServerAnswers.estimateWords), to: try request(draft))
    // The new estimate's: the name, the foods, what the AI said, and no comparison, as it came with none.
    #expect(again.title == "Scrambled eggs on toast")
    #expect(again.items.map(\.calories) == ["182", "80"])
    #expect(again.ai?.confidence == "high")
    #expect(again.comparison == nil)
    // The person's: the part of the day, the words as typed, the weight, and the photo, still a photo's meal.
    #expect(again.id == nil)
    #expect(again.day == "2026-12-08")
    #expect(again.slot == "lunch")
    #expect(again.note == "two scrambled eggs on toast ")
    #expect(again.weight == "12")
    #expect(again.weightUnit == "oz")
    #expect(again.weightG == 340.19)
    #expect(again.source == .photo)
    #expect(again.photo == .jpeg(thumb))
    #expect(again.image == draft.image)
    // So it can be asked about once more, with the same photo.
    #expect(try request(again) == request(draft))

    // No food seen this time: one blank food, and the photo and words are still there.
    let none = draft.estimatedAgain(try decode(EstimateAnswer.self, ServerAnswers.estimateNotFood), to: try request(draft))
    #expect(none.title == "")
    #expect(none.items.map(\.name) == [""])
    #expect(none.canAskAgain)
    #expect(none.image == draft.image)
}

@Test func theAIsCopyOfThePhotoIsNeverSavedWithTheMeal() throws {
    let body = try sent(try #require(try photoDraft().body()))
    #expect(body.contains(#""thumb":"data:image/jpeg;base64,THUMB""#))
    #expect(!body.contains("/9j/4A=="))
}

@Test func numbersOpensAnEmptyMealOnThatDayAndPart() throws {
    var draft = MealDraft.numbers(day: "2026-12-07", slot: "snack", note: "  half a banana \n")
    #expect(draft.id == nil)
    #expect(draft.day == "2026-12-07")
    #expect(draft.slot == "snack")
    #expect(draft.source == .manual)
    #expect(draft.title == "")
    #expect(draft.note == "half a banana")
    #expect(draft.photo == .none)
    #expect(draft.ai == nil)
    #expect(draft.heading == "New meal")
    #expect(draft.items.count == 1)
    #expect(draft.body() == nil)

    draft.items[0].name = "Banana"
    draft.items[0].calories = "105"
    #expect(try sent(try #require(draft.body())) == #"{"day":"2026-12-07","items":[{"calories":105,"carbs_g":0,"fat_g":0,"grams":null,"name":"Banana","portion":"","protein_g":0}],"note":"half a banana","slot":"snack","source":"manual","thumb":null,"title":"Banana"}"#)
}

// ---- what the screen offers each account: viewCompose

@Test func eachAccountIsOfferedTheAIOrToldWhyNot() throws {
    #expect(LogFood.ai(for: try user(ServerAnswers.meMonthly)) == .estimate(leftLine: "3 of 3 free AI uses left this month."))
    #expect(LogFood.ai(for: try user(ServerAnswers.meMonthlyAfter)) == .estimate(leftLine: "2 of 3 free AI uses left this month."))
    // Only the daily cap applies: no line under the button.
    #expect(LogFood.ai(for: try user(ServerAnswers.meAdmin)) == .estimate(leftLine: nil))
    #expect(LogFood.ai(for: try user(ServerAnswers.me)) == .estimate(leftLine: nil))
    // The locked notice comes before the one for no uses left, though this account has uses left.
    #expect(LogFood.ai(for: try user(ServerAnswers.meNeedsEmail)) == .needsEmail)

    let seat = try user(ServerAnswers.meSeatNoneLeft)
    let seatUses = try #require(seat.ai)
    #expect(LogFood.ai(for: seat) == .out(seatUses))
    let month = try user(ServerAnswers.meMonthlyOut)
    let monthUses = try #require(month.ai)
    #expect(LogFood.ai(for: month) == .out(monthUses))
}

@Test func noUsesLeftIsAlsoTheSharedBudgetSpentOrPaused() throws {
    let spent = try allowance(ServerAnswers.meMonthly, replacing: #""shared_out":false"#, with: #""shared_out":true"#)
    let paused = try allowance(ServerAnswers.meMonthly, replacing: #""paused":false"#, with: #""paused":true"#)
    let left = try #require(try user(ServerAnswers.meMonthly).ai)
    #expect(spent.isOut)
    #expect(paused.isOut)
    #expect(!left.isOut)
}

@Test func theLockedNoticeSaysWhatThisServerCanDo() {
    let mail = LogFood.lockedNotice(mail: true, google: false)
    #expect(mail.heading == "The AI is not on for this account yet")
    #expect(mail.text == "It needs a confirmed email address first. In Settings, add your email address and open the link we send to it.")
    #expect(mail.meanwhile == "Meanwhile you can log by barcode, by typing the numbers, or by logging a past meal again.")
    #expect(mail.offersSettings)

    #expect(LogFood.lockedNotice(mail: true, google: true).text
        == "It needs a confirmed email address or a linked Google account first. In Settings, add your email address and open the link we send to it, or link your Google account.")
    #expect(LogFood.lockedNotice(mail: false, google: true).text == "It needs a linked Google account first. In Settings, link your Google account.")
    let neither = LogFood.lockedNotice(mail: false, google: false)
    #expect(neither.text == "It needs a confirmed email address or a linked Google account, and this server cannot confirm either yet.")
    #expect(!neither.offersSettings)
}

@Test func theLockedNoticeReadsTheAppsOwnGoogleSwitch() throws {
    // The website's Google on and the app's off: Settings in the app cannot link one.
    let websiteOnly = LogFood.lockedNotice(try decode(Config.self, ServerAnswers.configNoGoogleApp))
    #expect(websiteOnly == LogFood.lockedNotice(mail: false, google: false))
    #expect(!websiteOnly.offersSettings)
    #expect(LogFood.lockedNotice(try decode(Config.self, ServerAnswers.configGoogle)) == LogFood.lockedNotice(mail: false, google: true))
    #expect(LogFood.lockedNotice(try decode(Config.self, ServerAnswers.configMailNoGoogle)) == LogFood.lockedNotice(mail: true, google: false))
}

@Test func theOutNoticeSaysWhenTheUsesComeBackInThePhonesTime() throws {
    let month = try #require(try user(ServerAnswers.meMonthlyOut).ai)
    #expect(month.renewsDate == Date(timeIntervalSince1970: 1_798_761_600))
    var given: Date?
    let notice = LogFood.outNotice(month) { date in
        given = date
        return "December 31 at 7:00 PM"
    }
    #expect(given == Date(timeIntervalSince1970: 1_798_761_600))
    #expect(notice.heading == "No AI uses left for now")
    #expect(notice.text == "You have used all 3 of this month's free AI uses. They come back on December 31 at 7:00 PM.")
    #expect(notice.meanwhile == LogFood.meanwhile)

    let seat = try #require(try user(ServerAnswers.meSeatNoneLeft).ai)
    #expect(seat.renewsDate == Date(timeIntervalSince1970: 1_796_774_400))
    #expect(LogFood.outNotice(seat) { _ in "December 8 at 7:00 PM" }.text == "You have used all 10 of today's AI uses. More come on December 8 at 7:00 PM.")
}

@Test func onlyTheFirstDateMarkIsFilledIn() throws {
    // `String.prototype.replace` with a text replaces the first only.
    let twice = try allowance(
        ServerAnswers.meMonthlyOut, replacing: "They come back on {date}.", with: "They come back on {date}, not {date}."
    )
    #expect(twice.outText { _ in "then" } == "You have used all 3 of this month's free AI uses. They come back on then, not {date}.")
    let unreadable = try allowance(ServerAnswers.meMonthlyOut, replacing: "2027-01-01T00:00:00.000Z", with: "soon")
    #expect(unreadable.renewsDate == nil)
    #expect(unreadable.outText { _ in "never used" } == "You have used all 3 of this month's free AI uses. They come back on soon.")
}

@Test func theDayIsNamedWhenItIsNotThePhonesToday() throws {
    let newYork = try #require(TimeZone(identifier: "America/New_York"))
    // Logging on today: nothing to say.
    #expect(LogFood.dayToName("2026-12-08", today: "2026-12-08", in: newYork) == nil)
    // From yesterday on Today, or a Log screen opened before midnight and used the next morning: that
    // day, at its start in the phone's zone, for the app to write as the phone writes a date.
    #expect(LogFood.dayToName("2026-12-07", today: "2026-12-08", in: newYork) == Date(timeIntervalSince1970: 1_796_619_600))
    #expect(LogFood.dayToName("2026-12-31", today: "2027-01-01", in: newYork) == Date(timeIntervalSince1970: 1_798_693_200))
    #expect(LogFood.dayToName("2026-12-01", today: "2026-12-08", in: newYork) == Days.parseDay("2026-12-01", in: newYork))
}

@Test func anEstimateNeedsAPhotoOrWords() {
    #expect(!LogFood.canEstimate(hasPhoto: false, words: ""))
    #expect(!LogFood.canEstimate(hasPhoto: false, words: " \n\u{A0}"))
    #expect(LogFood.canEstimate(hasPhoto: false, words: "eggs"))
    #expect(LogFood.canEstimate(hasPhoto: true, words: ""))
}

// ---- the weight field: weightField

@Test func theWeightFieldSaysWhatWillBeSent() {
    #expect(FoodWeight.fieldLine("", unit: "oz") == nil)
    #expect(FoodWeight.fieldLine("  ", unit: "g") == nil)
    // Grams are sent as typed: nothing to say.
    #expect(FoodWeight.fieldLine("350", unit: "g") == nil)
    #expect(FoodWeight.fieldLine("14.1", unit: "oz") == FoodWeight.FieldLine(text: "= 399.73 g will be sent", isError: false))
    #expect(FoodWeight.fieldLine("14,1", unit: "oz") == FoodWeight.FieldLine(text: "= 399.73 g will be sent", isError: false))
    #expect(FoodWeight.fieldLine("1", unit: "lb") == FoodWeight.FieldLine(text: "= 453.59 g will be sent", isError: false))
    #expect(FoodWeight.fieldLine("about 300", unit: "g") == FoodWeight.FieldLine(text: FoodWeight.notANumber, isError: true))
    #expect(FoodWeight.fieldLine("0", unit: "g") == FoodWeight.FieldLine(text: FoodWeight.outOfRange, isError: true))
    #expect(FoodWeight.fieldLine("45", unit: "lb") == FoodWeight.FieldLine(text: FoodWeight.outOfRange, isError: true))
}

@Test func theUnitIsTheOneThisDeviceUsedLast() {
    #expect(FoodWeight.unitKey == "weightUnit")
    #expect(FoodWeight.savedUnit(nil) == "g")
    #expect(FoodWeight.savedUnit("oz") == "oz")
    #expect(FoodWeight.savedUnit("lb") == "lb")
    #expect(FoodWeight.savedUnit("kg") == "g")
    #expect(FoodWeight.savedUnit("") == "g")
}

// ---- saving

@Test func theNewMealIsSavedAndListedAsTheServerSaysIt() throws {
    let saved = try decode(MealSaved.self, ServerAnswers.mealSavedNew)
    #expect(saved == MealSaved(id: 1, photosRemoved: 0))
    #expect(saved.notice == nil)
    let day = try decode(DayAnswer.self, ServerAnswers.dayAfterLog)
    let meal = try #require(day.meals.first)
    #expect(meal.title == "Salmon, rice and asparagus")
    #expect(meal.source == .photo)
    #expect(meal.slot == "dinner")
    #expect(meal.thumbV == "0Yv7Ab6ohFYKd4A-")
    #expect(Photo.thumbURL(id: meal.id, thumbV: meal.thumbV) == "/api/meals/1/thumb?v=0Yv7Ab6ohFYKd4A-")
}
