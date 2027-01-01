import assert from "node:assert/strict";
import module from "node:module";
import { test } from "node:test";
import util from "node:util";
import { fakeAnalyzer, fakeFoodLookup, fakeLabelReader } from "../server/analyze.js";
import { strictContext } from "../server/app-helpers.js";
import { openDb } from "../server/db.js";

// createApp's ctx (server/app.js) is what each area's module is given, and each module's register
// function destructures what it uses from it in its parameter list. Wrapped by strictContext, a name
// ctx does not hold, missing or misspelt, throws there, when createApp calls the register function,
// instead of being undefined until a request reaches the line that uses it.

test("a name ctx holds reads as it is, whatever its value; one it does not hold throws, naming it", () => {
  let late;
  const ctx = strictContext({ db: "the db", off: undefined, none: null, get late() { return late; } });
  late = "set after ctx was built";
  assert.equal(ctx.db, "the db");
  assert.equal(ctx.off, undefined);
  assert.equal(ctx.none, null);
  assert.equal(ctx.late, "set after ctx was built", "a getter is read when the name is");
  assert.throws(() => ctx.dbb, { message: /createApp's ctx holds no "dbb"/ });
});

test("a register function that takes a name ctx does not hold throws when it is called, a default for it too", () => {
  const ctx = strictContext({ db: "the db", limits: {} });
  const registerHolds = (app, { db, limits }) => [db, limits];
  assert.deepEqual(registerHolds(null, ctx), ["the db", {}]);
  const registerLacks = (app, { db, limit }) => [db, limit];
  assert.throws(() => registerLacks(null, ctx), { message: /holds no "limit"/ });
  const registerDefault = (app, { db, mail = null }) => [db, mail];
  assert.throws(() => registerDefault(null, ctx), { message: /holds no "mail"/ });
});

test("a getter for a const not declared yet throws its own ReferenceError, as it does on a plain object", () => {
  const ctx = strictContext({ get early() { return notYet; } });
  assert.throws(() => ctx.early, ReferenceError);
  const notYet = "declared";
  assert.equal(ctx.early, "declared");
});

test("symbols, in, keys, a spread, inspection, printing, await and JSON read ctx as a plain object, never throwing", async () => {
  const ctx = strictContext({ db: "the db", get late() { return 2; } });
  for (const symbol of [Symbol.iterator, Symbol.toPrimitive, Symbol.toStringTag, util.inspect.custom]) assert.equal(ctx[symbol], undefined, String(symbol));
  assert.equal("missing" in ctx, false);
  assert.deepEqual(Object.keys(ctx), ["db", "late"]);
  assert.deepEqual({ ...ctx }, { db: "the db", late: 2 });
  const { db, ...rest } = ctx;
  assert.deepEqual([db, rest], ["the db", { late: 2 }]);
  // Printed as Node prints any proxy of the object: as the object (22), or as Proxy(the object) (26).
  const printed = util.inspect(new Proxy({ db: "the db", get late() { return 2; } }, {}));
  assert.ok(printed.includes("{ db: 'the db', late: [Getter] }"), printed);
  assert.equal(util.inspect(ctx), printed);
  assert.equal(util.format("%s|%j", ctx, ctx), `${printed}|{"db":"the db","late":2}`);
  assert.match(util.format("%o", ctx), /^Proxy \[/, "%o shows the proxy and its target");
  assert.equal(String(ctx), "[object Object]");
  assert.equal(`${ctx}`, "[object Object]");
  assert.equal(JSON.stringify(ctx), `{"db":"the db","late":2}`);
  assert.equal(await ctx, ctx, "not taken for a promise");
  assert.equal(ctx.hasOwnProperty("db"), true);
});

// Through createApp itself: a copy of server/app.js of its own (the query in its address makes it a
// module apart from the one the rest of this file loads) is given a stand-in for
// ./feedback-routes.js, whose registerFeedback takes the names ctx holds, or one more. Nothing in
// server/ changes for it: the stand-in is put in by a module resolve hook, for those copies only.
const STAND_INS = {
  holds: "export function registerFeedback(app, { db, limits, now, refuseWhenFull }) {}",
  lacks: "export function registerFeedback(app, { db, limits, now, refuseWhenFull, notInCtx }) {}",
};
const HOOKS = `
let standIns;
export function initialize(data) {
  standIns = data;
}
export function resolve(specifier, context, next) {
  const copy = /\\/server\\/app\\.js\\?strict-context=(\\w+)$/.exec(context.parentURL ?? "")?.[1];
  if (copy && specifier === "./feedback-routes.js") return { url: standIns[copy], shortCircuit: true };
  return next(specifier, context);
}`;
const dataUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;

test("createApp throws, naming the name, when an area's register function takes one its ctx does not hold", async () => {
  const data = Object.fromEntries(Object.entries(STAND_INS).map(([copy, source]) => [copy, dataUrl(source)]));
  if (module.registerHooks) {
    const { initialize, resolve } = await import(dataUrl(HOOKS));
    initialize(data);
    module.registerHooks({ resolve });
  } else {
    module.register(dataUrl(HOOKS), import.meta.url, { data }); // an older Node, such as 22.13, has only this
  }
  const build = ({ createApp }) =>
    createApp({
      db: openDb(":memory:"), analyze: fakeAnalyzer, lookupFood: fakeFoodLookup, lookupBarcode: async () => null, readLabel: fakeLabelReader,
      mailTickMs: 86_400_000, seatTickMs: 86_400_000,
    });
  const app = build(await import(new URL("../server/app.js?strict-context=holds", import.meta.url)));
  app.locals.stopMail();
  app.locals.stopSeats();
  const lacks = await import(new URL("../server/app.js?strict-context=lacks", import.meta.url));
  assert.throws(() => build(lacks), { message: /^createApp's ctx holds no "notInCtx": add it where ctx is built in server\/app\.js/ });
});
