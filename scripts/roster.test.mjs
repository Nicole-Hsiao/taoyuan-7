import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../worker/index.mjs";
import { districts, overviewLogin } from "../public/schema.mjs";
import { demoOverviewPassword, demoPasswords, localBindings } from "./local.mjs";

const origin = "https://roster.example";

function send(env, path, { method = "GET", cookie = "", body, from = origin, ip = "192.0.2.1" } = {}) {
  const headers = { Cookie: cookie, Origin: from, "CF-Connecting-IP": ip };
  if (body) headers["Content-Type"] = "application/json";
  return worker.fetch(new Request(origin + "/api" + path, {
    method, headers, body: body && JSON.stringify(body),
  }), env);
}

async function logIn(env, district, password = demoPasswords[district], ip) {
  const response = await send(env, "/login", {
    method: "POST", body: { district, password }, ip,
  });
  assert.equal(response.status, 200);
  const header = response.headers.get("Set-Cookie");
  assert.match(header, /^__Host-roster_session=.+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure$/);
  return header.split(";")[0];
}

test("district credentials, secure session, and password rotation preserve district isolation", async () => {
  const env = await localBindings();
  const other = await logIn(env, "fuxing");
  const cookie = await logIn(env, "puding1");
  const second = await logIn(env, "puding1");
  assert.equal((await send(env, "/records")).status, 401);
  assert.equal((await send(env, "/records", { cookie: cookie + "tampered" })).status, 401);
  const record = { id: crypto.randomUUID(), category: "newcomer", name: "測試新人" };
  assert.equal((await send(env, "/records", { method: "POST", cookie, from: "https://other.example", body: record })).status, 403);
  assert.equal((await send(env, "/records", { method: "POST", cookie, body: record })).status, 201);
  assert.deepEqual(await (await send(env, "/records?district=puding1", { cookie: other })).json(), {
    district: "fuxing", records: [],
  });

  const wrongDistrict = await send(env, "/login", {
    method: "POST", body: { district: "puding2", password: demoPasswords.puding1 },
  });
  assert.equal(wrongDistrict.status, 401);

  const newPassword = "LocalTest-new-password-42";
  const change = await send(env, "/password", {
    method: "POST", cookie, body: { currentPassword: demoPasswords.puding1, newPassword },
  });
  assert.equal(change.status, 200);
  assert.match(change.headers.get("Set-Cookie"), /Max-Age=0; Secure$/);
  assert.equal((await send(env, "/records", { cookie })).status, 401);
  assert.equal((await send(env, "/records", { cookie: second })).status, 401);
  assert.equal((await send(env, "/overview", { cookie: second })).status, 401);
  assert.equal((await send(env, "/overview/fuxing/newcomer", { cookie: second })).status, 401);
  assert.equal((await send(env, "/records", { cookie: other })).status, 200);
  const oldLogin = await send(env, "/login", {
    method: "POST", body: { district: "puding1", password: demoPasswords.puding1 },
  });
  assert.equal(oldLogin.status, 401);
  const newLogin = await send(env, "/login", {
    method: "POST", body: { district: "puding1", password: newPassword },
  });
  assert.equal(newLogin.status, 200);
  const data = await newLogin.json();
  assert.equal(data.records[0].name, "測試新人");
  assert.deepEqual(Object.keys(data).sort(), ["district", "records"]);
});

test("the overview password opens read-only mode from every district selection", async () => {
  const env = await localBindings();
  const owner = await logIn(env, "puding1");
  const active = { id: crypto.randomUUID(), category: "newcomer", name: "有效名單" };
  const history = { id: crypto.randomUUID(), category: "newcomer", name: "移除名單" };
  for (const body of [active, history]) {
    assert.equal((await send(env, "/records", { method: "POST", cookie: owner, body })).status, 201);
  }
  const districtRecords = async () => (await (await send(env, "/records", { cookie: owner })).json()).records;
  const historyPath = "/records/" + history.id;
  const initialHistory = (await districtRecords()).find(record => record.id === history.id);
  const remove = await send(env, historyPath, { method: "DELETE", cookie: owner, body: { revision: initialHistory.revision } });
  assert.equal(remove.status, 200);
  const before = await districtRecords();

  assert.equal((await send(env, "/login", {
    method: "POST", body: { district: overviewLogin, password: demoPasswords.puding1 },
  })).status, 401);
  const viewerSessions = await Promise.all(
    [...Object.keys(districts), overviewLogin].map(district =>
      logIn(env, district, demoOverviewPassword, "192.0.2.2"),
    ),
  );
  const withoutSelection = await logIn(env, undefined, demoOverviewPassword, "192.0.2.3");
  for (const cookie of [...viewerSessions, withoutSelection]) {
    assert.deepEqual(await (await send(env, "/records?district=puding1", { cookie })).json(),
      { district: overviewLogin, records: [] });
  }
  const [viewer] = viewerSessions;
  const overview = await send(env, "/overview", { cookie: viewer });
  assert.equal(overview.status, 200);
  const summary = (await overview.json()).districts;
  assert.equal(summary.length, 7);
  assert.ok(summary.some(({ district }) => district === "youth"));
  assert.ok(summary.some(({ district }) => district === "children"));
  assert.equal(summary.find(({ district }) => district === "puding1").counts.newcomer, 1);
  const details = await send(env, "/overview/puding1/newcomer", { cookie: viewer });
  assert.deepEqual((await details.json()).records.map(({ name }) => name), [active.name]);

  const editPath = "/records/" + active.id;
  for (const [method, path] of [
    ["POST", "/records"], ["PUT", editPath], ["DELETE", editPath],
    ["POST", historyPath + "/restore"], ["DELETE", historyPath + "/permanent"], ["POST", "/password"],
  ]) {
    assert.equal((await send(env, path, { method, cookie: viewer, body: {} })).status, 403);
  }
  assert.deepEqual(await districtRecords(), before);

  const auth = JSON.parse(env.OVERVIEW_AUTH);
  env.OVERVIEW_AUTH = JSON.stringify({ ...auth, version: crypto.randomUUID() });
  assert.equal((await send(env, "/overview", { cookie: viewer })).status, 401);
  assert.equal((await send(env, "/records", { cookie: owner })).status, 200);

  env.OVERVIEW_AUTH = "{";
  await logIn(env, "puding1");
  assert.equal((await send(env, "/login", {
    method: "POST", body: { district: overviewLogin, password: demoOverviewPassword },
  })).status, 503);
});

