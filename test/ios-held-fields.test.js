// Every field an iPhone form can hold has somewhere to say so. A `Held` sentence is drawn only by the
// `HeldLine` of its field, so a field with no line holds the form back in silence: nothing shows, nothing
// scrolls, and VoiceOver is sent words that are not on the screen. Nothing in the compiler catches that.
//
// A line counts only where its field is: in the same view, and under the same `if`, `else` and `case`
// branches (kindyj/snapandlog#108). This reads the text of the Swift files, not the compiled views. It
// does not see where a line is within those (in a sheet's closure, say), a modifier that hides it, or a
// condition made without `if` or `switch`. It can miss an `if` or `switch` whose condition goes on to
// another line, unless the break is at a comma or an operator, and it can misread a raw string
// (`#"..."#`) that has a quote inside.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const root = new URL("../ios/", import.meta.url);

/**
 * Swift source with its comments blanked (`//`, and `/* *\/`, which nests), and a second copy with the
 * insides of its strings blanked too, for counting braces. Both keep every position.
 */
function blanked(source) {
  const code = [...source];
  const bare = [...source];
  const blank = (to, i) => {
    if (to[i] !== "\n") to[i] = " ";
  };
  let i = 0;
  const string = () => {
    const quote = source.startsWith('"""', i) ? '"""' : '"';
    i += quote.length;
    while (i < source.length && !source.startsWith(quote, i)) {
      if (source.startsWith("\\(", i)) {
        i += 2;
        swift(true);
      } else {
        const long = source[i] === "\\" ? 2 : 1;
        for (let k = 0; k < long; k += 1) blank(bare, i + k);
        i += long;
      }
    }
    i += quote.length;
  };
  const comment = () => {
    const line = source.startsWith("//", i);
    let depth = 0;
    while (i < source.length && !(line && source[i] === "\n")) {
      const step = !line && (source.startsWith("/*", i) ? 1 : source.startsWith("*/", i) ? -1 : 0);
      for (let k = 0; k < (step ? 2 : 1); k += 1) {
        blank(code, i);
        blank(bare, i);
        i += 1;
      }
      depth += step || 0;
      if (step === -1 && depth === 0) return;
    }
  };
  const swift = (inString) => {
    let open = 0;
    while (i < source.length) {
      if (source.startsWith("//", i) || source.startsWith("/*", i)) comment();
      else if (source[i] === '"') string();
      else {
        if (source[i] === "(") open += 1;
        if (source[i] === ")") open -= 1;
        i += 1;
        if (inString && open < 0) return;
      }
    }
  };
  swift(false);
  return { code: code.join(""), bare: bare.join("") };
}

