const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sessionLength = 8 * 60 * 60;
const passwordIterations = 100_000;

export function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decode(value) {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
}

export function randomSecret(bytes = 32) {
  return encode(crypto.getRandomValues(new Uint8Array(bytes)));
}

function hmacKey(secret, usage) {
  const key = decode(secret);
  if (key.length !== 32) throw new Error("Invalid secret");
  return crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function stretch(password, salt) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", salt: decode(salt), iterations: passwordIterations,
  }, key, 256);
}

export async function passwordHash(password, pepper) {
  const salt = randomSecret(16);
  const key = await hmacKey(pepper, "sign");
  const verifier = await crypto.subtle.sign("HMAC", key, await stretch(password, salt));
  return { salt, verifier: encode(new Uint8Array(verifier)) };
}

export async function passwordMatches(password, saved, pepper) {
  const key = await hmacKey(pepper, "verify");
  return crypto.subtle.verify("HMAC", key, decode(saved.verifier), await stretch(password, saved.salt));
}

export async function newSession(district, authVersion, secret) {
  const expires = Math.floor(Date.now() / 1000) + sessionLength;
  const payload = encode(encoder.encode(JSON.stringify({ district, authVersion, expires })));
  const key = await hmacKey(secret, "sign");
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return payload + "." + encode(new Uint8Array(signature));
}

function cookieFields(request) {
  const secure = new URL(request.url).protocol === "https:";
  return secure
    ? { name: "__Host-roster_session", suffix: "; Secure" }
    : { name: "roster_session", suffix: "" };
}

export function sessionCookie(request, token = "") {
  const { name, suffix } = cookieFields(request);
  const age = token ? sessionLength : 0;
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${suffix}`;
}

export async function readSession(request, secret) {
  const { name } = cookieFields(request);
  const cookies = request.headers.get("Cookie")?.split(/;\s*/) ?? [];
  const token = cookies.find(c => c.startsWith(name + "="))?.slice(name.length + 1);
  if (!token || token.length > 512 || !/^[\w-]+\.[\w-]+$/.test(token)) return null;

  const [payload, signature] = token.split(".");
  const key = await hmacKey(secret, "verify");
  try {
    if (!await crypto.subtle.verify("HMAC", key, decode(signature), encoder.encode(payload))) return null;
    const session = JSON.parse(decoder.decode(decode(payload)));
    return session.expires > Math.floor(Date.now() / 1000) ? session : null;
  } catch {
    return null;
  }
}
