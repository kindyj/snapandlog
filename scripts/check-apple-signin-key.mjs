// Asks Apple whether a Sign in with Apple key works, for scripts/set-apple-signin-key.ps1, which runs
// it before it saves the key. It uses the server's own code (server/apple.js), so a key this takes is
// one the server takes.
//
//     node scripts/check-apple-signin-key.mjs <the .p8 file> <Key ID> <Team ID> <bundle id>
//
// Prints one line and exits 0 when Apple takes the key, 1 when the key or an id is wrong, and 2 when
// that could not be learned. Never prints anything of the key, nor what Apple gives for it.
import { readFileSync } from "node:fs";
import { appleSigninKey, makeAppleTokens } from "../server/apple.js";

const [file, keyId, teamId, clientId] = process.argv.slice(2);
const [code, line] = await check();
console.log(line);
process.exitCode = code;

async function check() {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    return [1, `The file could not be read (${err.code ?? "error"}).`];
  }
  const privateKey = appleSigninKey(text);
  if (!privateKey) return [1, "The file is not a Sign in with Apple private key (a .p8 file from developer.apple.com)."];
  try {
    await makeAppleTokens({ clientId, teamId, keyId, privateKey }).checkKey();
    return [0, "Apple takes the key."];
  } catch (err) {
    return / invalid_client\.$/.test(err.message)
      ? [1, "Apple does not take this key with this Key ID, Team ID and bundle id (invalid_client)."]
      : [2, `Apple did not say whether it takes the key. ${err.message}`];
  }
}
