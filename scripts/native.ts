// Builds every variant of the Svelte Hello World as a native binary with Porffor,
// checks each one prints the expected HTML, and prints a size table.
//
//   bun scripts/native.ts
//
// The stock (unpatched) build needs libcrypto: found with pkg-config, also in OPENSSL_PKGCONFIG
// (defaults to Homebrew's keg-only openssl@4); it is skipped if missing. macOS and Linux.
import { $ } from "bun";
import { existsSync, mkdirSync } from "node:fs";
import { CC, SMALL_BUILD_FLAGS, exitOnWindows } from "./porffor-clang.ts";

exitOnWindows();

const PORF = "./node_modules/.bin/porf";
const EXPECTED = "<!--[--><h1>Hello world!</h1><!--]-->";
const OPENSSL_PKGCONFIG = process.env.OPENSSL_PKGCONFIG ?? "/opt/homebrew/opt/openssl@4/lib/pkgconfig";

mkdirSync("out/c", { recursive: true });
$.throws(true);

const bundles = {
  stock: "",
  patched: "crypto,als,node",
};
for (const [name, patch] of Object.entries(bundles)) {
  await $`bun scripts/build.ts ${patch ? `--patch=${patch}` : []} --out=dist/${name}.js`.quiet();
}
await Bun.write("dist/plain.js", `console.log(${JSON.stringify(EXPECTED)});\n`);

type Row = { name: string; file: string };
const rows: Row[] = [];

async function porfNative(name: string, input: string, opt: string, env: Record<string, string | undefined> = {}) {
  const file = `out/${name}`;
  await $`${PORF} native ${opt} ${input} -o ${file}`.env({ ...process.env, ...env }).quiet();
  rows.push({ name, file });
}

async function porfViaClang(name: string, input: string) {
  const c = `out/c/${name}.c`;
  const file = `out/${name}`;
  await $`${PORF} c -O2 ${input} -o ${c}`.quiet();
  await $`${CC} ${SMALL_BUILD_FLAGS} ${c} -lm -o ${file}`.quiet();
  await $`strip ${file}`.quiet();
  rows.push({ name, file });
}

// reference: a plain console.log of the same HTML, no Svelte
await porfNative("plain-porf-O2", "dist/plain.js", "-O2");
await porfViaClang("plain-clang-Oz-lto", "dist/plain.js");

// the stock build links OpenSSL's libcrypto: Homebrew's keg-only openssl, or the system's (libssl-dev)
const pkgConfigEnv = {
  ...process.env,
  PKG_CONFIG_PATH: [existsSync(OPENSSL_PKGCONFIG) ? OPENSSL_PKGCONFIG : "", process.env.PKG_CONFIG_PATH].filter(Boolean).join(":"),
};
if ((await $`pkg-config --exists libcrypto`.env(pkgConfigEnv).nothrow().quiet()).exitCode === 0) {
  // only a reference point: Porffor links libcrypto statically, which some distros can't
  // (e.g. Ubuntu 26.04's libcrypto.a also needs libjitterentropy.a), so a failure just skips it
  try {
    await porfNative("svelte-stock-porf-O3", "dist/stock.js", "-O3", pkgConfigEnv);
  } catch (error) {
    const reason = String((error as { stderr?: unknown }).stderr ?? error).trim().split("\n")[0];
    console.warn(`skipping the stock build, which failed to link OpenSSL: ${reason}`);
  }
} else {
  console.warn("skipping the stock build: pkg-config can't find libcrypto (set OPENSSL_PKGCONFIG)");
}
await porfNative("svelte-patched-porf-O3", "dist/patched.js", "-O3");
await porfNative("svelte-patched-porf-O2", "dist/patched.js", "-O2");
await porfViaClang("svelte-patched-clang-Oz-lto", "dist/patched.js");

console.log(`\n${"binary".padEnd(30)} ${"bytes".padStart(10)} ${"KB".padStart(8)}  output ok`);
let failed = 0;
for (const { name, file } of rows) {
  const bytes = Bun.file(file).size;
  const out = await $`${file}`.text();
  const ok = out === `${EXPECTED}\n`;
  if (!ok) failed++;
  console.log(
    `${name.padEnd(30)} ${String(bytes).padStart(10)} ${(bytes / 1000).toFixed(1).padStart(8)}  ${ok ? "yes" : `NO: ${JSON.stringify(out)}`}`,
  );
}
if (failed) {
  console.error(`\n${failed} binar${failed === 1 ? "y" : "ies"} printed the wrong output`);
  process.exit(1);
}
