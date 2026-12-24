// The admin's screens: the food labels people have reported (labelsCard, at the end), and the free AI
// program's (card, issue #65): its numbers, this month's free spend against the
// budget, who holds each seat and when it lapses, the waiting line in order, and a seat given or
// taken by hand. The server sends this file to an admin's session only (GET /admin.js) and the page
// loads it with import() when an admin opens Settings (adminModuleCard in public/app.js), so the
// page everyone else loads holds nothing of the program. Every route it
// calls checks the role again on the server.
//
// The page passes in what it needs: h (builds an element; text always as text nodes), api (one
// request, the page's own) and render (draws the screen again). No inline script or style: the
// page's Content-Security-Policy has none, and this uses the page's own classes.

let report = null; // GET /api/admin/program's answer
let busy = false; // a request is out
let error = "";
let form = null; // the five numbers as typed, until saved
let giveId = ""; // the account id typed to give a seat to
let labels = null; // GET /api/admin/labels' answer
let labelsBusy = false;
let labelsError = "";

/** Forgets everything, when the page forgets the account signed in (forgetAccountData). */
export function forget() {
  report = null;
  busy = false;
  error = "";
  form = null;
  giveId = "";
  labels = null;
  labelsBusy = false;
  labelsError = "";
}

const money = (usd) => `$${usd.toFixed(2)}`;
const heldCount = (n) => `${n} held ${n === 1 ? "call" : "calls"}`;
const when = (iso) => new Date(iso).toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const FIELDS = [
  ["seat_count", "Seats", "0", "1000", "1"],
  ["seat_daily", "AI uses a day with a seat", "0", "100", "1"],
  ["free_monthly", "Free AI uses a month without one", "0", "100", "1"],
  ["lapse_days", "Days without a meal or weight before a seat lapses", "8", "365", "1"],
  ["budget_usd", "Monthly budget for the free uses ($)", "0", "100000", "0.01"],
];
const formFrom = (s) => ({ ...s, budget_usd: (s.budget_cents / 100).toFixed(2) });

