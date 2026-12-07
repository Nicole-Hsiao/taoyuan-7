import { categories, districts, friendTypes, limits, minimumPasswordLength, openness, overviewLogin, situations } from "../public/schema.mjs";
import { newSession, passwordHash, passwordMatches, readSession, sessionCookie } from "./auth.mjs";

const maxBodyBytes = 16_384;
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
  });
}

async function readBody(request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json" || !request.body) {
    throw new RequestError(400, "請提供 JSON 資料。");
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBodyBytes) {
      await reader.cancel();
      throw new RequestError(413, "內容太長，請縮短後再試。");
    }
    text += decoder.decode(value, { stream: true });
  }

  let body;
  try {
    body = JSON.parse(text + decoder.decode());
  } catch {
    throw new RequestError(400, "資料格式有誤。");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new RequestError(400, "資料格式有誤。");
  }
  return body;
}

async function load(env, district) {
  const file = await env.ROSTERS.get(district + ".json");
  if (!file) return null;
  const data = await file.json();
  if (data.schema !== 1 || !data.auth?.version || !Array.isArray(data.records)) {
    throw new Error("Unexpected roster format");
  }
  return { data, etag: file.etag };
}

function save(env, district, data, etag) {
  return env.ROSTERS.put(district + ".json", JSON.stringify(data), {
    onlyIf: etag ? { etagMatches: etag } : new Headers({ "If-None-Match": "*" }),
    httpMetadata: { contentType: "application/json", cacheControl: "no-store" },
  });
}

function signedOut() {
  return new RequestError(401, "請重新登入。");
}

function credentials(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= limits.password;
}

async function limitPasswordAttempts(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const result = await env.PASSWORD_LIMIT.limit({ key: ip });
  if (!result.success) throw new RequestError(429, "密碼嘗試過於頻繁，請稍後再試。");
}

function overviewAuth(env) {
  try {
    const auth = JSON.parse(env.OVERVIEW_AUTH || "null");
    if (typeof auth?.version !== "string" || !auth.version ||
        typeof auth.salt !== "string" || !/^[\w-]{22}$/.test(auth.salt) ||
        typeof auth.verifier !== "string" || !/^[\w-]{43}$/.test(auth.verifier)) return null;
    return auth;
  } catch {
    return null;
  }
}

async function login(request, env) {
  await limitPasswordAttempts(request, env);
  const { district, password } = await readBody(request);
  if (!credentials(password)) throw new RequestError(400, "請輸入密碼。");

  const auth = overviewAuth(env);
  if (auth && await passwordMatches(password, auth, env.PASSWORD_PEPPER)) {
    return loginResponse(request, env, overviewLogin, { auth, records: [] });
  }

  const wrongPassword = new RequestError(401, "密碼有誤，請再試一次。");
  if (district === overviewLogin) {
    if (!auth) throw new RequestError(503, "全區密碼尚未設定。");
    throw wrongPassword;
  }
  if (typeof district !== "string" || !Object.hasOwn(districts, district)) {
    throw new RequestError(400, "請選擇登入區域。");
  }

  const current = await load(env, district);
  if (current) {
    if (!await passwordMatches(password, current.data.auth, env.PASSWORD_PEPPER)) throw wrongPassword;
    return loginResponse(request, env, district, current.data);
  }

  const initial = JSON.parse(env.INITIAL_PASSWORDS || "{}")[district];
  if (!initial) throw new RequestError(503, "此區的初始密碼尚未設定。");
  if (!await passwordMatches(password, initial, env.PASSWORD_PEPPER)) throw wrongPassword;

  const data = { schema: 1, auth: { ...initial, version: crypto.randomUUID() }, records: [] };
  if (await save(env, district, data)) return loginResponse(request, env, district, data);

  const created = await load(env, district);
  if (!created || !await passwordMatches(password, created.data.auth, env.PASSWORD_PEPPER)) throw wrongPassword;
  return loginResponse(request, env, district, created.data);
}

async function loginResponse(request, env, district, data) {
  const token = await newSession(district, data.auth.version, env.SESSION_SECRET);
  return json({ district, records: data.records }, 200, { "Set-Cookie": sessionCookie(request, token) });
}

