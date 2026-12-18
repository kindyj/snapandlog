// The few W3C WebDriver commands run.mjs needs, sent with fetch to the Appium server on the
// Device Farm host. No client library: nothing to install on the host and nothing to audit.

export const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

export class Session {
  /** Starts a session. The server's --default-capabilities name the device and Safari. */
  static async start(base, alwaysMatch) {
    const res = await fetch(`${base}/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ capabilities: { alwaysMatch, firstMatch: [{}] } }),
    });
    const json = await res.json();
    if (!res.ok || json.value?.error) throw new Error(`new session: ${json.value?.error}: ${String(json.value?.message).slice(0, 400)}`);
    return new Session(base, json.value.sessionId);
  }

  constructor(base, id) {
    this.base = base;
    this.id = id;
  }

  /**
   * One command. `secret: true` marks a command whose body carries a secret: Appium is asked to
   * mask it in its log (the X-Appium-Is-Sensitive header), and an error never repeats the server's
   * message, which may quote what was sent.
   */
  async cmd(method, path, body, { secret = false } = {}) {
    const headers = { "content-type": "application/json" };
    if (secret) headers["X-Appium-Is-Sensitive"] = "true";
    const res = await fetch(`${this.base}/session/${this.id}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({ value: { error: `HTTP ${res.status}`, message: "" } }));
    if (!res.ok || json.value?.error) {
      const why = secret ? "(the server's message is withheld: the command carried a secret)" : String(json.value?.message).slice(0, 400);
      const err = new Error(`${method} ${path.replace(/\/element\/[^/]+/, "/element/<id>")}: ${json.value?.error} ${why}`);
      err.code = json.value?.error;
      throw err;
    }
    return json.value;
  }

  url(address) { return this.cmd("POST", "/url", { url: address }); }
  title() { return this.cmd("GET", "/title"); }
  timeouts(t) { return this.cmd("POST", "/timeouts", t); }
  screenshot() { return this.cmd("GET", "/screenshot"); }
  source() { return this.cmd("GET", "/source"); }
  contexts() { return this.cmd("GET", "/contexts"); }
  context(name) { return this.cmd("POST", "/context", { name }); }
  quit() { return fetch(`${this.base}/session/${this.id}`, { method: "DELETE" }).catch(() => {}); }

  /** Runs a script in the page. `secret: true` when an argument is one. */
  exec(script, args = [], opts) { return this.cmd("POST", "/execute/sync", { script, args }, opts); }

  async find(using, value) { return (await this.cmd("POST", "/element", { using, value }))[ELEMENT]; }
  css(selector) { return this.find("css selector", selector); }
  xpath(path) { return this.find("xpath", path); }
  text(id) { return this.cmd("GET", `/element/${id}/text`); }
  click(id) { return this.cmd("POST", `/element/${id}/click`, {}); }
  type(id, text, opts) { return this.cmd("POST", `/element/${id}/value`, { text }, opts); }

  /** Waits for `fn` to return something truthy, trying every `every` ms; a thrown "no such element" counts as not yet. */
  async waitFor(what, fn, { timeout = 30_000, every = 500 } = {}) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      try {
        const value = await fn();
        if (value) return value;
      } catch (err) {
        if (err.code !== "no such element" && err.code !== "stale element reference") throw err;
        last = err;
      }
      await new Promise((r) => setTimeout(r, every));
    }
    throw new Error(`timed out after ${timeout} ms waiting for ${what}${last ? ` (${last.code})` : ""}`);
  }
}