/** The admin screen, as one card. */
export function card({ h, api, render }) {
  // `drawn` is false only for the first load, which starts while the screen is being drawn and so
  // must not draw it again until its answer is in.
  const send = async (method, url, body, drawn = true) => {
    busy = true;
    error = "";
    if (drawn) render();
    try {
      report = await api(method, url, body);
      form = null;
    } catch (err) {
      // A save of fewer lapse days that ends seats at once (#291): the server says how many and
      // saves only when sent that count back, so it asks again if the count has changed meanwhile.
      // Cancel saves nothing and keeps the numbers as typed.
      const ends = err.data?.ends_seats;
      if (ends) {
        const changed = body.ends_seats ? "The number has changed since you were asked. " : "";
        if (confirm(`${changed}${err.message} Save anyway?`)) return send(method, url, { ...body, ends_seats: ends });
      } else if (!err.stale) error = err.message;
    }
    busy = false;
    render();
  };
  if (!report && !busy && !error) send("GET", "/api/admin/program", undefined, false);
  if (!report) {
    return h(
      "div",
      { class: "card stack" },
      h("strong", {}, "Free AI program"),
      error ? [h("div", { class: "error" }, error), h("button", { type: "button", onclick: () => send("GET", "/api/admin/program") }, "Try again")] : h("div", { class: "muted" }, "Loading…"),
    );
  }

  const r = report;
  const f = (form ??= formFrom(r.settings));
  const save = (e) => {
    e.preventDefault();
    const numbers = Object.fromEntries(FIELDS.filter(([k]) => k !== "budget_usd").map(([k]) => [k, Number(f[k])]));
    send("PUT", "/api/admin/program", { ...numbers, budget_cents: Math.round(Number(f.budget_usd) * 100) });
  };
  const take = (who) => {
    if (confirm(`Take the seat of ${who.name} (account ${who.id})? They will not be put back in the line until you give them one.`)) {
      send("DELETE", `/api/admin/seats/${who.id}`);
    }
  };
  const give = (id) => send("POST", `/api/admin/seats/${id}`);
  const s = r.spend;
  const letGo = () => {
    if (confirm(`Let go of ${heldCount(s.releasable_calls)} (${money(s.releasable_usd)})? Do this only after checking this month's real spend in the Anthropic Console.`)) {
      send("POST", "/api/admin/held/release");
    }
  };

  return h(
    "div",
    { class: "card stack" },
    h("strong", {}, "Free AI program"),
    h(
      "div",
      { class: "muted small" },
      r.launched_at
        ? `Started ${when(r.launched_at)}, when the app first ran with open sign-up.`
        : "Not started. It starts the first time the app runs with open sign-up: every account there is then (admins aside) gets a seat.",
    ),
    error && h("div", { class: "error", role: "alert" }, error),
    r.warning && h("div", { class: "error", role: "alert" }, r.warning),

    h("strong", {}, `Free spend in ${r.month} (UTC)`),
    s.fault
      ? h(
          "div",
          { class: "error" },
          r.launched_at
            ? `Cannot be counted: ${s.fault}. Free uses are stopped until it can.`
            : `Cannot be counted: ${s.fault}. Nothing is stopped before the program starts; once it starts, free uses stop until it can.`,
        )
      : [
          h("div", {}, `${money(s.usd)} of ${money(s.budget_usd)} spent on ${s.calls} free ${s.calls === 1 ? "call" : "calls"}.`),
          s.held_calls > 0 &&
            h(
              "div",
              {},
              `Held: ${money(s.held_usd)} on ${heldCount(s.held_calls)} whose cost is not known, each at the most it could cost: ` +
                "under way, ended with no answer (a timeout, a lost connection, a restart), or answered with token counts the app could not believe. " +
                "A held call counts against the budget until the month ends, or until you let go of it.",
            ),
          s.held_calls > 0 &&
            h(
              "div",
              { class: "stack" },
              h(
                "div",
                { class: "muted small" },
                s.releasable_calls
                  ? `${heldCount(s.releasable_calls)} (${money(s.releasable_usd)}) began over ${s.release_minutes} minutes ago and ${s.releasable_calls === 1 ? "is" : "are"} over: ` +
                      "the app will not learn what they cost. Before you let go of them, check this month's real spend in the Anthropic Console: a call that timed out " +
                      "may still have been billed, one answered with counts the app could not believe was, and once you let go of it the budget no longer counts it. " +
                      "Each stays one of its account's uses."
                  : `None has been held for over ${s.release_minutes} minutes yet, so none can be let go of.`,
              ),
              s.releasable_calls > 0 && h("button", { type: "button", disabled: busy, onclick: letGo }, `Let go of ${heldCount(s.releasable_calls)}`),
            ),
          r.released && h("div", { class: "muted small", role: "status" }, `Let go of ${heldCount(r.released.calls)} (${money(r.released.usd)}).`),
        ],

    h(
      "form",
      { class: "stack", onsubmit: save },
      ...FIELDS.map(([key, label, min, max, step]) =>
        h(
          "label",
          {},
          label,
          h("input", {
            type: "number", inputmode: step === "1" ? "numeric" : "decimal", min, max, step, required: true, value: String(f[key]),
            oninput: (e) => (f[key] = e.target.value),
          }),
        ),
      ),
      h("div", { class: "muted small" }, "Saved numbers take effect at once. A lower seat count puts nobody out: seats are not given again until fewer are held."),
      h("button", { class: "primary", type: "submit", disabled: busy }, "Save the numbers"),
      r.ended_seats > 0 && h("div", { class: "muted small", role: "status" }, `Saved. ${r.ended_seats === 1 ? "1 seat" : `${r.ended_seats} seats`} ended.`),
    ),

    h("strong", {}, `Seats held: ${r.holders.length} of ${r.settings.seat_count}`),
    r.holders.length
      ? r.holders.map((who) =>
          h(
            "div",
            { class: "row" },
            h(
              "div",
              { class: "grow" },
              h("div", {}, `${who.name} (account ${who.id})`),
              h(
                "div",
                { class: "muted small" },
                `Given ${when(who.since)} (${who.how === "line" ? "from the line" : who.how === "admin" ? "by hand" : "at the start"}). ` +
                  `Lapses ${when(who.lapses_at)} without a meal or weight.` +
                  (who.warned ? " Sent the email that it is about to lapse." : "") +
                  (who.told ? "" : " Has not seen the message yet."),
              ),
            ),
            h("button", { type: "button", disabled: busy, onclick: () => take(who) }, "Take"),
          ),
        )
      : h("div", { class: "muted small" }, "Nobody holds a seat."),

    h("strong", {}, `Waiting line: ${r.line_total}`),
    h("div", { class: "muted small" }, "Accounts with no seat that saved a meal or weight within the lapse period and may use the AI, longest waiting first. A free seat goes to the first."),
    r.line.length
      ? r.line.map((w, i) =>
          h(
            "div",
            { class: "row" },
            h("div", { class: "grow" }, h("div", {}, `${i + 1}. ${w.name} (account ${w.id})`), h("div", { class: "muted small" }, `Waiting since ${when(w.waiting_since)}`)),
            h("button", { type: "button", disabled: busy || !r.launched_at, onclick: () => give(w.id) }, "Give a seat"),
          ),
        )
      : h("div", { class: "muted small" }, "Nobody is waiting."),
    r.line_total > r.line.length && h("div", { class: "muted small" }, `And ${r.line_total - r.line.length} more.`),

    h(
      "form",
      {
        class: "row",
        onsubmit: (e) => {
          e.preventDefault();
          give(giveId.trim());
        },
      },
      h("input", {
        class: "grow", type: "text", inputmode: "numeric", pattern: "[0-9]+", required: true, placeholder: "Account id",
        "aria-label": "The id of the account to give a seat to", value: giveId, oninput: (e) => (giveId = e.target.value),
      }),
      h("button", { type: "submit", disabled: busy || !r.launched_at }, "Give a seat"),
    ),
  );
}

