// Builds the OpenTUI calculator as a native binary with Porffor, next to the OpenTUI native library
// (libopentui.dylib / libopentui.so) it loads at runtime, and prints the sizes. macOS and Linux.
//
//   bun scripts/native-calc.ts           # porf native -O2  -> out/calc/calc        (~2 min)
//   bun scripts/native-calc.ts --small   # also porf c + clang -Oz -flto -> out/calc/calc-small (~4 more min)
//
// --small compiles Porffor's C output with clang directly, with porf native's flags (see
// porffor-clang.ts) plus -Oz -flto. It needs the same libraries `porf native`
// links: Ada (downloaded by Porffor into ~/.cache/porffor/deps on its first native build) and a
// static libuv (found with pkg-config: `brew install libuv` / `apt install libuv1-dev`).
import { $ } from "bun";
import { existsSync, mkdirSync, readdirSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { CC, SMALL_BUILD_FLAGS, SYSTEM_LIBS, exitOnWindows } from "./porffor-clang.ts";

exitOnWindows();

const PORF = "./node_modules/.bin/porf";
const OUT = "out/calc";
const small = process.argv.includes("--small");
$.throws(true);
mkdirSync(join(OUT, "c"), { recursive: true });

await $`bun scripts/build-calc.ts --out=dist/calc.js`;

// OpenTUI's platform package (installed for this machine) exports the path of its native library
// (libopentui.dylib, libopentui.so); set OPENTUI_LIBC=musl on musl Linux, as OpenTUI itself expects
const musl = process.platform === "linux" && process.env.OPENTUI_LIBC === "musl" ? "-musl" : "";
const lib: string = (await import(`@opentui/core-${process.platform}-${process.arch}${musl}`)).default;
const libName = basename(lib);
copyFileSync(lib, join(OUT, libName));

console.log("porf native -O2 ...");
await $`${PORF} native -O2 dist/calc.js -o ${OUT}/calc`.quiet();

const rows: [string, string][] = [["calc (porf native -O2)", `${OUT}/calc`]];

if (small) {
  // porf native (above) downloads and builds Ada into its cache, as an archive named after the C++
  // compiler that built it (ada-c++.a on macOS, ada-clang++.a or ada-g++.a on Linux); take the newest
  const deps = join(homedir(), ".cache/porffor/deps");
  const adas = (existsSync(deps) ? readdirSync(deps) : [])
    .filter((d) => /^ada-\d+\.\d+\.\d+$/.test(d))
    .map((d) => ({ version: d.slice(4), dir: join(deps, d), archive: readdirSync(join(deps, d)).find((f) => /^ada-.+\.a$/.test(f)) }))
    .filter((ada) => ada.archive !== undefined);
  if (!adas.length) throw new Error(`No built Ada (ada-x.y.z/ada-*.a) in ${deps}: a plain \`porf native\` build makes it`);
  adas.sort((a, b) => Bun.semver.order(a.version, b.version));
  const ada = adas.at(-1)!;
  const adaDir = ada.dir;
  const adaLib = join(ada.dir, ada.archive!);
  console.log(`using ${adaLib}`);
  const uvInclude = (await $`pkg-config --variable=includedir libuv`.text()).trim();
  const uvLib = join((await $`pkg-config --variable=libdir libuv`.text()).trim(), "libuv.a");

  console.log("porf c -O2 + clang -Oz -flto ...");
  await $`${PORF} c -O2 dist/calc.js -o ${OUT}/c/calc.c`.quiet();
  await $`${CC} ${SMALL_BUILD_FLAGS} -I${adaDir} -I${uvInclude} ${OUT}/c/calc.c ${adaLib} ${uvLib} ${SYSTEM_LIBS} -o ${OUT}/calc-small`.quiet();
  await $`strip ${OUT}/calc-small`.quiet();
  rows.push(["calc-small (clang -Oz -flto)", `${OUT}/calc-small`]);
}

const size = (file: string) => Bun.file(file).size;
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(2)} MB`;
const libSize = size(join(OUT, libName));
console.log(`\n${"binary".padEnd(30)} ${"binary".padStart(10)} ${`+ ${libName}`.padStart(22)}`);
for (const [name, file] of rows) {
  console.log(`${name.padEnd(30)} ${mb(size(file)).padStart(10)} ${mb(size(file) + libSize).padStart(22)}`);
}
console.log(`\n${libName} is ${mb(libSize)}; ship it next to the binary (or set OPENTUI_LIB_PATH).`);
console.log(`Run: ./${OUT}/calc`);
