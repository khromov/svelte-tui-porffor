// Bundles the OpenTUI calculator (src/calc/main.js) into one JS file for Porffor:
// Svelte components compiled for opentui-svelte's custom renderer, svelte resolved to its
// custom-renderer runtime, and @opentui/core's Node build (which talks to libopentui via node:ffi).
//
//   bun scripts/build-calc.ts [--entry=src/calc/main.js] [--out=dist/calc.js] [--minify] [--no-patch]
//
// The patches (see README) make @opentui/core's Node build work in Porffor; the patched bundle
// still runs on Node (node --experimental-ffi), which is how they are checked.
import { createSveltePlugin } from "opentui-svelte/bun-plugin";
import { basename, dirname } from "node:path";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const outfile = arg("out") ?? "dist/calc.js";
const patching = !process.argv.includes("--no-patch");

// replace can be computed from the whole (original) file
type Patch = { id: string; file: RegExp; find: string; replace: string | ((file: string) => string) };

const FFI = "__porf_node_ffi";

// the files of @opentui/core's Node build that get patched ([\\/]: Windows paths too)
const CORE_CHUNK = /@opentui[\\/]core[\\/]chunk-node-[^\\/]+\.js$/;
const CORE_INDEX = /@opentui[\\/]core[\\/]index\.node\.js$/;

// Porffor reports itself as Node with V8 0.0.0
const IS_PORFFOR = `process.versions.v8 === "0.0.0"`;

// Porffor's node:ffi calls take at most 8 arguments (8 integer + 8 float registers, no stack
// arguments), and 14 of libopentui's functions take 9 to 13. Under Porffor, those are split out
// of the dlopen() call and called through one inline-C switch (Porffor.c, compiled into the
// binary) that casts each symbol to its prototype, so clang lays out the stack arguments. The
// JS side checks each argument like Porffor's own FFI does, then packs them into a
// BigUint64Array whose address the C reads. On Node nothing changes.
// Only types the packing handles: strings (cstring) and usize fail the build instead.
const C_TYPES: Record<string, string> = {
  ptr: "void*", pointer: "void*", buffer: "void*", function: "void*", callback: "void*",
  u8: "uint8_t", bool: "uint8_t", i8: "int8_t", u16: "uint16_t", i16: "int16_t",
  u32: "uint32_t", i32: "int32_t", u64: "uint64_t", i64: "int64_t",
};
// integer ranges as Porffor's FFI accepts them (64-bit types: safe integers, or any bigint)
const INT_LIMITS: Record<string, [number, number]> = {
  i8: [-128, 127], u8: [0, 255], bool: [0, 255], i16: [-32768, 32767], u16: [0, 65535],
  i32: [-2147483648, 2147483647], u32: [0, 4294967295],
  i64: [-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER], u64: [0, Number.MAX_SAFE_INTEGER],
};
const C_RETURNS: Record<string, (call: string) => string> = {
  void: (call) => `${call}; r = JV_UNDEFINED;`,
  i32: (call) => `r = porf_box_num((f64)(int32_t)${call});`,
  u32: (call) => `r = porf_box_num((f64)(uint32_t)${call});`,
  u8: (call) => `r = porf_box_num((f64)(uint8_t)${call});`,
  bool: (call) => `r = porf_box_num((f64)(uint8_t)${call});`,
};
const RETURN_C_TYPES: Record<string, string> = { void: "void", i32: "int32_t", u32: "uint32_t", u8: "uint8_t", bool: "uint8_t" };

