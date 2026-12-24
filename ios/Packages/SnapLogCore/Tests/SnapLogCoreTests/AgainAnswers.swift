/// Logging a past meal again: the real server's answers (#31, C1), printed on 2026-12-19 by `createApp` from
/// server/app.js at commit 2c6fe4a, run in memory on 127.0.0.1 with the AI stubbed, and asked as the app
/// asks (`Snaplog-App-Version: 1.0` and a bearer token), as ServerAnswers.swift says. None is changed. The
/// stir fry's photo is Fixtures/log-answers/meal-photo.jpg, so its tag is the one there.
/// ios/SnapAndLogUITests/Fixtures/again-answers holds the same answers for the UI tests. The two `page...`
/// bodies are not the server's: they are what the page's own `pickAgain` and `scaledItems`, run in Node on
/// `recentFew`, give its Add to send.
extension ServerAnswers {
    /// GET /api/meals/recent: three meals, newest first. The oatmeal has no weights (its portions say none), the stir fry has a weight for each food and a photo, and the cookies have none saved but a weight in the portion ("2 cookies (about 45 g each)").
    static let recentFew = #"{"meals":[{"id":3,"day":"2026-12-07","title":"Oatmeal with honey","note":"","source":"manual","slot":"breakfast","thumb_v":null,"has_thumb":false,"items":[{"name":"Oatmeal, cooked","portion":"1 cup","grams":null,"calories":166,"protein_g":5.9,"carbs_g":28.1,"fat_g":3.6},{"name":"Honey","portion":"1 tbsp","grams":null,"calories":64,"protein_g":0.1,"carbs_g":17.3,"fat_g":0}]},{"id":2,"day":"2026-12-06","title":"Chicken stir fry","note":"","source":"photo","slot":"dinner","thumb_v":"0Yv7Ab6ohFYKd4A-","has_thumb":true,"items":[{"name":"Chicken breast","portion":"150 g","grams":150,"calories":248,"protein_g":46.5,"carbs_g":0,"fat_g":5.4},{"name":"Broccoli","portion":"1 cup (91 g)","grams":91,"calories":31,"protein_g":2.5,"carbs_g":6,"fat_g":0.3},{"name":"White rice, cooked","portion":"1 cup","grams":158,"calories":205,"protein_g":4.3,"carbs_g":44.5,"fat_g":0.4}]},{"id":1,"day":"2026-12-05","title":"Chocolate chip cookies","note":"","source":"manual","slot":"snack","thumb_v":null,"has_thumb":false,"items":[{"name":"Chocolate chip cookie","portion":"2 cookies (about 45 g each)","grams":null,"calories":420,"protein_g":5,"carbs_g":56,"fat_g":20}]}],"more":false}"#
    /// GET /api/meals/recent?q=stir.
    static let recentStir = #"{"meals":[{"id":2,"day":"2026-12-06","title":"Chicken stir fry","note":"","source":"photo","slot":"dinner","thumb_v":"0Yv7Ab6ohFYKd4A-","has_thumb":true,"items":[{"name":"Chicken breast","portion":"150 g","grams":150,"calories":248,"protein_g":46.5,"carbs_g":0,"fat_g":5.4},{"name":"Broccoli","portion":"1 cup (91 g)","grams":91,"calories":31,"protein_g":2.5,"carbs_g":6,"fat_g":0.3},{"name":"White rice, cooked","portion":"1 cup","grams":158,"calories":205,"protein_g":4.3,"carbs_g":44.5,"fat_g":0.4}]}],"more":false}"#
    /// 400 to GET /api/meals/recent?q=a%00b: a control character.
    static let recentControlCharacter = #"{"error":"q has a control character."}"#
    /// 400 to GET /api/meals/recent with a q of 101 characters.
    static let recentTooLong = #"{"error":"Too big: expected string to have <=100 characters"}"#
    /// POST /api/meals, 201: the stir fry logged again at 300 g with thumb_from, its photo copied.
    static let savedAgain = #"{"id":4,"photos_removed":0}"#
    /// GET /api/days/2026-12-08 after it: the copy, with the photo's tag (the same bytes, so the same tag).
    static let dayAfterAgain = #"{"day":"2026-12-08","calorie_goal":2000,"protein_goal_g":null,"protein_goal_own":false,"plan":null,"meals":[{"id":4,"day":"2026-12-08","title":"Chicken stir fry","note":"","source":"manual","slot":"dinner","thumb_v":"0Yv7Ab6ohFYKd4A-","has_thumb":true,"items":[{"name":"Chicken breast","portion":"113 g","grams":112.8,"calories":186,"protein_g":35,"carbs_g":0,"fat_g":4.1},{"name":"Broccoli","portion":"68 g","grams":68.4,"calories":23,"protein_g":1.9,"carbs_g":4.5,"fat_g":0.2},{"name":"White rice, cooked","portion":"119 g","grams":118.8,"calories":154,"protein_g":3.2,"carbs_g":33.5,"fat_g":0.3}]}],"storage_full":false}"#
    /// 404 to POST /api/meals with thumb_from naming another person's meal.
    static let thumbFromNotTheirs = #"{"error":"Meal not found."}"#
    /// Not the server's: the body the page's Add sends for the stir fry at 300 g, on 2026-12-08 at dinner (pickAgain and scaledItems run in Node on recentFew).
    static let pageStirFryAt300 = #"{"day":"2026-12-08","source":"manual","slot":"dinner","title":"Chicken stir fry","note":"","items":[{"name":"Chicken breast","portion":"113 g","grams":112.8,"calories":186,"protein_g":35,"carbs_g":0,"fat_g":4.1},{"name":"Broccoli","portion":"68 g","grams":68.4,"calories":23,"protein_g":1.9,"carbs_g":4.5,"fat_g":0.2},{"name":"White rice, cooked","portion":"119 g","grams":118.8,"calories":154,"protein_g":3.2,"carbs_g":33.5,"fat_g":0.3}],"thumb_from":2}"#
    /// Not the server's: the same for the oatmeal at 0.5, at breakfast.
    static let pageOatmealAtHalf = #"{"day":"2026-12-08","source":"manual","slot":"breakfast","title":"Oatmeal with honey","note":"","items":[{"name":"Oatmeal, cooked","portion":"0.5 × 1 cup","grams":null,"calories":83,"protein_g":3,"carbs_g":14.1,"fat_g":1.8},{"name":"Honey","portion":"0.5 × 1 tbsp","grams":null,"calories":32,"protein_g":0.1,"carbs_g":8.7,"fat_g":0}]}"#
}
