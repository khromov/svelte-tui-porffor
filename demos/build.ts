// Builds the size-floor demos with Porffor, checks every binary's output, and prints a size table.
//
//   bun demos/build.ts [--only=hello,svelte-ssr,renderer-static,renderer-reactive,ts] [--analyze]
//   bun demos/build.ts --only=svelte-ssr --quick [--without=cut-id,...]   # measure cuts
//
// Each demo is bundled with Bun (Svelte components compiled by the real compiler, against the real
// runtime), with exact-text patches that cut code the demo never reaches; then built as:
//   porf native      Porffor's defaults (-O3)
//   Porffor's flags  the smallest of -O2/-Os/-Oz, with and without --flto; garbage collector included
//   + --no-gc        the same without the garbage collector (memory is never freed: fine for short runs)
//   clang            porf c -O2 --no-gc, compiled by clang with porf native's flags, LTO, the best -O
//                    level, Mach-O size flags, stripped
// Then the TypeScript experiment (see README.md). --analyze links a clang build with a linker map and
// prints its biggest sections and symbols. --quick builds only porf native -Oz.
import { $ } from "bun";
import { mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { compile } from "svelte/compiler";
import { PORFFOR_CFLAGS, PORFFOR_LDFLAGS, CC, exitOnWindows } from "../scripts/porffor-clang.ts";

exitOnWindows();
$.throws(true);

const ROOT = resolve(import.meta.dir, "..");
const DEMOS = import.meta.dir;
const OUT = join(DEMOS, "out");
const PORF = join(ROOT, "node_modules/.bin/porf");
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const only = arg("only")?.split(",");
const analyze = process.argv.includes("--analyze");
// for measuring cuts: --without=id,id drops patches, --quick builds only porf native -Oz
const without = new Set(arg("without")?.split(",") ?? []);
const quick = process.argv.includes("--quick");
mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------------------------------------
// patches: exact text, each must apply exactly once per build that requests it

// find/replace: exact text. method: a class method's signature line (one tab in, as in Svelte's formatted
// source), whose whole body, up to the next line that is just "\t}", becomes a throw
// fn: a top-level function's signature line, whose body up to the next line that is just "}" becomes a throw
type Patch = { id: string; file: RegExp; why: string } & ({ find: string; replace: string } | { method: string } | { fn: string });

/** stubs a method the demo never calls: it throws if it ever is */
const stub = (id: string, suffix: string, signatures: string[], why: string): Patch[] =>
  signatures.map((method) => ({ id, file: file(suffix), method, why }));

function applyPatch(src: string, patch: Patch, path: string): string {
  if ("fn" in patch) {
    const head = `\n${patch.fn}\n`;
    const count = src.split(head).length - 1;
    if (count !== 1) throw new Error(`${patch.id}: expected one function "${patch.fn}" in ${path}, found ${count}`);
    const start = src.indexOf(head) + 1;
    const end = src.indexOf("\n}\n", start);
    if (end === -1) throw new Error(`${patch.id}: no end for function "${patch.fn}" in ${path}`);
    const body = `${patch.fn}\n\tthrow new Error('${patch.id}: not available in this build');\n}`;
    return src.slice(0, start) + body + src.slice(end + 2);
  }
  if ("method" in patch) {
    const head = `\n\t${patch.method}\n`;
    const count = src.split(head).length - 1;
    if (count !== 1) throw new Error(`${patch.id}: expected one method "${patch.method}" in ${path}, found ${count}`);
    const start = src.indexOf(head) + 1;
    const end = src.indexOf("\n\t}\n", start);
    if (end === -1) throw new Error(`${patch.id}: no end for method "${patch.method}" in ${path}`);
    const body = `\t${patch.method}\n\t\tthrow new Error('${patch.id}: not available in this build');\n\t}`;
    return src.slice(0, start) + body + src.slice(end + 3);
  }
  const count = src.split(patch.find).length - 1;
  if (count !== 1) throw new Error(`${patch.id}: expected one "${patch.find}" in ${path}, found ${count}`);
  return src.replace(patch.find, () => patch.replace);
}

/** a file path suffix (with "/"), as a pattern that also matches Windows paths */
const file = (suffix: string) =>
  new RegExp(suffix.split("/").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\\\/]") + "$");

const SSR_PATCHES: Patch[] = [
  {
    // the whole body, so nothing else in crypto.js stays referenced (base64_encode, TextEncoder, btoa)
    id: "ssr-crypto",
    file: file("svelte/src/internal/server/crypto.js"),
    find: [
      `\ttext_encoder ??= new TextEncoder();`,
      ``,
      `\t// @ts-expect-error`,
      `\tcrypto ??= globalThis.crypto?.subtle?.digest`,
      `\t\t? globalThis.crypto`,
      `\t\t: // @ts-ignore - we don't install node types in the prod build`,
      `\t\t\t// don't use import('node:crypto') directly because static analysers will think we rely on node when we don't`,
      `\t\t\t(await obfuscated_import('node:crypto')).webcrypto;`,
      ``,
      `\tconst hash_buffer = await crypto.subtle.digest('SHA-256', text_encoder.encode(data));`,
      ``,
      `\treturn base64_encode(hash_buffer);`,
    ].join("\n"),
    replace: `\tthrow new Error('sha256 (CSP script hashes) is not available in this build');`,
    why: "sha256() (CSP hashes of hydration scripts) imports node:crypto and refers to globalThis.crypto: Porffor links OpenSSL",
  },
  {
    id: "ssr-async-hooks",
    file: file("svelte/src/internal/server/render-context.js"),
    find: `import('node:async_hooks')`,
    replace: `Promise.reject(new Error('node:async_hooks is not available'))`,
    why: "only async SSR (await render()) uses AsyncLocalStorage",
  },
  {
    id: "ssr-node-globals",
    file: file("svelte/src/internal/server/render-context.js"),
    find: `!!globalThis.process?.versions?.webcontainer`,
    replace: `false`,
    why: "a StackBlitz check: referring to process links Porffor's process module",
  },
  {
    id: "ssr-node-globals",
    file: file("devalue/src/utils.js"),
    find: `typeof Buffer !== 'undefined' && Buffer.isBuffer(thing)`,
    replace: `false`,
    why: "referring to Buffer links Porffor's buffer module",
  },
  // the Renderer class: Porffor compiles every method (any can be called dynamically), so methods
  // for features a static component doesn't use are stubbed
  {
    id: "ssr-async",
    file: file("svelte/src/internal/server/renderer.js"),
    find: [
      `\t\t\t\t\t() =>`,
      `\t\t\t\t\t\tinit_render_context().then(() =>`,
      `\t\t\t\t\t\t\twith_render_context(() => Renderer.#render_async(component, options))`,
      `\t\t\t\t\t\t)`,
    ].join("\n"),
    replace: `\t\t\t\t\t() => Promise.reject(new Error('ssr-async: not available in this build'))`,
    why: "async SSR (await render()) and hydratables: devalue's serializer, AsyncLocalStorage",
  },
  ...stub(
    "ssr-async",
    "svelte/src/internal/server/renderer.js",
    [
      "static async #render_async(component, options) {",
      "async #collect_content_async(content = { head: '', body: '' }) {",
      "async #collect_hydratables() {",
      "async #hydratable_block(ctx) {",
    ],
    "async SSR (await render()) and hydratables: devalue's serializer, AsyncLocalStorage",
  ),
  ...stub(
    "ssr-select",
    "svelte/src/internal/server/renderer.js",
    ["select(attrs, fn, css_hash, classes, styles, flags, is_rich) {", "option(attrs, body, css_hash, classes, styles, flags, is_rich) {"],
    "<select>/<option>: the attributes() helper, clsx, styles, a large Unicode regex",
  ),
  ...stub(
    "ssr-boundary",
    "svelte/src/internal/server/renderer.js",
    ["boundary(props, children_fn) {", "static #serialize_failed_boundary(error) {"],
    "<svelte:boundary>",
  ),
  // dev-mode element validation (server/dev.js): its functions are dropped as unused, but a spread in
  // a top-level table keeps the tables. The same object built with a pure call can be dropped too.
  {
    id: "ssr-tree-validation",
    file: file("svelte/src/html-tree-validation.js"),
    find: `const disallowed_children = {\n\t...autoclosing_children,`,
    replace: `const disallowed_children = /* @__PURE__ */ Object.assign({}, autoclosing_children, {`,
    why: "dev-mode HTML tree validation tables",
  },
  {
    id: "ssr-tree-validation",
    file: file("svelte/src/html-tree-validation.js"),
    find: `\t'#document': { only: ['html'] }\n};`,
    replace: `\t'#document': { only: ['html'] }\n});`,
    why: "dev-mode HTML tree validation tables",
  },
  ...stub(
    "ssr-abort-signal",
    "svelte/src/internal/server/renderer.js",
    ["get_abort_signal() {"],
    "getAbortSignal(): new AbortController links Porffor's EventTarget and DOMException",
  ),
  // only for this component: a static element renders with push() alone
  ...stub(
    "ssr-blocks",
    "svelte/src/internal/server/renderer.js",
    [
      "head(fn) {",
      "title(fn) {",
      "async_block(blockers, fn) {",
      "async(blockers, fn) {",
      "run(thunks) {",
      "child_block(fn) {",
      "child(fn) {",
      "component(fn, component_fn) {",
      "copy() {",
      "subsume(other) {",
      "track(promise) {",
      "async settle() {",
    ],
    "child components, blocks, <svelte:head>, {#await}: a static element needs only push()",
  ),
];

const RENDERER_PATCHES: Patch[] = [
  {
    id: "renderer-custom-element",
    file: file("svelte/src/internal/client/dom/elements/custom-element.js"),
    find: `if (typeof HTMLElement === 'function') {`,
    replace: `if (false) {`,
    why: "custom elements (<svelte:options customElement>), which need a DOM; they also keep the legacy class component API and hydrate()",
  },
  {
    id: "renderer-delegation",
    file: file("svelte/src/internal/client/render.js"),
    find: [
      `\t\tvar stop_listening = renderer`,
      `\t\t\t? null`,
      `\t\t\t: listen_to_delegated_events(/** @type {EventTarget} */ (target));`,
    ].join("\n"),
    replace: `\t\tvar stop_listening = null;`,
    why: "DOM event delegation, which mount() skips with a custom renderer; it uses document and setTimeout (Porffor's timers)",
  },
  {
    id: "renderer-crossing",
    file: file("svelte/src/internal/client/custom-renderer/cross.js"),
    fn: "export function cross(renderer, anchor, render) {",
    why: "crossing between renderers (DOM inside a custom renderer or the reverse): never happens with one renderer",
  },
  // hydrating is only ever set by hydrate(), which custom renderers don't use
  {
    id: "renderer-hydration",
    file: file("svelte/src/internal/client/dom/blocks/boundary.js"),
    find: [
      `\t\t\tif (hydrating) {`,
      `\t\t\t\tconst comment_data = read_hydration_instruction(`,
      `\t\t\t\t\t/** @type {TemplateNode} */ (this.#hydrate_open)`,
      `\t\t\t\t);`,
      `\t\t\t\thydrate_next();`,
      ``,
      `\t\t\t\tconst server_rendered_pending = async_mode_flag && comment_data === HYDRATION_START_ELSE;`,
      `\t\t\t\tconst server_rendered_failed = comment_data.startsWith(HYDRATION_START_FAILED);`,
      ``,
      `\t\t\t\tif (server_rendered_failed) {`,
      `\t\t\t\t\t// Server rendered the failed snippet - hydrate it.`,
      `\t\t\t\t\t// The serialized error is embedded in the comment: <!--[?<json>-->`,
      `\t\t\t\t\tconst serialized_error = JSON.parse(comment_data.slice(HYDRATION_START_FAILED.length));`,
      `\t\t\t\t\tthis.#hydrate_failed_content(serialized_error);`,
      `\t\t\t\t} else if (server_rendered_pending) {`,
      `\t\t\t\t\tthis.#hydrate_pending_content();`,
      `\t\t\t\t} else {`,
      `\t\t\t\t\tthis.#hydrate_resolved_content();`,
      `\t\t\t\t}`,
      `\t\t\t} else {`,
      `\t\t\t\tthis.#render();`,
      `\t\t\t}`,
    ].join("\n"),
    replace: `\t\t\tthis.#render();`,
    why: "hydrating server-rendered boundaries (JSON.parse of a serialized error)",
  },
  ...stub(
    "renderer-hydration",
    "svelte/src/internal/client/dom/blocks/boundary.js",
    ["#hydrate_resolved_content() {", "#hydrate_pending_content() {", "#hydrate_failed_content(error) {"],
    "hydrating server-rendered boundaries",
  ),
];

// ---------------------------------------------------------------------------------------------
// bundling

type Mode = "plain" | "server" | "renderer";

// Svelte reads esm-env's DEV and BROWSER, which the production + node conditions resolve to false. Bun
// bundles them as a shared variable (`if (false_default)`), which it can't fold, so dev-only code
// stays. As module-local constants, the syntax minifier drops it. Cut id: "esm-env".
const ESM_ENV = /^import \{([^}]*)\} from 'esm-env';$/m;
const ESM_ENV_VALUES: Record<string, string> = { DEV: "false", BROWSER: "false" };

