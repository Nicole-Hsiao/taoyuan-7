import { categories, districts, friendTypes, limits, minimumPasswordLength, openness, overviewLogin, situations } from "./schema.mjs";

const $ = id => document.getElementById(id);
const state = { district: null, category: "newcomer", records: [] };
const tabs = { ...categories, history: "History" };
const dialogs = document.querySelectorAll("dialog");
const loginChoices = { ...districts, [overviewLogin]: "全區" };
const overviewColumns = { district: "區別", ...categories };
const textOrder = new Intl.Collator("zh-TW", { numeric: true });
const historyDate = new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", dateStyle: "short" });
const rosterSorts = new Map();
const confirmationActions = {
  remove: {
    title: "移除名單", label: "確認移除", method: "DELETE", suffix: "",
    description: record => `「${record.name}」會移到 History，可在 History 回復。`,
    success: () => "已移至 History。",
  },
  restore: {
    title: "回復名單", label: "回復名單", method: "POST", suffix: "/restore",
    description: record => `「${record.name}」將回到「${categories[record.category]}」。`,
    success: record => `已回復至「${categories[record.category]}」。`,
  },
  purge: {
    title: "永久移除", label: "確認永久移除", method: "DELETE", suffix: "/permanent",
    description: record => `「${record.name}」及其移除說明將從 History 永久清除。`,
    success: () => "已永久移除。",
  },
};
let overviewRows = [];
let overviewSort = { column: "district", direction: 1 };
let overviewVersion = 0;
let detailRequest = null;
let sessionVersion = 0;
let draft = null;
let confirmation = null;
let mutationVersion = 0;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function notice(id, message = "", error = false) {
  const element = $(id);
  element.textContent = message;
  element.hidden = !message;
  element.classList.toggle("error", error);
}

function clearDialogs() {
  for (const dialog of dialogs) {
    if (dialog.open) dialog.close();
  }
  $("record-form").reset();
  $("confirm-form").reset();
  $("password-form").reset();
  draft = null;
  confirmation = null;
}

function showLogin(message = "", error = false) {
  const district = state.district;
  sessionVersion++;
  mutationVersion++;
  overviewVersion++;
  overviewRows = [];
  overviewSort = { column: "district", direction: 1 };
  detailRequest = null;
  state.district = null;
  state.records = [];
  state.category = "newcomer";
  rosterSorts.clear();
  clearDialogs();
  $("records").replaceChildren();
  $("category-nav").replaceChildren();
  $("overview-rows").replaceChildren();
  $("overview-detail").replaceChildren();
  $("overview-title").textContent = "";
  $("overview-panel").hidden = true;
  $("district-heading").textContent = "";
  $("district-summary").textContent = "";
  $("login-form").reset();
  $("boot").hidden = true;
  $("roster-view").hidden = true;
  $("overview-view").hidden = true;
  $("workspace-nav").hidden = true;
  $("session-controls").hidden = true;
  $("login-view").hidden = false;
  if (district) $("district-" + district).checked = true;
  selectDistrict();
  notice("roster-notice");
  notice("login-notice", message, error);
}

function showWorkspace({ district, records }) {
  const readOnly = district === overviewLogin;
  sessionVersion++;
  state.district = district;
  state.records = records;
  $("login-form").reset();
  $("boot").hidden = true;
  $("login-view").hidden = true;
  $("session-controls").hidden = false;
  $("workspace-nav").hidden = readOnly;
  $("change-password").hidden = readOnly;
  switchView(readOnly);
  if (readOnly) {
    refreshOverview();
  } else {
    $("district-heading").textContent = districts[district];
    render();
  }
}

function switchView(overview) {
  overviewVersion++;
  $("overview-view").hidden = !overview;
  $("roster-view").hidden = overview;
  $("show-overview").setAttribute("aria-pressed", String(overview));
  $("show-roster").setAttribute("aria-pressed", String(!overview));
}