const files = new Map();
/** A Swift file as `blanked` leaves it, with its brace blocks. */
function read(path) {
  if (!files.has(path)) {
    const { code, bare } = blanked(readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n"));
    files.set(path, { code, bare, blocks: blocks(bare) });
  }
  return files.get(path);
}

/** Each `{ }` of a file, with what kind of thing opens it. */
function blocks(bare) {
  const all = [];
  const open = [];
  let from = 0;
  for (const { 0: brace, index } of bare.matchAll(/[{}]/g)) {
    if (brace === "{") {
      const header = bare.slice(from, index);
      // A condition that goes on to the next line is read as one line.
      const last = header
        .trimEnd()
        .replace(/([,&|=<>(\[+*/-])[ \t]*\n\s*/g, "$1 ")
        .replace(/\n\s*(?=&&|\|\||[=!<>]=|[)\]])/g, " ")
        .split("\n")
        .pop();
      const type = /\b(?:struct|class|enum|extension)\s+(\w+)[^\n]*$/.exec(last);
      const member = /\bfunc\s+(\w+)[^]*$/.exec(header) ?? /\bvar\s+(\w+)\s*:[^=\n]*$/.exec(last);
      const branch = /(?:^|\s)(?:if|switch)\s[^\n]*$|\belse\s*$/.test(last);
      const kind = type ? "type" : member ? "member" : branch ? "branch" : "other";
      const block = { open: index, close: bare.length, kind, name: (type ?? member)?.[1], switches: /(?:^|\s)switch\s/.test(last) };
      all.push(block);
      open.push(block);
    } else if (open.length) {
      open.pop().close = index;
    }
    from = index + 1;
  }
  return all;
}

/**
 * Where on screen position `at` of a file is drawn: its view, then each `if`, `else` and `case` it is
 * under. A property or a function of a view is drawn wherever the view names it, so those places are
 * given in its stead. One or more places, each a string.
 */
function places(file, at, seen = new Set()) {
  const around = file.blocks.filter((block) => block.open < at && at < block.close);
  const from = around.findLastIndex((block) => block.kind === "type" || block.kind === "member");
  const inside = around.slice(from + 1).flatMap((block) => {
    if (block.switches) {
      const cases = [...file.bare.slice(block.open, at).matchAll(/^\s*(case\b[^\n]*?|default\s*):/gm)];
      return [`${block.open} ${cases.at(-1)?.[1]}`];
    }
    return block.kind === "branch" ? [String(block.open)] : [];
  });
  const owner = around[from];
  if (!owner) return [inside.join(" > ")];
  // Every view has a `body`, so a place starts with the types it is in.
  const types = around.slice(0, from + 1).filter((block) => block.kind === "type");
  const view = types.at(-1);
  const within = types.map((block) => block.name);
  if (owner.kind === "type") return [[...within, ...inside].join(" > ")];
  if (owner.name === "body") return [[...within, owner.name, ...inside].join(" > ")];
  const named = new RegExp(`(?:^|[{;:])[ \\t]*(${owner.name})(?=[ \\t]*(?:\\(|$|[};.]))`, "gm");
  const uses = seen.has(owner.open)
    ? []
    : [...file.bare.matchAll(named)]
        .map((use) => use.index + use[0].length - owner.name.length)
        .filter((use) => view && view.open < use && use < view.close && !(owner.open < use && use < owner.close));
  if (!uses.length) return [[...within, owner.name, ...inside].join(" > ")];
  const then = new Set([...seen, owner.open]);
  return uses.flatMap((use) => places(file, use, then)).map((place) => [place, ...inside].join(" > "));
}

const core = "Packages/SnapLogCore/Sources/SnapLogCore/";
const app = "SnapAndLog/";
const views = `${app}Features/`;

/**
 * Each form that holds a field: the view that keeps the `Held`, the type it is a `Held` of, where that
 * type's enum is declared and after what, the files that draw its fields and lines, and the cases it can
 * never hold, each with why. `keptAs` is the name the view keeps the `Held` under, where it is not `held`.
 * `fields` is how a field is found where it names no case of its own (`fieldOf`).
 */
const forms = [
  { view: "Auth/SignInView", held: "PasswordSignUpForm.Field", in: `${core}PasswordSignUp.swift`, after: "struct PasswordSignUpForm" },
  {
    view: "Auth/ForgotPasswordView", held: "PasswordSignUpForm.Field", in: `${core}PasswordSignUp.swift`, after: "struct PasswordSignUpForm",
    never: { name: "the form has an address only", password: "the same", code: "the same" },
    fields: { email: /\.focused\(\$focused\)/ },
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
  {
    view: "Settings/DeleteAccountCard", held: "Missing", in: `${views}Settings/DeleteAccountCard.swift`, after: "struct DeleteAccountCard",
    fields: { password: /\.focused\(\$passwordFocused\)/ },
  },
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
  {
    view: "Again/AgainAmountView", held: "Missing", in: `${views}Again/AgainAmountView.swift`, after: "struct AgainAmountView",
    fields: { amount: /\.focused\(\$focused\)/ },
  },
  {
    view: "Log/LogFoodView", held: "Field", in: `${views}Log/LogFoodView.swift`, after: "struct LogFoodView",
    never: { weight: "may be empty; one that is not a weight is said above the button" },
  },
  { view: "Log/LogFoodView", keptAs: "photoFailure", held: "PhotoLine", in: `${views}Log/LogFoodView.swift`, after: "struct LogFoodView", fields: { photo: /^\s*photoSection$/ } },
  { view: "UseUp/UseUpView", held: "UseUpDraft.Field", in: `${core}UseUpDraft.swift`, after: "struct UseUpDraft" },
  {
    view: "Weight/WeightView", held: "WeightField", in: `${views}Weight/WeightEditorView.swift`, after: "",
    drawnIn: ["Weight/WeightView", "Weight/WeightEditorView"],
    // The size is a number or a menu, in `sizeInput`'s two cases; the line is under both.
    fields: { size: /sizeInput\(kind\)/ },
  },
];

/**
 * How the control of the field `one` is written: it takes the cursor as `.one` or `.form(.one)`, a day's
 * button names it, or a helper that makes a field is given it.
 */
const fieldOf = (one) =>
  new RegExp(`(?:(?:equals|field): (?:\\.form\\()?|dayButton\\(|(?:textField|numberField)\\([^\\n]*, )\\.${one}\\b`);

/** The case names of the first `enum` named by the last part of `held` that follows `after`. */
function cases({ held, in: file, after }) {
  const source = read(file).code;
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
  const swift = readdirSync(new URL(app, root), { recursive: true })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path.endsWith(".swift") && path !== "Shared/HeldForm.swift");
  const kept = [];
  for (const path of swift) {
    const { code } = read(app + path);
    assert.doesNotMatch(code, /\bvar\s+\w+\s*=\s*Held\b/, `${path} keeps a Held without writing its type`);
    for (const { index } of code.matchAll(/\bHeld</g)) {
      const line = code.slice(code.lastIndexOf("\n", index) + 1, code.indexOf("\n", index));
      // A view is handed the `Held` of a listed one with `let`; every other mention keeps one.
      const handed = /^\s*let held: Held<([\w.]+)>\?$/.exec(line);
      if (handed) {
        assert.ok(forms.some((form) => form.held === handed[1] && form.drawnIn?.includes(path.slice("Features/".length, -6))), `${path}: ${line.trim()}`);
        continue;
      }
      const state = /^\s*@State private var (\w+): Held<([\w.]+)>\?$/.exec(line);
      assert.ok(state, `${path} mentions a Held in a way this test does not read: ${line.trim()}`);
      kept.push(`${path} ${state[1]} ${state[2]}`);
    }
  }
  assert.deepEqual(kept.sort(), forms.map((form) => `Features/${form.view}.swift ${form.keptAs ?? "held"} ${form.held}`).sort());
});

