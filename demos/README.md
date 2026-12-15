# Size floors

How small Porffor binaries get, from a plain `console.log` to Svelte's client runtime:

- `hello/`: `console.log("hello world")`
- `svelte-ssr/`: a component that is just `<h1>Hello world</h1>`, rendered with `svelte/server`'s `render()`
- `custom-renderer/`: a minimal Svelte custom renderer that prints the node tree, in two variants:
  - `static`: mounts `<h1>Hello world</h1>`
  - `reactive`: a `$state` counter, incremented three times

```bash
bun demos/build.ts             # builds every variant, checks each binary's output, prints the tables (~3 minutes)
bun demos/build.ts --analyze   # also prints each demo's biggest sections and symbols, from a linker map
```

The Svelte demos use the compiler's real output and the real runtime. Code a demo never reaches is cut
with exact-text patches, which fail the build if they don't apply exactly once, or with a Bun `define`
where that's enough (see `build.ts`).

## Results

macOS arm64, Porffor 0.0.0-alpha.27, Svelte 5.61.0. KB = 1000 bytes.

| Demo | JS | `porf native` | Porffor's flags | + `--no-gc` | clang |
| --- | --- | --- | --- | --- | --- |
| hello | 0.1 KB | 167.6 KB | 84.0 KB (`-O2 --flto`) | 33.8 KB | 33.8 KB |
| svelte-ssr | 11.4 KB | 449.2 KB | 268.0 KB (`-Oz --flto`) | 234.6 KB | 233.2 KB |
| custom-renderer, static | 92.4 KB | 912.9 KB | 567.1 KB (`-Oz --flto`) | 517.2 KB | 514.4 KB |
| custom-renderer, reactive | 107.0 KB | 995.7 KB | 601.2 KB (`-Oz`) | 567.0 KB | 563.9 KB |

- **`porf native`**: no flags.
- **Porffor's flags**: the smallest of `-O2`/`-Os`/`-Oz`, each with and without `--flto`, keeping the
  garbage collector.
- **`+ --no-gc`**: the same without the garbage collector. Memory is never freed, which is fine for
  short-lived programs.
- **clang**: `porf c -O2 --no-gc`, compiled by clang with `porf native`'s flags plus LTO, the best
  `-O` level, without Mach-O function starts and data-in-code info, and stripped.

For reference, a plain C hello world (`clang -Oz`, stripped) is 33.4 KB here. On macOS arm64, files are
laid out in 16 KB pages, so sizes move in 16 KB steps.

### What's left

- **hello:** with the garbage collector, 28.5 KB of the 29.8 KB of code is the collector and allocator,
  plus 7.3 KB of its tables and 9.1 KB of static data. Without it, 2 KB of code and 9 KB of data are
  left. That fits the smallest Mach-O layout, so it's within 0.4 KB of plain C.
- **svelte-ssr** (clang build): about 95 KB is Porffor's object machinery (property access, inline
  caches, shapes), 17 KB a call-dispatch table that grows with the number of functions, 31 KB static
  data. Only 10 KB is the bundle's own code.
- **custom-renderer, reactive** (clang build): 170 KB of Porffor built-ins, 123 KB of runtime (most of
  it call dispatch), 110 KB of Svelte's reactivity core (signals, effects, batching, flushing), and
  79 KB of static data.

### Flags that matter

- **`-O`:** the default `-O3` is never smallest. `-O2` wins for tiny programs and `-Oz` for big ones,
  but `-Oz` makes hello world bigger (118 KB against 84 KB at `-O2`).
- **`--flto`:** `porf native` builds ES modules (anything in a `"type": "module"` package, like these
  bundles) in split units and skips LTO for them. That doubles hello world (168 KB → 84 KB with
  `--flto`). For big programs, LTO at `-O2` inlines across units and grows them instead.
- **`--no-gc`:** drops the garbage collector, about 50 KB.
- **`--no-lazy-objects`:** turning this default off makes hello world 1.16 MB.
- **No effect on hello world:** `-s` (output is already stripped), `--no-ic`, `--no-ct-hash`,
  `--no-closures`, `--no-indirect-calls`, `--no-opt-unused`, `--no-opt-types`.