async function api(path, method = "GET", body) {
  const session = sessionVersion;
  const options = { method, cache: "no-store" };
  if (body !== undefined) {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  let response;
  let result;
  try {
    response = await fetch("/api" + path, options);
    result = await response.json();
  } catch {
    throw new Error("目前無法連線，請稍後再試。");
  }

  if (!response.ok) {
    const error = Object.assign(new Error(result.error || "操作失敗，請稍後再試。"), { status: response.status });
    if (response.status === 401 && path !== "/login" && state.district && session === sessionVersion) {
      showLogin(error.message, true);
    }
    throw error;
  }
  return result;
}

function selectDistrict() {
  const district = $("login-form").elements.district.value;
  const readOnly = district === overviewLogin;
  $("login-district").textContent = loginChoices[district];
  $("login-password-label").textContent = readOnly ? "全區密碼" : "登入密碼";
  $("login-password").value = "";
  notice("login-notice");
}

function createDistrictOptions() {
  Object.entries(loginChoices).forEach(([id, label], index) => {
    const option = node("label", undefined, "district-option");
    const input = node("input");
    input.type = "radio";
    input.name = "district";
    input.id = "district-" + id;
    input.value = id;
    input.defaultChecked = index === 0;
    input.addEventListener("change", selectDistrict);
    const card = node("span", undefined, "district-card");
    card.append(node("span", undefined, "radio-mark"),
      node("span", id === overviewLogin ? label + "（唯讀）" : label));
    option.append(input, card);
    $("district-options").append(option);
  });
}

function createChoiceOptions(target, name, labels, type = "checkbox") {
  for (const value of labels) {
    const label = node("label", undefined, "check-option");
    const input = node("input");
    input.type = type;
    input.name = name;
    input.value = value;
    label.append(input, node("span", value));
    $(target).append(label);
  }
}

function setBusy(form, busy) {
  if (busy) form.setAttribute("aria-busy", "true");
  else form.removeAttribute("aria-busy");
  for (const control of form.querySelectorAll("button, input, textarea")) {
    control.disabled = busy;
  }
}

function activeRows() {
  const history = state.category === "history";
  return state.records
    .filter(record => history ? record.deletedAt : !record.deletedAt && record.category === state.category);
}

function renderTabs() {
  const counts = { newcomer: 0, returning: 0, friend: 0, history: 0 };
  for (const record of state.records) counts[record.deletedAt ? "history" : record.category]++;
  $("district-summary").textContent = `有效名單 ${counts.newcomer + counts.returning + counts.friend} 筆`;
  const current = document.activeElement?.dataset.tab;
  const buttons = Object.entries(tabs).map(([key, label]) => {
    const button = node("button", undefined, "tab");
    button.type = "button";
    button.dataset.tab = key;
    button.setAttribute("aria-pressed", String(state.category === key));
    button.append(node("span", label), node("span", String(counts[key]), "tab-count"));
    button.addEventListener("click", () => {
      state.category = key;
      notice("roster-notice");
      render();
    });
    return button;
  });
  $("category-nav").replaceChildren(...buttons);
  buttons.find(button => button.dataset.tab === current)?.focus({ preventScroll: true });
  $("add").hidden = state.category === "history";
}

function detailCell(row, label, value, className) {
  const cell = node("td", undefined, className);
  cell.dataset.label = label;
  if (Array.isArray(value) && value.length) {
    const tags = node("div", undefined, "tags");
    for (const item of value) tags.append(node("span", item, "tag"));
    cell.append(tags);
  } else {
    cell.textContent = !Array.isArray(value) && value ? value : "—";
  }
  row.append(cell);
  return cell;
}

function rowButton(text, className, person, listener) {
  const button = node("button", text, "button " + className);
  button.type = "button";
  button.setAttribute("aria-label", text + " " + person);
  button.addEventListener("click", listener);
  return button;
}

function dateLabel(category) {
  return category === "friend" ? "接觸日期" : "最近與會日";
}

function recordColumns(category) {
  const history = category === "history";
  const columns = [["name", "姓名"]];
  if (history) columns.push(["category", "原類別"]);
  columns.push(["date", history ? "日期" : dateLabel(category)]);
  if (history || category === "friend") {
    columns.push(["friendType", history ? "福音朋友類別" : "類別"], ["situation", "情形"], ["openness", "敞開程度"]);
  }
  columns.push(["contact", "接觸者"], ["notes", "備註"]);
  if (history) columns.push(["deletedAt", "移除日期"], ["removalReason", "移除說明"]);
  return columns;
}

function renderRow(record, columns, history, readOnly, rowNumber) {
  const row = node("tr");
  if (readOnly) detailCell(row, "序號", rowNumber, "record-number");
  for (const [column, label] of columns) {
    let value = record[column];
    if (column === "category") value = categories[value];
    if (column === "deletedAt") value = historyDate.format(new Date(value));
    const className = column === "name" ? "person" : ["notes", "removalReason"].includes(column) ? "notes-cell" : undefined;
    detailCell(row, label, value, className);
  }
  if (readOnly) return row;
  const actions = detailCell(row, "操作", "", "row-actions");
  const controls = node("div", undefined, "row-controls");
  if (history) {
    controls.append(
      rowButton("回復", "outline", record.name, () => openConfirmation(record, "restore")),
      rowButton("永久移除", "danger-text", record.name, () => openConfirmation(record, "purge")),
    );
  } else {
    controls.append(
      rowButton("修改", "outline", record.name, () => openRecord(record)),
      rowButton("移除", "quiet", record.name, () => openConfirmation(record, "remove")),
    );
  }
  actions.replaceChildren(controls);
  return row;
}

function sortHeading(column, label, onSort) {
  const heading = node("th");
  heading.scope = "col";
  heading.dataset.column = column;
  const button = node("button", label, "button sort-button");
  button.type = "button";
  const indicator = node("span", undefined, "sort-indicator");
  indicator.setAttribute("aria-hidden", "true");
  button.append(indicator);
  button.addEventListener("click", onSort);
  heading.append(button);
  return heading;
}

function markSort(row, { column, direction }) {
  for (const heading of row.cells) {
    if (!heading.dataset.column) continue;
    const active = heading.dataset.column === column;
    if (active) heading.setAttribute("aria-sort", direction === 1 ? "ascending" : "descending");
    else heading.removeAttribute("aria-sort");
    heading.querySelector(".sort-indicator").textContent = active ? (direction === 1 ? "↑" : "↓") : "↕";
  }
}

function recordSortValue(record, column) {
  const value = record[column];
  if (column === "category") return categories[value] ?? "";
  return Array.isArray(value) ? value.join("、") : value ?? "";
}

function recordTable(rows, category, readOnly = false) {
  const history = category === "history";
  const columns = recordColumns(category);
  const table = node("table", undefined, "record-table");
  table.setAttribute("aria-label", tabs[category] + "名單");
  const headRow = table.createTHead().insertRow();
  const body = table.createTBody();
  const defaultSort = { column: history ? "deletedAt" : "date", direction: -1 };
  let sort = readOnly ? defaultSort : rosterSorts.get(category) ?? defaultSort;

  function renderBody() {
    const { column, direction } = sort;
    markSort(headRow, sort);
    const ordered = [...rows].sort((a, b) => {
      const first = recordSortValue(a, column);
      const second = recordSortValue(b, column);
      const byColumn = first && second
        ? textOrder.compare(first, second) * direction
        : Number(!first) - Number(!second);
      return byColumn || (!history && column === "date" ? textOrder.compare(b.name, a.name) : 0);
    });
    const fragment = document.createDocumentFragment();
    for (const [index, record] of ordered.entries()) {
      fragment.append(renderRow(record, columns, history, readOnly, index + 1));
    }
    body.replaceChildren(fragment);
  }

  if (readOnly) {
    const numberHeading = node("th", "序號", "record-number");
    numberHeading.scope = "col";
    headRow.append(numberHeading);
  }
  for (const [column, title] of columns) {
    headRow.append(sortHeading(column, title, () => {
      const defaultDirection = column === "date" || column === "name" ? -1 : 1;
      const direction = sort.column === column ? -sort.direction : defaultDirection;
      sort = { column, direction };
      if (!readOnly) rosterSorts.set(category, sort);
      renderBody();
    }));
  }
  if (!readOnly) {
    const actions = node("th", "操作", "actions-heading");
    actions.scope = "col";
    headRow.append(actions);
  }
  renderBody();
  const scroll = node("div", undefined, "table-scroll");
  scroll.append(table);
  return scroll;
}

function render() {
  renderTabs();
  const rows = activeRows();
  if (rows.length) {
    $("records").replaceChildren(recordTable(rows, state.category));
    return;
  }

  const empty = node("div", undefined, "empty");
  const history = state.category === "history";
  empty.append(node("span", "—", "empty-mark"), node("h2", history ? "目前沒有已移除的名單" : "目前沒有" + tabs[state.category] + "名單"));
  if (!history) {
    const create = node("button", "新增第一筆", "button outline");
    create.type = "button";
    create.addEventListener("click", () => openRecord());
    empty.append(create);
  }
  $("records").replaceChildren(empty);
}

function buildOverviewColumns() {
  for (const [column, label] of Object.entries(overviewColumns)) {
    $("overview-columns").append(sortHeading(column, label, () => {
      const direction = overviewSort.column === column ? -overviewSort.direction : column === "district" ? 1 : -1;
      overviewSort = { column, direction };
      renderOverview();
    }));
  }
}

function renderOverview() {
  const { column, direction } = overviewSort;
  markSort($("overview-columns"), overviewSort);

  const rows = [...overviewRows].sort((a, b) => {
    const byDistrict = textOrder.compare(districts[a.district], districts[b.district]);
    if (column === "district") return byDistrict * direction;
    return (a.counts[column] - b.counts[column]) * direction || byDistrict;
  });

  $("overview-rows").replaceChildren(...rows.map(({ district, counts }) => {
    const row = node("tr");
    const districtName = node("th", districts[district]);
    districtName.scope = "row";
    row.append(districtName);
    for (const category of Object.keys(categories)) {
      const cell = row.insertCell();
      const count = counts[category];
      if (count === 0) {
        cell.textContent = "0";
        continue;
      }
      const button = node("button", String(count), "button count-button");
      button.type = "button";
      button.setAttribute("aria-label", `${districts[district]} ${categories[category]} ${count} 筆，查看明細`);
      button.addEventListener("click", () => openOverviewDetails(district, category));
      cell.append(button);
    }
    return row;
  }));
}

async function refreshOverview() {
  const version = ++overviewVersion;
  $("overview-refresh").disabled = true;
  notice("overview-notice", "正在載入全區名單…");
  try {
    const result = await api("/overview");
    if (version !== overviewVersion) return;
    overviewRows = result.districts;
    renderOverview();
    $("overview-panel").hidden = false;
    notice("overview-notice");
  } catch (error) {
    if (version === overviewVersion) notice("overview-notice", error.message, true);
  } finally {
    if (version === overviewVersion) $("overview-refresh").disabled = false;
  }
}

async function openOverviewDetails(district, category) {
  const request = { district, category };
  detailRequest = request;
  const dialog = $("overview-dialog");
  $("overview-title").textContent = `${districts[district]}・${categories[category]}`;
  $("overview-detail").replaceChildren();
  notice("overview-detail-notice", "正在載入名單…");
  dialog.showModal();

  try {
    const { records } = await api(`/overview/${district}/${category}`);
    if (detailRequest !== request || !dialog.open) return;
    if (records.length) {
      $("overview-detail").replaceChildren(recordTable(records, category, true));
      notice("overview-detail-notice");
    } else {
      notice("overview-detail-notice", "目前沒有這類名單。");
    }
  } catch (error) {
    if (detailRequest === request && dialog.open) notice("overview-detail-notice", error.message, true);
  }
}

function openRecord(record) {
  const category = record?.category ?? state.category;
  draft = { record, category, id: record?.id ?? crypto.randomUUID() };
  $("record-title").textContent = `${record ? "修改" : "新增"}${categories[category]}`;
  $("date-label").textContent = dateLabel(category);
  $("friend-fields").hidden = category !== "friend";
  $("record-form").reset();
  for (const name of ["name", "date", "contact", "notes"]) {
    $("record-" + name).value = record?.[name] ?? "";
  }
  for (const option of $("friend-fields").querySelectorAll("input")) {
    option.checked = option.type === "radio"
      ? record?.friendType === option.value
      : record?.[option.name]?.includes(option.value) ?? false;
  }
  notice("record-notice");
  $("record-dialog").showModal();
  $("record-name").focus();
}

function openConfirmation(record, action) {
  confirmation = { record, action };
  const details = confirmationActions[action];
  $("confirm-form").reset();
  $("confirm-title").textContent = details.title;
  $("confirm-description").textContent = details.description(record);
  $("removal-reason-field").hidden = action !== "remove";
  $("confirm-action").textContent = details.label;
  $("confirm-action").classList.toggle("danger-button", action === "purge");
  notice("confirm-notice");
  $("confirm-dialog").showModal();
  if (action === "remove") $("removal-reason").focus();
}

async function refreshRoster() {
  const current = state.district;
  const version = mutationVersion;
  const result = await api("/records");
  if (version === mutationVersion && current === state.district && result.district === current) {
    state.records = result.records;
    render();
  }
}

async function mutationError(error, noticeId) {
  if (error.status === 409 && state.district) {
    try {
      await refreshRoster();
    } catch (refreshError) {
      if (refreshError.status === 401) return;
    }
  }
  notice(noticeId, error.message, true);
}

$("login-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const body = Object.fromEntries(new FormData(form));
  notice("login-notice");
  setBusy(form, true);
  try {
    showWorkspace(await api("/login", "POST", body));
  } catch (error) {
    notice("login-notice", error.message, true);
  } finally {
    setBusy(form, false);
    if (!state.district) $("login-password").focus();
  }
});