async function authorized(env, session) {
  if (!session || !Object.hasOwn(districts, session.district)) throw signedOut();
  const stored = await load(env, session.district);
  if (stored?.data.auth.version !== session.authVersion) throw signedOut();
  return stored;
}

async function authorizeRead(env, session) {
  if (session.district !== overviewLogin) return authorized(env, session);
  const auth = overviewAuth(env);
  if (!auth || auth.version !== session.authVersion) throw signedOut();
  return null;
}

async function overview(env, session) {
  const own = await authorizeRead(env, session);
  const rows = await Promise.all(Object.keys(districts).map(async district => {
    const stored = district === session.district ? own : await load(env, district);
    const counts = Object.fromEntries(Object.keys(categories).map(category => [category, 0]));
    for (const record of stored?.data.records ?? []) {
      if (!record.deletedAt && Object.hasOwn(counts, record.category)) counts[record.category]++;
    }
    return { district, counts };
  }));
  return json({ districts: rows });
}

async function overviewRecords(env, session, district, category) {
  const own = await authorizeRead(env, session);
  if (!Object.hasOwn(districts, district) || !Object.hasOwn(categories, category)) {
    throw new RequestError(404, "找不到此區域或名單類別。");
  }
  const stored = district === session.district ? own : await load(env, district);
  const records = (stored?.data.records ?? [])
    .filter(record => !record.deletedAt && record.category === category)
    .map(({ date, name, contact, notes, friendType = "", situation, openness }) => category === "friend"
      ? { date, name, contact, notes, friendType, situation, openness }
      : { date, name, contact, notes });
  return json({ records });
}

async function changePassword(request, env, session) {
  await limitPasswordAttempts(request, env);
  const { currentPassword, newPassword } = await readBody(request);
  if (!credentials(currentPassword) || !credentials(newPassword) || newPassword.length < minimumPasswordLength) {
    throw new RequestError(400, `請輸入目前密碼，並使用至少 ${minimumPasswordLength} 字元的新密碼。`);
  }
  if (currentPassword === newPassword) throw new RequestError(400, "請使用不同於目前密碼的新密碼。");

  const { data, etag } = await authorized(env, session);
  if (!await passwordMatches(currentPassword, data.auth, env.PASSWORD_PEPPER)) {
    throw new RequestError(400, "目前密碼有誤。");
  }

  const auth = { ...await passwordHash(newPassword, env.PASSWORD_PEPPER), version: crypto.randomUUID() };
  if (!await save(env, session.district, { ...data, auth }, etag)) {
    throw new RequestError(409, "此區資料剛更新，請重新送出變更密碼。");
  }
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(request) });
}

function field(value, limit, required = false) {
  if (value === undefined && !required) return "";
  if (typeof value !== "string" || value.length > limit || (required && !value.trim())) {
    throw new RequestError(400, "請確認姓名已填寫，且各欄位長度符合限制。");
  }
  return value.trim();
}

function dateField(value) {
  if (value === "" || value === undefined) return "";
  const date = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(value + "T00:00:00Z")
    : null;
  if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value || value.startsWith("0000")) {
    throw new RequestError(400, "日期格式有誤。");
  }
  return value;
}

function choices(value, allowed) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > allowed.length || value.some(item => !allowed.includes(item))) {
    throw new RequestError(400, "請使用表單內提供的選項。");
  }
  return allowed.filter(item => value.includes(item));
}

function fields(body, category, existingFriendType = "") {
  const record = {
    date: dateField(body.date),
    name: field(body.name, limits.name, true),
    contact: field(body.contact, limits.contact),
    notes: field(body.notes, limits.notes),
  };
  if (category === "friend") {
    const { friendType = existingFriendType } = body;
    if (friendType !== "" && !friendTypes.includes(friendType)) {
      throw new RequestError(400, "請使用表單內提供的福音朋友類別。");
    }
    record.friendType = friendType;
    record.situation = choices(body.situation, situations);
    record.openness = choices(body.openness, openness);
  }
  return record;
}