function wideFfiHelpers(file: string): string {
  const seen = new Map<string, { args: string[]; returns: string }>();
  for (const m of file.matchAll(/\n\s*([A-Za-z0-9_]+): \{\s*args: \[([^\]]*)\],\s*returns: "([a-z0-9_]+)"/g)) {
    const args = m[2]!.trim() ? m[2]!.split(",").map((s) => s.trim().replace(/"/g, "")) : [];
    if (args.length > 8 && !seen.has(m[1]!)) seen.set(m[1]!, { args, returns: m[3]! });
  }
  if (seen.size === 0) throw new Error("wide-ffi: no FFI functions with more than 8 arguments found");
  if (seen.size > 32) throw new Error(`wide-ffi: unexpectedly many wide functions (${seen.size})`);

  const names = [...seen.keys()];
  // the argument block holds as many slots as the widest function takes
  const slots = Math.max(...[...seen.values()].map((s) => s.args.length));
  const cases = names.map((name, id) => {
    const { args, returns } = seen.get(name)!;
    const params = args.map((t) => C_TYPES[t] ?? (() => { throw new Error(`wide-ffi: ${name} has a ${t} argument`); })());
    const ret = RETURN_C_TYPES[returns];
    const box = C_RETURNS[returns];
    if (!ret || !box) throw new Error(`wide-ffi: ${name} returns ${returns}`);
    const call = `((${ret} (*)(${params.join(", ")}))f)(${params.map((p, i) => `(${p})a[${i}]`).join(", ")})`;
    return `    case ${id}: ${box(call)} break; /* ${name} */`;
  });

  return `
var __porf_wide_specs = ${JSON.stringify(Object.fromEntries(names.map((n, i) => [n, [i, seen.get(n)!.args]])))};
var __porf_wide_limits = ${JSON.stringify(INT_LIMITS)};
var __porf_wide_block = null;
var __porf_wide_block_ptr = 0;
// one argument as the 64 bits the C reads, checked like Porffor's FFI checks its arguments
function __porf_wide_arg(v, type, name, index) {
  const limits = __porf_wide_limits[type];
  if (limits === undefined) {
    if (v === null || v === undefined) return 0n;
    if (typeof v === "bigint") return BigInt.asUintN(64, v);
    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return ${FFI}.getRawPointer(v);
  } else {
    if (typeof v === "number" && Number.isInteger(v) && v >= limits[0] && v <= limits[1]) return BigInt.asUintN(64, BigInt(v));
    if (typeof v === "bigint" && (type === "i64" || type === "u64")) return BigInt.asUintN(64, v);
  }
  const error = new TypeError(name + ": argument " + index + " must be " + (limits === undefined ? "a buffer, an ArrayBuffer, a bigint or null" : "an integer that fits " + type));
  error.code = "ERR_INVALID_ARG_VALUE"; // like node:ffi
  throw error;
}
function __porf_wide_invoke(id, fn, blk) {
  let r;
  Porffor.c\`{
  const u64 *a = (const u64*)(u64)blk.val;
  const u64 f = (u64)fn.val;
  switch ((i32)id.val) {
${cases.join("\n")}
  }
}\`;
  return r;
}
function __porf_wide_function(lib, name, id, types) {
  return (...args) => {
    // looked up on every call: getSymbol throws once the library is closed, like Porffor's own FFI functions
    const fn = Number(lib.getSymbol(name));
    if (__porf_wide_block === null) {
      __porf_wide_block = new BigUint64Array(${slots});
      __porf_wide_block_ptr = Number(${FFI}.getRawPointer(__porf_wide_block));
    }
    for (let i = 0; i < types.length; i++) __porf_wide_block[i] = __porf_wide_arg(args[i], types[i], name, i);
    return __porf_wide_invoke(id, fn, __porf_wide_block_ptr);
  };
}
function __porf_dlopen(nodeFfi, path, symbols) {
  if (!(${IS_PORFFOR})) return nodeFfi.dlopen(path, normalizeNodeDefinitions(symbols));
  const narrow = {}, wide = [];
  for (const name of Object.keys(symbols)) {
    if ((symbols[name].args ?? []).length > 8) wide.push(name);
    else narrow[name] = symbols[name];
  }
  const out = nodeFfi.dlopen(path, normalizeNodeDefinitions(narrow));
  const functions = { ...out.functions };
  try {
    for (const name of wide) {
      const spec = __porf_wide_specs[name];
      if (spec === undefined || spec[1].join() !== symbols[name].args.join() || symbols[name].returns === undefined) {
        throw new Error("No wide FFI wrapper for " + name + "(" + symbols[name].args.join(", ") + ")");
      }
      out.lib.getSymbol(name); // a missing symbol fails now, like the narrow functions
      functions[name] = __porf_wide_function(out.lib, name, spec[0], spec[1]);
    }
  } catch (error) {
    out.lib.close();
    throw error;
  }
  return { lib: out.lib, functions };
}
`;
}

const PATCHES: Patch[] = [
  {
    id: "wide-ffi",
    file: CORE_CHUNK,
    find: `const { lib, functions } = nodeFfi.dlopen(toNodeLibraryPath(path), normalizeNodeDefinitions(symbols));`,
    replace: `const { lib, functions } = __porf_dlopen(nodeFfi, toNodeLibraryPath(path), symbols);`,
  },
  {
    id: "wide-ffi",
    file: CORE_CHUNK,
    find: `function createNodeBackend(nodeFfi) {`,
    replace: (file) => `${wideFfiHelpers(file)}\nfunction createNodeBackend(nodeFfi) {`,
  },
  {
    // Porffor can't resolve createRequire(import.meta.url)("node:ffi") at runtime: import it statically
    id: "ffi-import",
    file: CORE_CHUNK,
    find: `const nodeFfi = requireModule("node:ffi");`,
    replace: `const nodeFfi = ${FFI};`,
  },
  {
    // ...and drop createRequire, which is otherwise only used for bun:ffi: in Porffor, node:module's
    // require() links every builtin module into the binary, https and tls (so OpenSSL) included
    id: "ffi-import",
    file: CORE_CHUNK,
    find: `var requireModule = createRequire(import.meta.url);`,
    replace: `import * as ${FFI} from "node:ffi";\nvar requireModule = (id) => { throw new Error(\`Cannot require \${id}\`); };`,
  },
  {
    id: "ffi-import",
    file: CORE_CHUNK,
    find: `import { createRequire } from "node:module";`,
    replace: ``,
  },
  {
    // the same for the copy of bun-ffi-structs inlined in @opentui/core, which uses import("node:ffi")
    id: "ffi-import",
    file: CORE_CHUNK,
    find: `return createNodeBackend2(await importModule("node:ffi"));`,
    replace: `return createNodeBackend2(${FFI}.default ?? ${FFI});`,
  },
  {
    // now only reached for bun:ffi; a non-literal import() makes Porffor link every builtin module
    id: "ffi-import",
    file: CORE_CHUNK,
    find: `return import(specifier).then((module) => module.default ?? module);`,
    replace: `return Promise.reject(new Error(\`Cannot import \${specifier}\`));`,
  },
  {
    // Porffor's typed arrays live in its own arena, so it has no zero-copy views of native memory:
    // under Porffor, copy instead (Node keeps its views). A copy is a snapshot: the places that read
    // native memory again later, or write to it, are patched below.
    id: "ffi-copy",
    file: CORE_CHUNK,
    find: `return nodeFfi.toArrayBuffer(toBigIntPointer(pointer) + toNodePointerOffset(offset), length, false);`,
    replace: `return nodeFfi.toArrayBuffer(toBigIntPointer(pointer) + toNodePointerOffset(offset), length, ${IS_PORFFOR});`,
  },
  {
    id: "ffi-copy",
    file: CORE_CHUNK,
    find: `return nodeFfi.toArrayBuffer(toBigIntPointer2(pointer) + BigInt(offset ?? 0), length, false);`,
    replace: `return nodeFfi.toArrayBuffer(toBigIntPointer2(pointer) + BigInt(offset ?? 0), length, ${IS_PORFFOR});`,
  },
  {
    // NativeSpanFeed maps each native chunk once, then reads the spans native code writes into it
    // later: under Porffor, read each span from native memory when it's drained
    id: "ffi-copy",
    file: CORE_INDEX,
    find: `const slice = new Uint8Array(buffer, span.offset, span.len);`,
    replace: `const slice = ${IS_PORFFOR} ? new Uint8Array(toArrayBuffer(span.chunkPtr, span.offset, span.len)) : new Uint8Array(buffer, span.offset, span.len);`,
  },
  {
    // Yoga's text measure callback returns its result by writing to native memory
    id: "ffi-copy",
    file: CORE_CHUNK,
    find: `new Float32Array(toArrayBuffer(output, 0, 8)).set(dimensions);`,
    replace: `${FFI}.setFloat32(BigInt(output), 0, dimensions[0]); ${FFI}.setFloat32(BigInt(output), 4, dimensions[1]);`,
  },
  {
    // the platform package can't be imported from a bundle: without OPENTUI_LIB_PATH,
    // load libopentui from next to the executable
    id: "lib-path",
    file: CORE_CHUNK,
    find: `return (await import(specifier)).default;`,
    replace: String.raw`return process.execPath.replace(/[^/\\]*$/, asset.fileName);`,
  },
  {
    // image loading from URLs: referencing the fetch global links Porffor's https/tls, so OpenSSL
    id: "no-crypto",
    file: CORE_CHUNK,
    find: `response = await (options.fetch ?? globalThis.fetch)(url, { signal: options.signal });`,
    replace: `if (!options.fetch) throw new Error("fetch is not available in this build"); response = await options.fetch(url, { signal: options.signal });`,
  },
  {
    // only used to name an audio recorder's temp files, and it pulls OpenSSL into the binary
    id: "no-crypto",
    file: CORE_INDEX,
    find: `import { randomBytes } from "node:crypto";`,
    replace: `const randomBytes = (n) => ({ toString: () => Array.from({ length: n }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, "0")).join("") });`,
  },
];

const applied = new Map<Patch, number>();

const patchPlugin: Bun.BunPlugin = {
  name: "porffor-patches",
  setup(build) {
    if (!patching) return;
    // one hook per file pattern: Bun only runs the first onLoad hook that matches a file
    const sources = [...new Set(PATCHES.map((p) => p.file.source))];
    for (const source of sources) {
      build.onLoad({ filter: new RegExp(source) }, async ({ path }) => {
        const original = await Bun.file(path).text();
        let src = original;
        for (const patch of PATCHES.filter((p) => p.file.source === source)) {
          const count = src.split(patch.find).length - 1;
          if (count === 0) continue;
          if (count > 1) throw new Error(`${patch.id}: "${patch.find}" occurs ${count} times in ${path}`);
          const replacement = typeof patch.replace === "function" ? patch.replace(original) : patch.replace;
          src = src.replace(patch.find, () => replacement);
          applied.set(patch, (applied.get(patch) ?? 0) + 1);
        }
        return { contents: src, loader: "js" };
      });
    }
  },
};

const result = await Bun.build({
  entrypoints: [arg("entry") ?? "src/calc/main.js"],
  outdir: dirname(outfile),
  naming: basename(outfile),
  target: "node",
  format: "esm",
  minify: process.argv.includes("--minify"),
  conditions: ["svelte-custom-renderer", "production"],
  define: { "process.env.NODE_ENV": '"production"' },
  external: ["node:ffi"],
  plugins: [patchPlugin, createSveltePlugin({ configFile: false })],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

if (patching) {
  const missing = PATCHES.filter((p) => applied.get(p) !== 1);
  if (missing.length) {
    for (const p of missing) console.error(`patch ${p.id} applied ${applied.get(p) ?? 0} times: ${p.find}`);
    process.exit(1);
  }

  // Porffor links modules for what the code references, even if it never runs: these pull in its
  // https/tls (so OpenSSL), or every builtin module. Fail rather than silently grow the binary
  // (e.g. when the app starts using a part of OpenTUI that refers to them).
  const LINK_TRIGGERS: [RegExp, string][] = [
    [/\bglobalThis\.fetch\b/, "globalThis.fetch"],
    [/(?<![\w$.])fetch\(/, "a call to the fetch global"],
    [/\bfrom\s*"(?:node:)?(?:crypto|https|tls|module)"/, "an import of crypto, https, tls or module"],
    [/\bcreateRequire\b/, "createRequire"],
  ];
  const bundle = await result.outputs[0]!.text();
  const found = LINK_TRIGGERS.filter(([re]) => re.test(bundle));
  if (found.length) {
    for (const [re, what] of found) console.error(`bundle refers to ${what} (${re}): Porffor would link OpenSSL or every builtin module`);
    process.exit(1);
  }
}

for (const out of result.outputs) {
  console.log(`${out.path} ${(out.size / 1000).toFixed(1)} KB  ${patching ? `${PATCHES.length} patches` : "unpatched"}`);
}