async function bundle(name: string, entry: string, mode: Mode, allPatches: Patch[]): Promise<string> {
  const patches = allPatches.filter((p) => !without.has(p.id));
  const inlineEsmEnv = mode !== "plain" && !without.has("esm-env");
  const applied = new Map<Patch, number>();
  let esmEnvFiles = 0;
  const outfile = join(OUT, `${name}.js`);
  const plugin: Bun.BunPlugin = {
    name: "demos",
    setup(build) {
      build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => {
        const { js } = compile(await Bun.file(path).text(), {
          filename: path,
          generate: mode === "server" ? "server" : "client",
          ...(mode === "renderer" ? { experimental: { customRenderer: "demo-renderer" } } : {}),
        });
        return { contents: js.code, loader: "js" };
      });
      // compiled components import their renderer as `demo-renderer`
      build.onResolve({ filter: /^demo-renderer$/ }, () => ({ path: join(DEMOS, "custom-renderer/renderer.js") }));
      // one hook for every file that gets changed: Bun runs only the first onLoad hook that matches
      build.onLoad({ filter: /node_modules[\\/](svelte|devalue)[\\/].*\.js$/ }, async ({ path }) => {
        let src = await Bun.file(path).text();
        if (inlineEsmEnv) {
          src = src.replace(ESM_ENV, (_, names: string) => {
            esmEnvFiles++;
            return names
              .split(",")
              .map((n) => n.trim())
              .map((n) => {
                if (!(n in ESM_ENV_VALUES)) throw new Error(`esm-env: unexpected import ${n} in ${path}`);
                return `const ${n} = ${ESM_ENV_VALUES[n]};`;
              })
              .join(" ");
          });
        }
        for (const patch of patches.filter((p) => p.file.test(path))) {
          src = applyPatch(src, patch, path);
          applied.set(patch, (applied.get(patch) ?? 0) + 1);
        }
        return { contents: src, loader: "js" };
      });
    },
  };
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: dirname(outfile),
    naming: basename(outfile),
    target: "node",
    format: "esm",
    conditions: mode === "renderer" ? ["svelte-custom-renderer", "production"] : ["production"],
    define: { "process.env.NODE_ENV": '"production"' },
    // constant folding and dead-code removal; names stay readable
    minify: { syntax: inlineEsmEnv, whitespace: false, identifiers: false },
    plugins: [plugin],
  });
  if (!result.success) throw new AggregateError(result.logs, `bundling ${name} failed`);
  if (inlineEsmEnv) {
    const text = await Bun.file(outfile).text();
    if (esmEnvFiles === 0 || text.includes("false_default")) throw new Error(`${name}: esm-env was not inlined (${esmEnvFiles} files)`);
  }
  const missing = patches.filter((p) => applied.get(p) !== 1);
  if (missing.length) throw new Error(`${name}: patches not applied exactly once: ${missing.map((p) => p.id).join(", ")}`);
  return outfile;
}

