import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { districts, limits } from "../public/schema.mjs";
import { passwordHash, randomSecret } from "../worker/auth.mjs";

function passwordFromStdin() {
  const password = readFileSync(0, "utf8").replace(/\r?\n$/, "");
  if (!password || password.length > limits.password || /[\r\n]/.test(password)) {
    console.error("請透過標準輸入提供一組有效的密碼。");
    process.exit(1);
  }
  return password;
}

if (process.argv.includes("--overview-password-stdin")) {
  const password = passwordFromStdin();
  const { PASSWORD_PEPPER: pepper } = JSON.parse(await readFile(".worker-secrets.json", "utf8"));
  const auth = { ...await passwordHash(password, pepper), version: crypto.randomUUID() };
  console.log(JSON.stringify({ OVERVIEW_AUTH: JSON.stringify(auth) }, null, 2));
} else {
  const pepper = randomSecret();
  const sharedPassword = process.argv.includes("--shared-password-stdin") ? passwordFromStdin() : null;
  const passwords = Object.fromEntries(Object.keys(districts).map(district => [district, sharedPassword ?? randomSecret(18)]));
  const initial = await Promise.all(Object.entries(passwords).map(async ([district, password]) =>
    [district, await passwordHash(password, pepper)],
  ));
  const secrets = {
    PASSWORD_PEPPER: pepper,
    SESSION_SECRET: randomSecret(),
    INITIAL_PASSWORDS: JSON.stringify(Object.fromEntries(initial)),
  };

  try {
    await writeFile(".worker-secrets.json", JSON.stringify(secrets, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    console.error("已有 .worker-secrets.json，請沿用既有部署用的密鑰。");
    process.exit(1);
  }
  console.log("已建立 .worker-secrets.json。請把各初始密碼分別交給所屬區域，首次登入後即可變更。");
  for (const [district, password] of Object.entries(passwords)) console.log(districts[district], password);
}
