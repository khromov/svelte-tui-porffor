# svelte-tui-porffor

A Svelte 5 terminal calculator, rendered with [opentui-svelte](https://github.com/paoloricciuti/opentui-svelte)
(a Svelte custom renderer for [OpenTUI](https://github.com/anomalyco/opentui)) and compiled to a native
executable with [Porffor](https://porffor.dev).

[![The compiled calculator, driven with clicks and typing: 12 × 3, chained operations, 22 / 7 and 0.1 + 0.2](media/demo.gif)](media/demo.mp4)

## Requirements

- [Bun](https://bun.sh)
- macOS or Linux (arm64 or x64), with clang, pkg-config and libuv:
  - macOS: `xcode-select --install`, then `brew install pkg-config libuv`
  - Debian/Ubuntu: `sudo apt install clang pkg-config libuv1-dev`
- Windows: Porffor has no Windows build, so compile in WSL. Running the app with Bun (`bun run calc`)
  doesn't need Porffor (untested on Windows).

## Run

```bash
bun i
bun run calc
```

## Compile and run the executable

```bash
bun run calc:native   # a couple of minutes
./out/calc/calc
```

The executable loads OpenTUI's native library (`libopentui.dylib` or `libopentui.so`), which the build
copies next to it in `out/calc/`: keep the two together. On Linux it also links the system's libuv, so
machines that run it need `libuv1`. `bun run calc:native:small` also builds a smaller
`out/calc/calc-small` with clang `-Oz -flto` (a few more minutes), which links libuv statically.

Type `0-9 . + - * /`, Enter, Backspace and Esc, or click the keys; `q` quits. `bun test` runs the
tests, and `bun run native` builds a server-rendered Svelte "Hello world" in several variants and
prints their sizes.

<details>
<summary>Compile and run all examples</summary>

```bash
bun run build:all   # everything below, about 10 minutes
```

| Example | Build | Run |
| --- | --- | --- |
| Terminal calculator | `bun run calc:native` | `./out/calc/calc` |
| Terminal calculator, smaller build | `bun run calc:native:small` | `./out/calc/calc-small` |
| Svelte SSR Hello world, in several variants | `bun run native` | `./out/svelte-patched-porf-O2` |
| Size floor: `console.log("hello world")` | `bun run demos` | `./demos/out/hello-porf` |
| Size floor: Svelte SSR `<h1>Hello world</h1>` | `bun run demos` | `./demos/out/svelte-ssr-porf` |
| Size floor: Svelte custom renderer, static | `bun run demos` | `./demos/out/renderer-static-porf` |
| Size floor: Svelte custom renderer, `$state` counter | `bun run demos` | `./demos/out/renderer-reactive-porf` |

`bun run native` and `bun run demos` run every binary they build, check its output, and print a size
table. Besides the binaries above, which use Porffor's defaults, they leave the other variants next to
them: `out/` has `plain-*` (a plain `console.log`), `svelte-patched-porf-O3` and
`svelte-patched-clang-Oz-lto`; `demos/out/` has `<demo>-porf-<flags>` and `<demo>-clang-<level>` for
each demo. `bun run demos --only=hello` builds a single demo.

</details>

## Sizes

| Build | Executable | With OpenTUI's library |
| --- | --- | --- |
| macOS arm64, `calc` | 9.8 MB | 16.7 MB (+6.9 MB `libopentui.dylib`) |
| macOS arm64, `calc-small` | 5.7 MB | 12.6 MB |
| Linux x64, `calc` | 11.0 MB | 19.9 MB (+8.9 MB `libopentui.so`) |
| Linux x64, `calc-small` | 8.9 MB | 17.8 MB |

For comparison, the same app as a Bun single-file executable (`bun build --compile`) is 103 MB on macOS.

### Size floors

How small Porffor binaries get (macOS arm64; details and how to build them in [demos/](demos/README.md)):

| Program | `porf native` | Smallest | Smallest, no GC |
| --- | --- | --- | --- |
| `console.log("hello world")` | 167.6 KB | 84.0 KB | 33.8 KB |
| Svelte SSR, `<h1>Hello world</h1>` | 449.2 KB | 268.0 KB | 233.2 KB |
| Svelte custom renderer, static `<h1>` | 912.9 KB | 567.1 KB | 514.4 KB |
| Svelte custom renderer, `$state` counter | 995.7 KB | 601.2 KB | 563.9 KB |

"Smallest" is the best of Porffor's own flags (`-O2`/`-Oz`, `--flto`). "No GC" drops the garbage
collector (`--no-gc`, so memory is never freed: fine for short-lived programs only). For reference, a
plain C hello world is 33.4 KB.

## What it took

This doesn't work out of the box. Porffor is an alpha compiler, and neither OpenTUI nor Svelte was
written with an ahead-of-time JS compiler in mind, so a lot had to be patched: 14 source patches to
`@opentui/core`, applied when `scripts/build-calc.ts` bundles the app, including generated inline C.
The patched packages (and Porffor) are pinned to exact versions in `package.json`, and the build fails
if any patch no longer applies.

| Package | Patched | Why |
| --- | --- | --- |
| `@opentui/core` | Import `node:ffi` statically instead of with `createRequire()` and `import()` | Porffor can't resolve them at runtime, and they make it link every builtin module, OpenSSL included |
| `@opentui/core` | Call the 14 native functions that take 9–13 arguments (keyboard input, drawing...) through generated inline C (`Porffor.c`) | Porffor's FFI calls take at most 8 arguments |
| `@opentui/core` | Copy native memory instead of viewing it (`toArrayBuffer`); re-read `NativeSpanFeed` spans when draining; write Yoga's text measurements with `setFloat32` | Porffor has no zero-copy views of native memory |
| `@opentui/core` | Load `libopentui` from next to the executable | The platform package can't be imported from a bundle |
| `@opentui/core` | Drop `globalThis.fetch` (loading images from URLs) and `node:crypto` (audio recorder temp-file names) | Merely referring to them makes Porffor link its https/tls, so OpenSSL (+5 MB) |
| `svelte` | Optional, `bun run native` only: stub `sha256()` (CSP hashes) and drop `node:async_hooks` (async SSR); two `Buffer`/`process` checks (in Svelte and devalue) are switched off with a Bun `define` instead of a patch | Size: the Hello world shrinks from 4.7 MB to under 1 MB |

Still not working in the compiled calculator: OpenTUI's direct cell-access APIs (`withBufferAccess`)
give snapshots that can't be written back, and `<image>` can't fetch URLs by itself. In macOS
Terminal.app, OpenTUI's terminal-capability probes leave a line of text behind on exit (also with Bun
and Node).
