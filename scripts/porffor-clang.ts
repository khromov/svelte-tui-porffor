// The flags `porf native` compiles and links its C with (Porffor 0.0.0-alpha.27, compiler/index.js),
// for compiling `porf c` output with a C compiler directly. Builds that go for size add -Oz and
// -flto on top (porf native uses -O3, or the -On it's given).
const darwin = process.platform === "darwin";

export const CC = process.env.CC ?? "clang";

export const PORFFOR_CFLAGS = [
  "-fno-exceptions",
  "-fno-unwind-tables",
  "-fno-asynchronous-unwind-tables",
  "-fno-ident",
  "-ffunction-sections",
  "-fdata-sections",
  // JS rounds after every arithmetic operation: no fused multiply-add
  "-ffp-contract=off",
  ...(darwin ? ["-fvisibility=hidden"] : []),
];

export const PORFFOR_LDFLAGS = darwin
  ? [
      // a 64 MB stack, like porf native (macOS gives the main thread 8 MB)
      "-Wl,-stack_size,0x4000000",
      "-Wl,-dead_strip",
      "-Wl,-dead_strip_dylibs",
      "-Wl,-x",
      "-Wl,-exported_symbol,_main",
      "-Wl,-no_compact_unwind",
    ]
  : ["-Wl,--gc-sections"];

/** the C++ runtime (for Ada, a C++ library) and system libraries a full Porffor binary links */
export const SYSTEM_LIBS = darwin ? ["-lc++", "-lm"] : ["-lstdc++", "-lm", "-lpthread", "-ldl"];

/** -Oz -flto plus Porffor's flags; -w because Porffor's generated C is noisy */
export const SMALL_BUILD_FLAGS = ["-Oz", "-flto", "-w", ...PORFFOR_CFLAGS, ...PORFFOR_LDFLAGS];

/** Porffor ships no Windows build, and its C output needs POSIX */
export function exitOnWindows() {
  if (process.platform !== "win32") return;
  console.error("Porffor has no Windows build: compile in WSL. (`bun run calc` runs the app with Bun on Windows too.)");
  process.exit(1);
}