test("concurrent updates, stale edits, and the full History lifecycle", async () => {
  const env = await localBindings();
  const cookie = await logIn(env, "yuanshulin");
  const friend = {
    id: crypto.randomUUID(), category: "friend", name: "測試朋友", date: "2026-12-06",
    contact: "測試接觸者", notes: "第一次接觸", friendType: "得救一半的家",
    situation: ["大專", "家有兒童"], openness: ["呼求主名", "願意讀聖經"],
  };
  const returning = { id: crypto.randomUUID(), category: "returning", name: "測試久未聚會" };
  const created = await Promise.all([friend, returning].map(body => send(env, "/records", { method: "POST", cookie, body })));
  assert.deepEqual(created.map(response => response.status), [201, 201]);
  assert.equal((await send(env, "/records", { method: "POST", cookie, body: friend })).status, 201);
  const invalid = await send(env, "/records", {
    method: "POST", cookie, body: { ...friend, date: "2026-02-30" },
  });
  assert.equal(invalid.status, 400);
  const unknownType = await send(env, "/records", {
    method: "POST", cookie, body: { ...friend, friendType: "未提供的選項" },
  });
  assert.equal(unknownType.status, 400);
  const fetched = await send(env, "/records", { cookie });
  assert.equal(fetched.headers.get("Cache-Control"), "no-store");
  const { records } = await fetched.json();
  assert.equal(records.length, 2);
  const { revision } = records.find(record => record.id === friend.id);
  const path = "/records/" + friend.id;
  const { friendType, ...olderForm } = friend;
  const edited = await send(env, path, { method: "PUT", cookie, body: { ...olderForm, notes: "第二次接觸", revision } });
  assert.equal(edited.status, 200);
  const current = (await edited.json()).records.find(record => record.id === friend.id);
  const permanent = path + "/permanent";
  assert.equal((await send(env, permanent, { method: "DELETE", cookie, body: { revision: current.revision } })).status, 409);
  assert.equal((await send(env, path, { method: "DELETE", cookie, body: { revision } })).status, 409);
  const removed = await send(env, path, {
    method: "DELETE", cookie, body: { revision: current.revision, removalReason: "  轉交追蹤\n請先暫停聯繫  " },
  });
  assert.equal(removed.status, 200);
  const archived = (await removed.json()).records.find(record => record.id === friend.id);
  assert.ok(archived.deletedAt);
  assert.equal(archived.removalReason, "轉交追蹤\n請先暫停聯繫");
  const restored = await send(env, path + "/restore", { method: "POST", cookie, body: { revision: archived.revision } });
  assert.equal(restored.status, 200);
  const active = (await restored.json()).records.find(record => record.id === friend.id);
  assert.equal(active.deletedAt, null);
  assert.equal(active.removalReason, undefined);
  assert.equal(active.category, "friend");
  assert.equal(active.notes, "第二次接觸");
  assert.equal(active.friendType, friendType);
  assert.deepEqual(active.situation, friend.situation);
  assert.deepEqual(active.openness, friend.openness);

  const archivedAgain = await send(env, path, { method: "DELETE", cookie, body: { revision: active.revision } });
  assert.equal(archivedAgain.status, 200);
  const onHistory = (await archivedAgain.json()).records.find(record => record.id === friend.id);
  assert.equal(onHistory.removalReason, "");
  assert.equal((await send(env, permanent, { method: "DELETE", cookie, body: { revision: archived.revision } })).status, 409);
  const other = await logIn(env, "puding2");
  assert.equal((await send(env, permanent, { method: "DELETE", cookie: other, body: { revision: onHistory.revision } })).status, 404);
  const purged = await send(env, permanent, { method: "DELETE", cookie, body: { revision: onHistory.revision } });
  assert.equal(purged.status, 200);
  assert.deepEqual((await purged.json()).records.map(record => record.id), [returning.id]);
  assert.equal((await send(env, path + "/restore", { method: "POST", cookie, body: { revision: onHistory.revision } })).status, 404);
  assert.deepEqual((await (await send(env, "/records", { cookie })).json()).records.map(record => record.id), [returning.id]);
});