// ---------------------------------------------------------------------------------------------
// building

const kb = (bytes: number) => `${(bytes / 1000).toFixed(1)} KB`;
let failed = 0;

/** runs a binary and checks its output; a wrong output fails the whole run */
async function check(file: string, expected: string, label: string) {
  const out = await $`${file}`.nothrow().quiet();
  const ok = out.exitCode === 0 && out.stdout.toString() === expected;
  if (!ok) {
    failed++;
    console.error(`  ${label}: wrong output (exit ${out.exitCode}): ${JSON.stringify(out.stdout.toString().slice(0, 200))}`);
  }
  return ok;
}

async function porfNative(input: string, out: string, flags: string[]) {
  rmSync(out, { force: true });
  await $`${PORF} native ${flags} ${input} -o ${out}`.quiet();
  return out;
}

// the best Porffor flags depend on the program: -O2 with LTO for tiny ones (split builds of ES modules
// skip LTO by default), -Oz for big ones (where -O2 inlining grows the code)
const PORF_CANDIDATES = [["-O2", "--flto"], ["-Os", "--flto"], ["-Oz"], ["-Oz", "--flto"]];

/** porf native with each candidate flag set (plus extra); keeps the smallest correct binary */
async function porfBest(input: string, base: string, extra: string[], expected: string): Promise<[string, string[]]> {
  let best: [string, string[], number] | null = null;
  for (const candidate of PORF_CANDIDATES) {
    const flags = [...candidate, ...extra];
    const out = await porfNative(input, `${base}${flags.join("")}`, flags);
    if (!(await check(out, expected, `${basename(base)} porf ${flags.join(" ")}`))) continue;
    const size = Bun.file(out).size;
    if (!best || size < best[2]) best = [out, flags, size];
  }
  if (!best) throw new Error(`${basename(base)}: no correct porf build`);
  return [best[0], best[1]];
}