for (const form of forms) {
  const keptAs = form.keptAs ?? "held";
  test(`${form.view} draws a line, where the field is, for every field ${keptAs} can name`, () => {
    const drawn = (form.drawnIn ?? [form.view]).map((view) => read(`${views}${view}.swift`));
    const found = (pattern) =>
      drawn.flatMap((file, n) =>
        // Without the insides of strings, where a line or a field is only words.
        [...file.bare.matchAll(new RegExp(pattern.source, "gm"))].flatMap((match) =>
          places(file, match.index + match[0].search(/\S/)).map((place) => `${n}: ${place}`),
        ),
      );
    const all = cases(form);
    assert.ok(all.length > 0, "the enum has cases");
    const never = Object.keys(form.never ?? {});
    for (const one of never) assert.ok(all.includes(one), `${one} is a case of ${form.held}`);
    for (const one of all) {
      const lines = new Set(found(new RegExp(`HeldLine\\(${keptAs}, at: \\.${one}\\b`)));
      if (never.includes(one)) {
        assert.equal(lines.size, 0, `.${one} is listed as never held, and has a line`);
        continue;
      }
      assert.ok(lines.size > 0, `.${one} has a line`);
      const fields = found(form.fields?.[one] ?? fieldOf(one));
      assert.ok(fields.length > 0, `the field of .${one} is found`);
      for (const field of fields) assert.ok(lines.has(field), `.${one} has its line where its field is (${field})`);
    }
  });
}