$("show-roster").addEventListener("click", () => switchView(false));
$("show-overview").addEventListener("click", () => {
  switchView(true);
  refreshOverview();
});
$("overview-refresh").addEventListener("click", refreshOverview);
$("overview-dialog").addEventListener("close", () => {
  if (!$("overview-dialog").open) {
    detailRequest = null;
    $("overview-title").textContent = "";
    $("overview-detail").replaceChildren();
  }
});

$("refresh").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  notice("roster-notice");
  try {
    await refreshRoster();
    if (state.district) notice("roster-notice", "已更新名單。");
  } catch (error) {
    if (state.district) notice("roster-notice", error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("logout").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api("/logout", "POST");
    showLogin("你已登出。");
    $("login-password").focus();
  } catch (error) {
    notice($("overview-view").hidden ? "roster-notice" : "overview-notice", error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("add").addEventListener("click", () => openRecord());
$("clear-friend-type").addEventListener("click", () => {
  const options = $("friend-type-options");
  const checked = options.querySelector("input:checked");
  if (!checked) return;
  checked.checked = false;
  options.querySelector("input").focus();
});
$("record-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = new FormData(form);
  const { record, category, id } = draft;
  const body = {
    id, category, revision: record?.revision,
    name: values.get("name"), date: values.get("date"), contact: values.get("contact"), notes: values.get("notes"),
    friendType: category === "friend" ? values.get("friendType") ?? "" : undefined,
    situation: values.getAll("situation"), openness: values.getAll("openness"),
  };
  notice("record-notice");
  setBusy(form, true);
  mutationVersion++;
  try {
    const result = await (record ? api("/records/" + id, "PUT", body) : api("/records", "POST", body));
    if (!state.district) return;
    state.records = result.records;
    $("record-dialog").close();
    render();
    notice("roster-notice", record ? "已更新名單。" : "已新增名單。");
  } catch (error) {
    await mutationError(error, "record-notice");
  } finally {
    setBusy(form, false);
  }
});

$("confirm-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const { record, action } = confirmation;
  const { method, suffix, success } = confirmationActions[action];
  const path = "/records/" + record.id + suffix;
  const body = { revision: record.revision };
  if (action === "remove") body.removalReason = $("removal-reason").value;
  notice("confirm-notice");
  setBusy(form, true);
  mutationVersion++;
  try {
    const result = await api(path, method, body);
    if (!state.district) return;
    state.records = result.records;
    $("confirm-dialog").close();
    render();
    notice("roster-notice", success(record));
  } catch (error) {
    await mutationError(error, "confirm-notice");
  } finally {
    setBusy(form, false);
  }
});

$("change-password").addEventListener("click", () => {
  $("password-form").reset();
  notice("password-notice");
  $("password-dialog").showModal();
  $("current-password").focus();
});

$("password-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const { currentPassword, newPassword, repeatPassword } = Object.fromEntries(new FormData(form));
  if (newPassword !== repeatPassword) {
    notice("password-notice", "兩次輸入的新密碼不同。", true);
    $("repeat-password").focus();
    return;
  }
  notice("password-notice");
  setBusy(form, true);
  try {
    await api("/password", "POST", { currentPassword, newPassword });
    showLogin("密碼已更新，請用新密碼重新登入。");
    $("login-password").focus();
  } catch (error) {
    notice("password-notice", error.message, true);
  } finally {
    setBusy(form, false);
  }
});

for (const dialog of dialogs) {
  for (const button of dialog.querySelectorAll("[data-close]")) button.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => {
    if (dialog.querySelector("form[aria-busy]")) event.preventDefault();
  });
}
for (const key of ["name", "contact", "notes"]) $("record-" + key).maxLength = limits[key];
$("removal-reason").maxLength = limits.notes;
for (const id of ["login-password", "current-password", "new-password", "repeat-password"]) $(id).maxLength = limits.password;
for (const id of ["new-password", "repeat-password"]) $(id).minLength = minimumPasswordLength;
$("password-hint").textContent = `新密碼至少 ${minimumPasswordLength} 字元。變更後，本區已登入的裝置需重新登入。`;

createDistrictOptions();
buildOverviewColumns();
createChoiceOptions("friend-type-options", "friendType", friendTypes, "radio");
createChoiceOptions("situation-options", "situation", situations);
createChoiceOptions("openness-options", "openness", openness);
try {
  showWorkspace(await api("/records"));
} catch (error) {
  if (error.status === 401) showLogin();
  else showLogin(error.message, true);
}