// Mach-O metadata clang adds and nothing here needs
const CLANG_SIZE_LDFLAGS = ["-Wl,-no_function_starts", "-Wl,-no_data_in_code_info"];

/** porf c, then clang at each -O level with LTO, stripped; keeps the smallest correct binary */
async function porfClang(input: string, base: string, porfFlags: string[], expected: string): Promise<[string, string]> {
  const c = `${base}.c`;
  await $`${PORF} c ${porfFlags} ${input} -o ${c}`.quiet();
  let best: [string, string, number] | null = null;
  for (const level of ["-O1", "-O2", "-Os", "-Oz"]) {
    const out = `${base}${level}`;
    await $`${CC} ${level} -flto -w ${PORFFOR_CFLAGS} ${PORFFOR_LDFLAGS} ${CLANG_SIZE_LDFLAGS} ${c} -lm -o ${out}`.quiet();
    await $`strip ${out}`.quiet();
    if (!(await check(out, expected, `${basename(base)} clang ${level}`))) continue;
    const size = Bun.file(out).size;
    if (!best || size < best[2]) best = [out, level, size];
  }
  if (!best) throw new Error(`${basename(base)}: no correct clang build`);
  return [best[0], best[1]];
}

async function mapSummary(input: string, out: string, porfFlags: string[]) {
  const c = `${out}.c`;
  await $`${PORF} c ${porfFlags} ${input} -o ${c}`.quiet();
  const map = `${out}.map`;
  await $`${CC} -O2 -flto -w ${PORFFOR_CFLAGS} ${PORFFOR_LDFLAGS} -Wl,-map,${map} ${c} -lm -o ${out}`.quiet();
  const text = await Bun.file(map).text();
  const sections: [number, number, string][] = [];
  const symbols: [number, string, string][] = [];
  let part = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("# Sections:")) part = "sections";
    else if (line.startsWith("# Symbols:")) part = "symbols";
    else if (line.startsWith("# Dead Stripped")) part = "";
    else if (line.startsWith("0x") && part === "sections") {
      const [address, size, , section] = line.split(/\s+/);
      sections.push([parseInt(address!, 16), parseInt(size!, 16), section!]);
    } else if (line.startsWith("0x") && part === "symbols") {
      const m = /^(0x[0-9A-F]+)\s+(0x[0-9A-F]+)\s+\[\s*\d+\]\s+(.*)$/.exec(line);
      if (!m) continue;
      const address = parseInt(m[1]!, 16);
      const section = sections.find(([a, s]) => address >= a && address < a + s)?.[2] ?? "?";
      if (section !== "__bss") symbols.push([parseInt(m[2]!, 16), m[3]!, section]);
    }
  }
  console.log(`  sections: ${sections.filter(([, , s]) => s !== "__bss").map(([, size, s]) => `${s} ${size}`).join(", ")}`);
  for (const [size, name, section] of symbols.sort((a, b) => b[0] - a[0]).slice(0, 12)) {
    console.log(`  ${String(size).padStart(7)}  ${section.padEnd(10)} ${name}`);
  }
}