## What was cut

Each cut is measured alone: `porf native -Oz` with every other cut in place, then without that one
(`bun demos/build.ts --only=<demo> --quick --without=<id>`). Two of them are Bun `define`s, not source
patches.

| Cut | What it removes | Saved |
| --- | --- | --- |
| `ssr-async` | async SSR and hydratables (`await render()`), with devalue's serializer and `sha256()` for CSP hashes, whose `node:crypto` reference makes Porffor link OpenSSL | 4,035 KB (4,319.5 → 284.9 KB) |
| `ssr-select` | `<select>`/`<option>`: the `attributes()` helper, clsx, styles, a large Unicode regex | 116 KB |
| `ssr-boundary` | `<svelte:boundary>` | 100 KB |
| `ssr-abort-signal` | `getAbortSignal()`: `define: { AbortController: "undefined" }`, as one `new AbortController` links Porffor's EventTarget and DOMException | 166 KB |
| `ssr-tree-validation` | dev-only HTML validation tables, kept by a spread in a top-level object | 2.3 KB of JS, no measurable binary change |
| `ssr-blocks` | child components, blocks, `<svelte:head>`, `{#await}`: a static element only needs `push()` | 17 KB |
| `esm-env` | renderer demos only: dev-only code. Bun bundles esm-env's `DEV` as a shared variable it can't fold, so it's inlined per module | 50 KB |
| `renderer-custom-element` | custom elements, which need a DOM, and with them the legacy class-component API and `hydrate()`: `define: { HTMLElement: "undefined" }` | 83 KB |
| `renderer-delegation` | DOM event delegation, which `mount()` skips with a custom renderer (it also used `setTimeout`) | 17 KB |
| `renderer-crossing` | crossing between renderers, which can't happen with only one | 50 KB |
| `renderer-hydration` | hydrating server-rendered boundaries (`JSON.parse`) | 17 KB |

SSR sizes are for `svelte-ssr` (284.9 KB with every cut; 4,352.8 KB with none, which needs OpenSSL to
build), renderer sizes for `renderer-reactive` (601.2 KB with every cut; 767.3 KB with none).

Svelte's server `Renderer` is a class, and Porffor compiles every method, because any of them can be
called dynamically. So unused methods cost size even though nothing calls them. Most cuts hold for any
app of the same kind:
- any synchronous SSR app without CSP hashes or `getAbortSignal()`;
- any app with a single custom renderer and no custom elements.

`ssr-select`, `ssr-boundary` and `ssr-blocks` only hold for components that don't use those features.

## TypeScript

With TypeScript input, Porffor reads type annotations on variables, parameters and return types into
its type inference, without checking them (`compiler/codegen.js`, behind the `optTypes` pref, which is
on by default). To test whether it helps, the compiled component in each bundle was hand-annotated with
true types, and the bundle built three ways:

| Demo | Variant | Size | Compile | Run (median of 20) |
| --- | --- | --- | --- | --- |
| svelte-ssr | JS | 284.9 KB | 1.3 s | 1.88 ms |
| svelte-ssr | TS, no annotations | 285.0 KB | 1.3 s | 2.00 ms |
| svelte-ssr | TS, annotated | 285.0 KB | 1.3 s | 1.83 ms |
| custom-renderer, reactive | JS | 601.2 KB | 2.4 s | 2.10 ms |
| custom-renderer, reactive | TS, no annotations | 601.3 KB | 2.4 s | 1.93 ms |
| custom-renderer, reactive | TS, annotated | 601.2 KB | 2.5 s | 1.96 ms |

There's no difference. The annotated and unannotated TS produce the same C, apart from names derived
from source offsets. The differences above are noise. A compiled Svelte component works with objects
and functions, which Porffor boxes either way, and the untyped runtime makes up nearly all of the
binary. A numeric loop annotated with `number` also compiled to the same function signatures, because
Porffor already infers numbers. Hello world has nothing to annotate.