test("all-district overview exposes active counts and details without granting write access", async () => {
  const env = await localBindings();
  const owner = await logIn(env, "youth");
  const childrenOwner = await logIn(env, "children");
  const viewer = await logIn(env, "puding1");
  const detailPath = "/overview/youth/friend";
  assert.equal((await send(env, "/overview")).status, 401);
  assert.equal((await send(env, detailPath)).status, 401);

  const active = {
    id: crypto.randomUUID(), category: "friend", date: "2026-12-06", name: "測試跨區",
    contact: "測試接觸者", notes: "測試備註", friendType: "外出福音", situation: ["大專"], openness: ["可再接觸"],
  };
  const deleted = { id: crypto.randomUUID(), category: "friend", name: "測試已刪除" };
  for (const body of [
    active, deleted,
    { id: crypto.randomUUID(), category: "newcomer", name: "測試新人" },
    { id: crypto.randomUUID(), category: "returning", name: "測試久未聚會" },
  ]) {
    assert.equal((await send(env, "/records", { method: "POST", cookie: owner, body })).status, 201);
  }
  const child = { id: crypto.randomUUID(), category: "newcomer", name: "測試兒童區新人" };
  const childResponse = await send(env, "/records", { method: "POST", cookie: childrenOwner, body: child });
  assert.equal(childResponse.status, 201);
  assert.deepEqual((await childResponse.json()).records.map(({ id }) => id), [child.id]);
  const { records } = await (await send(env, "/records", { cookie: owner })).json();
  const revision = records.find(record => record.id === deleted.id).revision;
  assert.equal((await send(env, "/records/" + deleted.id, {
    method: "DELETE", cookie: owner, body: { revision },
  })).status, 200);

  const summary = await send(env, "/overview", { cookie: viewer });
  assert.equal(summary.status, 200);
  assert.equal(summary.headers.get("Cache-Control"), "no-store");
  assert.deepEqual((await summary.json()).districts, [
    { district: "puding1", counts: { newcomer: 0, returning: 0, friend: 0 } },
    { district: "puding2", counts: { newcomer: 0, returning: 0, friend: 0 } },
    { district: "zhenzhong", counts: { newcomer: 0, returning: 0, friend: 0 } },
    { district: "yuanshulin", counts: { newcomer: 0, returning: 0, friend: 0 } },
    { district: "fuxing", counts: { newcomer: 0, returning: 0, friend: 0 } },
    { district: "youth", counts: { newcomer: 1, returning: 1, friend: 1 } },
    { district: "children", counts: { newcomer: 1, returning: 0, friend: 0 } },
  ]);
  const detail = await send(env, detailPath, { cookie: viewer });
  assert.equal(detail.status, 200);
  assert.equal(detail.headers.get("Cache-Control"), "no-store");
  const { id, category, ...visible } = active;
  assert.deepEqual(await detail.json(), { records: [visible] });
  assert.deepEqual(await (await send(env, "/overview/fuxing/newcomer", { cookie: viewer })).json(), { records: [] });
  assert.equal((await send(env, "/overview/youth/history", { cookie: viewer })).status, 404);
  assert.equal((await send(env, detailPath, { method: "POST", cookie: viewer, body: active })).status, 404);
  assert.equal((await send(env, "/records/" + id + "?district=youth", {
    method: "PUT", cookie: viewer, body: { ...active, revision: records.find(record => record.id === id).revision },
  })).status, 404);
});

test("Cloudflare password rate limit is checked before verification", async () => {
  const env = await localBindings();
  env.PASSWORD_LIMIT = { limit: async () => ({ success: false }) };
  const response = await send(env, "/login", { method: "POST", body: { district: "zhenzhong", password: demoPasswords.zhenzhong } });
  assert.equal(response.status, 429);
});

test("public HTTP login navigation is redirected to HTTPS", async () => {
  const env = await localBindings();
  const page = await worker.fetch(new Request("http://roster.example/"), env);
  assert.equal(page.status, 308);
  assert.equal(page.headers.get("Location"), origin + "/");
  const insecureLogin = await worker.fetch(new Request("http://roster.example/api/login", { method: "POST" }), env);
  assert.equal(insecureLogin.status, 403);
  const localPage = await worker.fetch(new Request("http://127.0.0.1:8787/"), env);
  assert.equal(localPage.status, 200);
});