// ---------------------------------------------------------------------------------------------
// demos

type Demo = { name: string; expected: string; input: () => Promise<string>; porfFlags?: string[] };

const DEMO_LIST: Demo[] = [
  {
    name: "hello",
    expected: "hello world\n",
    input: () => bundle("hello", join(DEMOS, "hello/hello.js"), "plain", []),
  },
  {
    name: "svelte-ssr",
    expected: "<!--[--><h1>Hello world</h1><!--]-->\n",
    input: () => bundle("svelte-ssr", join(DEMOS, "svelte-ssr/main.js"), "server", SSR_PATCHES),
  },
  {
    name: "renderer-static",
    // mount() leaves an anchor comment after the component
    expected: "<h1>Hello world</h1><!---->\n",
    input: () => bundle("renderer-static", join(DEMOS, "custom-renderer/static.js"), "renderer", RENDERER_PATCHES),
  },
  {
    name: "renderer-reactive",
    expected: [0, 1, 2, 3].map((n) => `<h1>Count: ${n}</h1><!---->\n`).join(""),
    input: () => bundle("renderer-reactive", join(DEMOS, "custom-renderer/reactive.js"), "renderer", RENDERER_PATCHES),
  },
];

const rows: string[][] = [];
for (const demo of DEMO_LIST.filter((d) => !only || only.includes(d.name))) {
  const input = await demo.input();
  const base = join(OUT, demo.name);
  const js = kb(Bun.file(input).size);

  if (quick) {
    const out = await porfNative(input, `${base}-quick`, ["-Oz"]);
    await check(out, demo.expected, `${demo.name} -Oz`);
    console.log(`${demo.name}: ${js} of JS, porf native -Oz ${kb(Bun.file(out).size)}`);
    continue;
  }
  console.log(`${demo.name}: ${js} of JS`);

  const defaults = await porfNative(input, `${base}-porf`, []);
  await check(defaults, demo.expected, `${demo.name} porf`);
  const [gcFile, gcFlags] = await porfBest(input, `${base}-porf`, [], demo.expected);
  const [noGcFile, noGcFlags] = await porfBest(input, `${base}-porf`, ["--no-gc"], demo.expected);
  const [clangFile, level] = await porfClang(input, `${base}-clang`, ["-O2", "--no-gc"], demo.expected);

  const size = (f: string) => kb(Bun.file(f).size);
  rows.push([
    demo.name,
    js,
    size(defaults),
    `${size(gcFile)} (${gcFlags.join(" ")})`,
    `${size(noGcFile)} (${noGcFlags.filter((f) => f !== "--no-gc").join(" ")})`,
    `${size(clangFile)} (${level})`,
  ]);

  if (analyze) await mapSummary(input, `${base}-map`, ["-O2", "--no-gc"]);
}