/**
 * The food labels people have reported, as one card. Each stays shown to others until it is removed
 * here; removed, it stays the numbers of the person who saved it and nobody else is shown it.
 */
export function labelsCard({ h, api, render }) {
  // `drawn` as in card's send.
  const send = async (method, url, drawn = true) => {
    labelsBusy = true;
    labelsError = "";
    if (drawn) render();
    try {
      labels = await api(method, url);
    } catch (err) {
      if (!err.stale) labelsError = err.message;
    }
    labelsBusy = false;
    render();
  };
  const load = (drawn) => send("GET", "/api/admin/labels", drawn);
  if (!labels && !labelsBusy && !labelsError) load(false);
  const called = (l) => (l.brand ? `${l.name} (${l.brand})` : l.name);
  const remove = (l) => {
    if (confirm(`Remove ${called(l)}, barcode ${l.barcode}? Nobody else will be shown it. The person who saved it keeps it for themselves. This cannot be undone.`)) {
      send("DELETE", `/api/admin/labels/${l.id}`);
    }
  };
  return h(
    "div",
    { class: "card stack" },
    h("strong", {}, labels ? `Reported labels: ${labels.total}` : "Reported labels"),
    h("div", { class: "muted small" }, "Numbers one person saved from a label, which another person who scanned the barcode reported. They are still shown to others until you remove them."),
    labelsError && h("div", { class: "error", role: "alert" }, labelsError),
    !labels && !labelsError && h("div", { class: "muted" }, "Loading…"),
    labels?.labels.length === 0 && h("div", { class: "muted small" }, "None."),
    labels?.labels.map((l) =>
      h(
        "div",
        { class: "row" },
        h(
          "div",
          { class: "grow", style: "overflow-wrap:anywhere" },
          h("div", {}, called(l)),
          h(
            "div",
            { class: "muted small" },
            `Barcode ${l.barcode}. Per 100 ${l.unit}: ${Math.round(l.kcal_100g)} kcal, protein ${l.protein_100g} g, carbs ${l.carbs_100g} g, fat ${l.fat_100g} g.` +
              (l.serving_text ? ` Serving: ${l.serving_text}.` : ""),
          ),
          h("div", { class: "muted small" }, `${l.reports} ${l.reports === 1 ? "report" : "reports"}, the last at ${l.last_reported_at} UTC`),
        ),
        h("button", { class: "danger", type: "button", disabled: labelsBusy, onclick: () => remove(l) }, "Remove"),
      ),
    ),
    labels && labels.total > labels.labels.length && h("div", { class: "muted small" }, `And ${labels.total - labels.labels.length} more.`),
    h("button", { type: "button", class: "wide", disabled: labelsBusy, onclick: () => load() }, "Check again"),
  );
}
