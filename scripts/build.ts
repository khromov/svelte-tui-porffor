// Compiles src/App.svelte in SSR mode and bundles it together with svelte/server
// into one self-contained JS file that Porffor can take as input.
//
//   bun scripts/build.ts [--patch=crypto,als,node] [--minify] [--out=dist/bundle.js]
//
// Patches are opt-in and only remove Node-only code paths that a synchronous
// render() of a static component never reaches (see README):
//   crypto  stub sha256() in svelte/internal/server/crypto.js (drops dynamic import("node:crypto"))
//   als     replace import("node:async_hooks") in render-context.js with a rejected promise
//   node    not a source patch: defines globalThis.process and Buffer as undefined, which turns
//           the Node-global checks (process.versions.webcontainer in render-context.js,
//           Buffer.isBuffer in devalue) off, so Porffor doesn't link its process and Buffer modules
import { compile } from "svelte/compiler";
import { basename, dirname } from "node:path";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const patches = new Set((arg("patch") ?? "").split(",").filter(Boolean));
const outfile = arg("out") ?? "dist/bundle.js";
const minify = process.argv.includes("--minify");

const KNOWN_PATCHES = ["crypto", "als", "node"];
const unknown = [...patches].filter((p) => !KNOWN_PATCHES.includes(p));
if (unknown.length) {
  console.error(`unknown patch: ${unknown.join(", ")} (known: ${KNOWN_PATCHES.join(", ")})`);
  process.exit(1);
}

type Replacement = { patch: string; find: string; replace: string };

// file suffix -> exact-text replacements; each requested one must apply exactly once, or the build fails
const REPLACEMENTS: Record<string, Replacement[]> = {
  "svelte/src/internal/server/render-context.js": [
    {
      patch: "als",
      find: "import('node:async_hooks')",
      replace: "Promise.reject(new Error('node:async_hooks is not available'))",
    },
  ],
};

// the `node` patch: Bun replaces these globals at bundle time
const NODE_GLOBALS_DEFINE = { "globalThis.process": "undefined", Buffer: "undefined" };

// replaces svelte/src/internal/server/crypto.js, which must export exactly these.
// Without a source patch, Porffor can map node:crypto to an empty module instead:
//   porf native --alias:node:crypto= dist/patched.js -o app
// That builds without OpenSSL too, but the binary is ~100 KB bigger (+182 KB at porf native's
// defaults), because sha256() and the code around it stay in.
const CRYPTO_EXPORTS = ["base64_encode", "sha256"];
const CRYPTO_STUB = `
export async function sha256() {
	throw new Error('sha256 (CSP script hashes) is not available in this build');
}
export function base64_encode() {
	throw new Error('base64_encode is not available in this build');
}
`;

// times each requested patch was applied: the crypto stub, and each replacement
const applied = new Map<string | Replacement, number>();
const count = (key: string | Replacement) => applied.set(key, (applied.get(key) ?? 0) + 1);

const plugin: Bun.BunPlugin = {
  name: "svelte-ssr-porffor",
  setup(build) {
    build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
      const source = await Bun.file(path).text();
      const { js, warnings } = compile(source, { filename: path, generate: "server" });
      for (const w of warnings) console.warn(w.message);
      return { contents: js.code, loader: "js" };
    });

    if (patches.has("crypto")) {
      build.onLoad({ filter: /svelte[\\/]src[\\/]internal[\\/]server[\\/]crypto\.js$/ }, async ({ path }) => {
        const original = await Bun.file(path).text();
        const exported = [...original.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|var)\s+(\w+)/gm)].map((m) => m[1]).sort();
        if (exported.join() !== CRYPTO_EXPORTS.join() || /^export\s*[{*]/m.test(original)) {
          throw new Error(`crypto patch: ${path} exports ${exported.join(", ")}, expected ${CRYPTO_EXPORTS.join(", ")}`);
        }
        count("crypto");
        return { contents: CRYPTO_STUB, loader: "js" };
      });
    }

    for (const [suffix, reps] of Object.entries(REPLACEMENTS)) {
      const active = reps.filter((r) => patches.has(r.patch));
      if (!active.length) continue;
      // the suffix's "/" also matches Windows' "\\"
      const filter = new RegExp(suffix.split("/").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\\\/]") + "$");
      build.onLoad({ filter }, async ({ path }) => {
        let src = await Bun.file(path).text();
        for (const replacement of active) {
          const { patch, find, replace } = replacement;
          if (src.split(find).length !== 2) throw new Error(`${patch} patch: expected exactly one "${find}" in ${path}`);
          src = src.replace(find, () => replace);
          count(replacement);
        }
        return { contents: src, loader: "js" };
      });
    }
  },
};

const result = await Bun.build({
  entrypoints: ["src/entry.js"],
  outdir: dirname(outfile),
  naming: basename(outfile),
  target: "node",
  format: "esm",
  minify,
  plugins: [plugin],
  define: { "process.env.NODE_ENV": '"production"', ...(patches.has("node") ? NODE_GLOBALS_DEFINE : {}) },
  conditions: ["production"],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

// a patch whose file is no longer part of the bundle never ran: fail instead of shipping it unpatched
const expected: (string | Replacement)[] = [
  ...(patches.has("crypto") ? ["crypto"] : []),
  ...Object.values(REPLACEMENTS).flat().filter((r) => patches.has(r.patch)),
];
const notApplied = expected.filter((key) => applied.get(key) !== 1);
if (notApplied.length) {
  for (const key of notApplied) {
    const what = typeof key === "string" ? `${key} (stub of svelte/src/internal/server/crypto.js)` : `${key.patch} ("${key.find}")`;
    console.error(`patch ${what} applied ${applied.get(key) ?? 0} times, expected once`);
  }
  process.exit(1);
}

for (const out of result.outputs) {
  console.log(`${out.path} ${(out.size / 1000).toFixed(1)} KB  patches=[${[...patches].join(",")}] minify=${minify}`);
}
