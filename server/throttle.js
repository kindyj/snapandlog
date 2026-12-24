// Slows the guessing of passwords and of the invite code, and shares out the work of hashing
// passwords. It answers three questions: whose request is this, have they (or has this name)
// failed too often lately, and have they had too many passwords hashed lately. It keeps its
// counts in memory, so a restart forgets them.

import { BlockList, isIP } from "node:net";
import { passedOriginCheck } from "./origin.js";

// The addresses Cloudflare's edge servers call from, as published at
// https://www.cloudflare.com/ips-v4 and /ips-v6 (read 2026-12-01). If Cloudflare adds a range
// that is missing here, visitors arriving through it are counted together under the edge
// server's address, which is how everyone was counted before this list existed.
const CLOUDFLARE_RANGES = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18",
  "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17",
  "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32",
  "2a06:98c0::/29", "2c0f:f248::/32",
];
const family = (address) => (isIP(address) === 6 ? "ipv6" : "ipv4");
const cloudflare = new BlockList();
for (const range of CLOUDFLARE_RANGES) {
  const [address, bits] = range.split("/");
  cloudflare.addSubnet(address, Number(bits), family(address));
}

/**
 * The IP address in a forwarded-address entry, or null when there is none. Azure's front end
 * can write the entry as "1.2.3.4:5678" or "[2001:db8::1]:5678"; the port is a new number on
 * every connection, so it must never become part of what failures are counted against.
 */
export function bareAddress(text) {
  let s = String(text ?? "").trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  const withPort = /^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(s);
  if (bracketed) s = bracketed[1];
  else if (withPort) s = withPort[1];
  if (/^::ffff:/i.test(s) && isIP(s.slice(7)) === 4) s = s.slice(7); // IPv4 written as IPv6
  return isIP(s) ? s : null;
}

/**
 * What failures are counted against for one address. An IPv4 address is itself. An IPv6
 * address is its /64, because one home or one rented server is handed a whole /64 and could
 * otherwise use a fresh address for every guess. With `bits` 48, the /48 around it instead, or
 * null for IPv4.
 */
