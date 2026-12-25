// Every field an iPhone form can hold has somewhere to say so. A `Held` sentence is drawn only by the
// `HeldLine` of its field, so a field with no line holds the form back in silence: nothing shows, nothing
// scrolls, and VoiceOver is sent words that are not on the screen. Nothing in the compiler catches that.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../ios/", import.meta.url);
/**
 * A Swift file without its whole-line `//` comments, so that a line or a case named only in one of those
 * does not count. Trailing and block comments are still read (#108).
 */
const read = (path) =>
  readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n").replace(/^\s*\/\/.*$/gm, "");

const core = "Packages/SnapLogCore/Sources/SnapLogCore/";
const app = "SnapAndLog/";
const views = `${app}Features/`;

/**
 * Each form that holds a field: the view that keeps the `Held`, the type it is a `Held` of, where that
 * type's enum is declared and after what, the files that draw its lines, and the cases it can never hold,
 * each with why.
 */
const forms = [
  { view: "Auth/SignInView", held: "PasswordSignUpForm.Field", in: `${core}PasswordSignUp.swift`, after: "struct PasswordSignUpForm" },
  {
    view: "Auth/ForgotPasswordView", held: "PasswordSignUpForm.Field", in: `${core}PasswordSignUp.swift`, after: "struct PasswordSignUpForm",
    never: { name: "the form has an address only", password: "the same", code: "the same" },
  },
  { view: "Auth/GoogleSignUpView", held: "GoogleSignUpForm.Field", in: `${core}GoogleSignIn.swift`, after: "struct GoogleSignUpForm" },
  {
    view: "Auth/AppleSignUpView", held: "AppleSignUpForm.Field", in: `${core}AppleSignIn.swift`, after: "struct AppleSignUpForm",
    never: { name: "the name may be empty" },
  },
  { view: "Settings/EmailCard", held: "EmailAddressForm.Field", in: `${core}EmailAddress.swift`, after: "struct EmailAddressForm" },
  {
    view: "Settings/GoalCard", held: "GoalForm.Field", in: `${core}CalorieGoal.swift`, after: "struct GoalForm",
    never: { sex: "a menu, refused in Safari's words" },
  },
  { view: "Settings/RenameCard", held: "AccountRenameForm.Field", in: `${core}AccountRename.swift`, after: "struct AccountRenameForm" },
  { view: "Settings/DeleteAccountCard", held: "Missing", in: `${views}Settings/DeleteAccountCard.swift`, after: "struct DeleteAccountCard" },
  { view: "Label/LabelViews", held: "LabelForm.Field", in: `${core}NutritionLabel.swift`, after: "struct LabelForm" },
  {
    view: "Barcode/ProductEditView", held: "ProductEditForm.Field", in: `${core}ProductEdit.swift`, after: "struct ProductEditForm",
    never: { servingG: "the serving may be empty" },
  },
  {
    view: "Barcode/BarcodeView", held: "Field", in: `${views}Barcode/BarcodeView.swift`, after: "struct BarcodeView",
    never: { amount: "held by the amount screen", label: "held by the label's form" },
  },
  {
    view: "Barcode/ProductAmountView", held: "BarcodeView.Field", in: `${views}Barcode/BarcodeView.swift`, after: "struct BarcodeView",
    never: { typed: "held by the scan screen", label: "held by the label's form" },
  },
  { view: "Again/AgainAmountView", held: "Missing", in: `${views}Again/AgainAmountView.swift`, after: "struct AgainAmountView" },
  {
    view: "Log/LogFoodView", held: "Field", in: `${views}Log/LogFoodView.swift`, after: "struct LogFoodView",
    never: { weight: "may be empty; one that is not a weight is said above the button" },
  },
  { view: "UseUp/UseUpView", held: "UseUpDraft.Field", in: `${core}UseUpDraft.swift`, after: "struct UseUpDraft" },
  {
    view: "Weight/WeightView", held: "WeightField", in: `${views}Weight/WeightEditorView.swift`, after: "",
    drawnIn: ["Weight/WeightView", "Weight/WeightEditorView"],
  },
];

/** The case names of the first `enum` named by the last part of `held` that follows `after`. */
function cases({ held, in: file, after }) {
  const source = read(file);
  const name = held.split(".").pop();
  const from = source.indexOf(after);
  assert.ok(from >= 0, `${after} is in ${file}`);
  const body = new RegExp(`enum ${name}\\b[^{]*\\{([^}]*)\\}`).exec(source.slice(from));
  assert.ok(body, `enum ${name} is in ${file}`);
  return [...body[1].matchAll(/^\s*case (.+)$/gm)].flatMap((line) =>
    line[1].replace(/\([^)]*\)/g, "").split(",").map((one) => one.trim()),
  );
}

test("every form that holds a field is listed here", () => {
  const holding = readdirSync(new URL(app, root), { recursive: true })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path.endsWith(".swift") && path !== "Shared/HeldForm.swift")
    .filter((path) => /@State private var held: Held</.test(read(app + path)))
    .sort();
  assert.deepEqual(holding, forms.map((form) => `Features/${form.view}.swift`).sort());
  for (const form of forms) {
    assert.ok(read(`${views}${form.view}.swift`).includes(`var held: Held<${form.held}>?`), `${form.view} holds a ${form.held}`);
  }
});

for (const form of forms) {
  test(`${form.view} draws a line for every field it can hold`, () => {
    const drawn = (form.drawnIn ?? [form.view]).map((view) => read(`${views}${view}.swift`)).join("\n");
    const all = cases(form);
    assert.ok(all.length > 0, "the enum has cases");
    const never = Object.keys(form.never ?? {});
    for (const one of never) assert.ok(all.includes(one), `${one} is a case of ${form.held}`);
    const lines = all.filter((one) => new RegExp(`HeldLine\\(held, at: \\.${one}\\b`).test(drawn));
    assert.deepEqual(lines, all.filter((one) => !never.includes(one)));
  });
}