function applyChange(records, action, body, id) {
  const existing = records.find(record => record.id === id);

  if (action === "create") {
    const { category } = body;
    if (typeof category !== "string" || !Object.hasOwn(categories, category)) {
      throw new RequestError(400, "請選擇名單類別。");
    }
    const values = fields(body, category);
    if (existing) {
      const previous = { friendType: "", ...existing };
      if (!existing.deletedAt && existing.category === category &&
          Object.entries(values).every(([key, value]) => JSON.stringify(previous[key]) === JSON.stringify(value))) {
        return records;
      }
      throw new RequestError(409, "這筆名單已新增或變更，請重新整理。");
    }
    return [{ id, category, ...values, revision: crypto.randomUUID(), deletedAt: null }, ...records];
  }

  if (!existing) throw new RequestError(404, "找不到這筆名單。");
  if (existing.revision !== body.revision) throw new RequestError(409, "這筆名單已更新，請查看最新內容再操作。");
  const fromHistory = action === "restore" || action === "purge";
  if (Boolean(existing.deletedAt) !== fromHistory) {
    throw new RequestError(409, "這筆名單的狀態已變更，請重新整理。");
  }
  if (action === "purge") return records.filter(record => record.id !== id);

  const values = action === "edit" ? fields(body, existing.category, existing.friendType) : {};
  const updated = { ...existing, ...values, deletedAt: null, revision: crypto.randomUUID() };
  if (action === "remove") {
    updated.deletedAt = new Date().toISOString();
    updated.removalReason = field(body.removalReason, limits.notes);
  } else if (action === "restore") {
    delete updated.removalReason;
  }
  return records.map(record => record.id === id ? updated : record);
}

async function updateRecords(request, env, session, action, pathId) {
  const body = await readBody(request);
  const id = action === "create" ? body.id : pathId;
  if (typeof id !== "string" || !uuidPattern.test(id)) throw new RequestError(400, "名單編號有誤。");

  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, etag } = await authorized(env, session);
    const records = applyChange(data.records, action, body, id);
    if (records === data.records || await save(env, session.district, { ...data, records }, etag)) {
      return json({ records }, action === "create" ? 201 : 200);
    }
  }
  throw new RequestError(409, "其他人正在更新本區名單，請稍後重試。");
}

async function api(request, env, url) {
  const { method } = request;
  const path = url.pathname;
  if (method !== "GET" && request.headers.get("Origin") !== url.origin) {
    throw new RequestError(403, "請從網站頁面操作。");
  }
  if (path === "/api/login" && method === "POST") return login(request, env);
  if (path === "/api/logout" && method === "POST") {
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(request) });
  }

  const session = await readSession(request, env.SESSION_SECRET);
  if (!session) throw signedOut();
  if (path === "/api/records" && method === "GET") {
    const own = await authorizeRead(env, session);
    return json({ district: session.district, records: own?.data.records ?? [] });
  }
  if (path === "/api/overview" && method === "GET") return overview(env, session);
  const overviewPath = /^\/api\/overview\/([a-z0-9]+)\/([a-z]+)$/.exec(path);
  if (overviewPath && method === "GET") {
    const [, district, category] = overviewPath;
    return overviewRecords(env, session, district, category);
  }
  if (session.district === overviewLogin) throw new RequestError(403, "全區登入僅可查看名單。");
  if (path === "/api/password" && method === "POST") return changePassword(request, env, session);
  if (path === "/api/records" && method === "POST") return updateRecords(request, env, session, "create");

  const recordPath = /^\/api\/records\/([a-f0-9-]+)(?:\/(restore|permanent))?$/.exec(path);
  if (recordPath) {
    const [, id, operation] = recordPath;
    if (method === "POST" && operation === "restore") return updateRecords(request, env, session, "restore", id);
    if (method === "DELETE" && operation === "permanent") return updateRecords(request, env, session, "purge", id);
    if (method === "PUT" && !operation) return updateRecords(request, env, session, "edit", id);
    if (method === "DELETE" && !operation) return updateRecords(request, env, session, "remove", id);
  }
  throw new RequestError(404, "找不到此功能。");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      if (request.method === "GET" || request.method === "HEAD") {
        url.protocol = "https:";
        return Response.redirect(url, 308);
      }
      return json({ error: "請使用 HTTPS 連線。" }, 403);
    }
    if (!/^\/api(?:\/|$)/.test(url.pathname)) return env.ASSETS.fetch(request);

    try {
      return await api(request, env, url);
    } catch (error) {
      if (error instanceof RequestError) return json({ error: error.message }, error.status);
      return json({ error: "系統暫時無法讀取或儲存名單，請稍後重試。" }, 503);
    }
  },
};