function countedAs(address, bits = 64) {
  if (isIP(address) !== 6) return bits === 64 ? address : null;
  const [head, tail] = address.toLowerCase().split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups.slice(0, bits / 16).map((g) => parseInt(g, 16).toString(16)).join(":")}::/${bits}`;
}

/**
 * Whose request this is: { key, via, wide }. `wide` is the IPv6 /48 the visitor's /64 is in, or
 * null for IPv4: one person can be given a whole /48, so a count that a flood from many /64s
 * must not get around is kept by it too. `req.ip` must be the address of whatever connected
 * to the last proxy this server trusts (Azure's front end in production), or of the socket
 * when there is no proxy.
 *
 * The site sits behind Cloudflare, so that address is usually a Cloudflare edge server and
 * says nothing about the visitor. Cloudflare names the visitor in CF-Connecting-IP, and
 * replaces anything a visitor put in that header themselves. The header is believed only
 * when the request really came from a Cloudflare address and passed the origin check
 * (origin.js): the server can also be reached directly, and there a visitor could write any
 * address they liked in it. With ORIGIN_SECRET set, only a request that carried this site's
 * secret passes, so the address is one this site's own zone wrote; with it unset every request
 * passes, as before #367. With ORIGIN_CHECK=report a request without the secret is served but
 * does not pass. A request that does not pass, or never met the check (a route mounted before
 * it), is counted by the address it came from.
 */
export function clientAddress(req) {
  const peer = bareAddress(req.ip);
  if (!peer) return { key: `unknown ${req.ip}`, via: "unknown", wide: null };
  if (passedOriginCheck(req) && cloudflare.check(peer, family(peer))) {
    const visitor = bareAddress(req.get("cf-connecting-ip"));
    if (visitor) return { key: countedAs(visitor), via: "cloudflare", wide: countedAs(visitor, 48) };
  }
  return { key: countedAs(peer), via: "direct", wide: countedAs(peer, 48) };
}

const WINDOW_MS = 15 * 60 * 1000;
const ADDRESS_MAX = 10; // failures from one address before it is shut out for the window
const NAME_FREE = 5; // wrong passwords for one name before waits begin
const NAME_WAIT_MAX_S = 60;

/**
 * Two counts of failures.
 *
 * By address: ten failures in 15 minutes and the address is refused until the 15 minutes
 * are up. This is what limits one person guessing at many names, or at the invite code.
 *
 * By account name: after five wrong passwords for a name, each further one makes the next
 * try for that name wait (1, 2, 4 ... up to 60 seconds), whatever address it comes from.
 * This is what limits a guesser who has many addresses. It is a wait and not a lock-out, so
 * that someone hammering on a name can delay its owner by a minute at most. The count is
 * forgotten 15 minutes after the last wrong password, or when the right one is given.
 */
export function createThrottle({ now = Date.now } = {}) {
  const addresses = new Map(); // key -> { first, count }
  const names = new Map(); // lower-case name -> { count, last, until }
  // Copied into a string of its own: V8 can make a short slice a view onto the long string it
  // was cut from, and the map would then keep all of that string alive for 15 minutes.
  const nameKey = (name) => Buffer.from(String(name).trim().toLowerCase().slice(0, 64)).toString();
  const liveName = (name) => {
    const entry = names.get(nameKey(name));
    return entry && now() - entry.last <= WINDOW_MS ? entry : null;
  };

  function sweep() {
    for (const [key, entry] of addresses) if (now() - entry.first > WINDOW_MS) addresses.delete(key);
    for (const [key, entry] of names) if (now() - entry.last > WINDOW_MS) names.delete(key);
  }
  setInterval(sweep, 60 * 1000).unref();

  return {
    sweep,
    size: () => addresses.size + names.size,

    addressBlocked(key) {
      const entry = addresses.get(key);
      if (entry && now() - entry.first > WINDOW_MS) addresses.delete(key);
      else if (entry && entry.count >= ADDRESS_MAX) return true;
      return false;
    },
    addressFailed(key) {
      const entry = addresses.get(key) ?? { first: now(), count: 0 };
      entry.count += 1;
      addresses.set(key, entry);
    },
    /** Takes back one failure, for a sign-in counted before its password was checked that turned out right. */
    addressForgiven(key) {
      const entry = addresses.get(key);
      if (entry && entry.count > 0) entry.count -= 1;
    },

    /** Seconds until this name may be tried again; 0 when it may be tried now. */
    nameWait(name) {
      const entry = liveName(name);
      return entry && entry.until > now() ? Math.ceil((entry.until - now()) / 1000) : 0;
    },
    nameFailed(name) {
      const entry = liveName(name) ?? { count: 0, last: 0, until: 0 };
      entry.count += 1;
      entry.last = now();
      const over = entry.count - NAME_FREE;
      if (over > 0) entry.until = now() + Math.min(NAME_WAIT_MAX_S, 2 ** (over - 1)) * 1000;
      names.set(nameKey(name), entry);
    },
    nameCleared(name) {
      names.delete(nameKey(name));
    },
  };
}

/**
 * Counts the password hashes it is told of (countHash in server/app.js) for each visitor, whatever
 * came of them: a hash costs the server the same whether the password was right or wrong. It is not
 * told of the second hash of a sign-in that makes an old hash again. Kept by the visitor's key and,
 * for IPv6, by the /48 around it, as clientAddress gives them. The 15 minutes run from the first
 * hash counted, as for the failures by address above.
 */
export function createHashCount({ perVisitor, perNetwork, now = Date.now }) {
  const counts = new Map(); // visitor key, or IPv6 /48 -> { first, n }
  const live = (key) => {
    const entry = counts.get(key);
    return entry && now() - entry.first <= WINDOW_MS ? entry : null;
  };
  function sweep() {
    for (const key of counts.keys()) if (!live(key)) counts.delete(key);
  }
  setInterval(sweep, 60 * 1000).unref();

  return {
    sweep,
    size: () => counts.size,
    /** True when this visitor, or the /48 they are in, may start no more hashes for now. */
    full({ key, wide }) {
      return (live(key)?.n ?? 0) >= perVisitor || (wide !== null && (live(wide)?.n ?? 0) >= perNetwork);
    },
    add({ key, wide }) {
      for (const k of wide === null ? [key] : [key, wide]) {
        const entry = live(k) ?? { first: now(), n: 0 };
        entry.n += 1;
        counts.set(k, entry);
      }
    },
  };
}