// ---------------------------------------------------------------------------------------------
// TypeScript experiment: with TS input, Porffor reads type annotations on variables, parameters and
// return types into its type inference (compiler/codegen.js, behind the optTypes pref, on by default),
// without checking them. Here the compiled component in each bundle is hand-annotated (with true
// types only), and the bundle is built as JS, as TS without annotations, and as annotated TS.

type TsExperiment = { demo: string; find: string; typed: string };

const TS_EXPERIMENTS: TsExperiment[] = [
  {
    demo: "svelte-ssr",
    find: ["function App($$renderer) {", '  $$renderer.push("<h1>Hello world</h1>");', "}"].join("\n"),
    typed: ["function App($$renderer: Renderer): void {", '  $$renderer.push("<h1>Hello world</h1>");', "}"].join("\n"),
  },
  {
    demo: "renderer-reactive",
    find: [
      `var root = from_tree([["h1", null, " "]]);`,
      `function Counter($$anchor, $$props) {`,
      `  if (is_crossing(renderer_default))`,
      `    return cross(renderer_default, $$anchor, ($$anchor) => Counter($$anchor, $$props));`,
      `  var $$previous_renderer = push_renderer(renderer_default);`,
      `  try {`,
      `    let increment = function() {`,
      `      update(count);`,
      `    };`,
      `    push($$props, !0);`,
      `    let count = state(0);`,
      `    var $$exports = { increment }, h1 = root(), text = only_child(h1);`,
      `    return template_effect(() => set_text(text, \`Count: \${get(count) ?? ""}\`)), append($$anchor, h1), pop($$exports);`,
    ].join("\n"),
    typed: [
      `var root: () => object = from_tree([["h1", null, " "]]);`,
      `function Counter($$anchor: object, $$props: object): object {`,
      `  if (is_crossing(renderer_default))`,
      `    return cross(renderer_default, $$anchor, ($$anchor: object): object => Counter($$anchor, $$props));`,
      `  var $$previous_renderer = push_renderer(renderer_default);`,
      `  try {`,
      `    let increment = function(): void {`,
      `      update(count);`,
      `    };`,
      `    push($$props, !0);`,
      `    let count: object = state(0);`,
      `    var $$exports: object = { increment }, h1: object = root(), text: object = only_child(h1);`,
      `    return template_effect((): void => set_text(text, \`Count: \${get(count) ?? ""}\`)), append($$anchor, h1), pop($$exports);`,
    ].join("\n"),
  },
];

const tsRows: string[][] = [];
if (!quick && (!only || only.includes("ts"))) {
  for (const experiment of TS_EXPERIMENTS) {
    const demo = DEMO_LIST.find((d) => d.name === experiment.demo)!;
    const js = await Bun.file(await demo.input()).text();
    if (js.split(experiment.find).length !== 2) throw new Error(`ts ${experiment.demo}: the compiled component isn't in the bundle as expected`);
    const variants: [string, string, string][] = [
      ["JS", "js", js],
      ["TS, no annotations", "ts", js],
      ["TS, annotated", "ts", js.replace(experiment.find, () => experiment.typed)],
    ];
    for (const [label, ext, source] of variants) {
      // a new file name each time: Porffor caches compiled units per entry path
      const input = join(OUT, `ts-${experiment.demo}-${label.replace(/\W+/g, "-")}-${Date.now()}.${ext}`);
      await Bun.write(input, source);
      const out = input.replace(/\.[jt]s$/, "");
      const started = performance.now();
      await porfNative(input, out, ["-Oz"]);
      const compileMs = performance.now() - started;
      rmSync(input);
      if (!(await check(out, demo.expected, `ts ${experiment.demo} ${label}`))) continue;
      const runs: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t = performance.now();
        await $`${out}`.quiet();
        runs.push(performance.now() - t);
      }
      runs.sort((a, b) => a - b);
      tsRows.push([experiment.demo, label, kb(Bun.file(out).size), `${(compileMs / 1000).toFixed(1)} s`, `${runs[10]!.toFixed(2)} ms`]);
      rmSync(out);
    }
  }
}

if (rows.length) {
  const header = ["demo", "JS", "porf native", "Porffor flags", "+ --no-gc", "clang, --no-gc"];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  console.log("\n" + header.map((h, i) => h.padEnd(widths[i]!)).join("  "));
  for (const row of rows) console.log(row.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join("  "));
  console.log(`\nmacOS ${process.arch}, ${(await $`${PORF} --version`.nothrow().text()).trim()}, Svelte ${(await Bun.file(join(ROOT, "node_modules/svelte/package.json")).json()).version}`);
}

if (tsRows.length) {
  const header = ["demo", "variant", "size", "compile", "run (median of 20)"];
  const widths = header.map((h, i) => Math.max(h.length, ...tsRows.map((r) => r[i]!.length)));
  console.log("\nTypeScript (porf native -Oz)\n" + header.map((h, i) => h.padEnd(widths[i]!)).join("  "));
  for (const row of tsRows) console.log(row.map((c, i) => (i < 2 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join("  "));
}

if (failed) {
  console.error(`\n${failed} build(s) printed the wrong output`);
  process.exit(1);
}
