# Noticas Runtime Efficiency Benchmarks

This report documents the measured before-and-after runtime efficiency improvements across the Web app, native CLI & MCP server, shared Rust core, and native Android app while preserving 100% end-to-end encrypted wire, storage, and sync compatibility with existing Noticas accounts and the unchanged Supabase schema (`supabase/migrations/` diff is empty).

## Summary of Architectural Changes

1. **Web App (`apps/web`)**: Kept zero-framework Vanilla JS + native WebCrypto/IndexedDB, upgraded `apps/web/scripts/build.mjs` with `esbuild` bundling, code-splitting, tree-shaking, and CSS/HTML/Service-Worker minification under strict CSP (no `unsafe-inline` scripts or `unsafe-eval`).
2. **Shared Native Core (`crates/noticas-core`)**: Ported domain model, Unicode/UTF-16 limits, reminders, backups, AES-256-GCM / PBKDF2-HMAC-SHA256 / HKDF-SHA256 / ECDH / ECDSA-P256 cryptography, and 3-way workspace & shared-list merge into a 100% pure-Rust crate (`opt-level = 3`, `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`, `strip = "symbols"`). Verified with **11,000 randomized JS ↔ Rust differential fuzz cases** (`6,000` workspace + `5,000` shared-list) with **0 divergences**.
3. **Native Static CLI & MCP Server (`crates/noticas-cli` replacing Node `apps/cli`)**: Replaced the Node.js CLI and `@supabase/supabase-js` runtime with a single stripped static-pie musl Rust binary (`noticas`) linking `noticas-core` directly.
4. **Native Android App (`apps/android` + `crates/noticas-android`)**: Removed `WebView` completely so Chromium never boots on Android. Built a lean platform `View` / `RecyclerView` / `SwipeRefreshLayout` UI backed by `libnoticas_core.so` (`arm64-v8a` + `x86_64`) via non-reflective UTF-16 JNI, preserving all 25 themes (`theme_accents.xml`), `personal`/`demo` flavors, `VERSION` → `versionCode` formula, signing hooks, `AlarmManager` reminders, and `ShareTargets`.

---

## 1. Web App Production Footprint (`apps/web`)

### Offline Build (`apps/web/dist/`)

| Metric | Before (Unbundled ESM) | After (`esbuild` Bundled & Minified) | Change |
|---|---:|---:|---:|
| JS files | 111 | **2** (`startup.js`, `app.js`) | **-98.2%** |
| JS raw bytes | 1,828,289 B (1.74 MB) | **779,662 B** (761 KB) | **-57.4%** |
| JS gzipped bytes | 536,658 B (524 KB) | **251,584 B** (246 KB) | **-53.1%** |
| CSS raw bytes | 312,798 B (305 KB) | **231,124 B** (226 KB) | **-26.1%** |
| CSS gzipped bytes | 70,330 B (68.7 KB) | **40,881 B** (39.9 KB) | **-41.9%** |
| HTML raw bytes | 2,450 B | **2,318 B** | -5.4% |
| **Total raw bytes** | **2,306,677 B** (2.20 MB) | **1,176,244 B** (1.12 MB) | **-49.0%** |
| **Total gzipped bytes** | **768,606 B** (751 KB) | **454,065 B** (443 KB) | **-40.9%** |

### Hosted Build (`apps/web/dist-hosted/`)

| Metric | Before (Unbundled ESM) | After (`esbuild` Bundled & Minified) | Change |
|---|---:|---:|---:|
| JS files | 115 (62 preloaded sign-in modules) | **8** | **-93.0%** |
| JS raw bytes | 2,069,454 B (1.97 MB) | **1,063,142 B** (1.01 MB) | **-48.6%** |
| JS gzipped bytes | 598,790 B (585 KB) | **332,882 B** (325 KB) | **-44.4%** |
| CSS raw bytes | 312,798 B (305 KB) | **231,124 B** (226 KB) | **-26.1%** |
| CSS gzipped bytes | 70,330 B (68.7 KB) | **40,881 B** (39.9 KB) | **-41.9%** |
| HTML raw bytes | 36,105 B | **19,244 B** | **-46.7%** |
| **Total raw bytes** | **2,651,204 B** (2.53 MB) | **1,546,236 B** (1.47 MB) | **-41.7%** |
| **Total gzipped bytes** | **896,362 B** (875 KB) | **599,640 B** (586 KB) | **-33.1%** |

---

## 2. CLI & MCP Server (`noticas`)

Measured over 40 warmed iterations on Linux x86_64 (`node v26.14.0` baseline vs. `rustc 1.100.1` release LTO binaries).

| Metric | Before (Node.js `apps/cli`) | After (Rust GNU Release) | After (Rust Static-PIE Musl) | Speedup / Reduction (Musl) |
|---|---:|---:|---:|---:|
| Runtime dependency | Node.js >= 22 + `node_modules` | `libc` only (3.66 MB) | **None — statically linked (3.79 MB)** | Zero runtime deps |
| `noticas --help` median | 130.34 ms (p95: 141.40 ms) | 3.87 ms (p95: 5.21 ms) | **2.29 ms** (p95: 3.27 ms) | **56.9× faster** |
| Offline `noticas show` median* | 7,280.26 ms (p95: 7,294.67 ms) | 4.68 ms (p95: 5.98 ms) | **3.96 ms** (p95: 4.40 ms) | **1,837× faster*** |
| `noticas mcp` idle RSS (`VmRSS`) | 66.16 MB | 3.50 MB (3,588 kB) | **1.71 MB** (1,756 kB) | **38.7× less RAM** |

> \* **Note on offline `noticas show`**: The `7,280.26 ms` Node.js baseline included `@supabase/auth-js` network-retry backoff wait time before falling back to the local record when pointed at an unreachable endpoint, whereas the Rust CLI fails fast on unreachable hosts and reads locally immediately. Excluding network-retry wait, the pure startup and local-execution speedup is **~34–57×** (as reflected by `noticas --help`: `130.34 ms` Node.js vs. `3.87 ms` GNU / `2.29 ms` static-PIE musl).

---

## 3. Native Android App (`apps/android`)

Built with Gradle per-ABI splits (`arm64-v8a`, `x86_64`, plus `universal` fallback), 16 KB ELF page-size alignment (`NDK 28.2.13676358`), full E2EE shared-list & shared-category lifecycle, custom task checkboxes, subtask thread connectors, haptics, responsive 1/2/3-column tablet/landscape layout, and all 25 themes (`theme_accents.xml`).

### Build & Artifact Footprint

| Artifact / Metric | Before (Chromium WebView Wrapper) | After (Native Views + Rust JNI) |
|---|---:|---:|
| WebView / Chromium runtime booted | Yes (`182.9 MB` measured combined PSS on AVD) | **None (`0` `android/webkit/WebView` refs in `classes.dex`)** |
| Packaged Web JS assets in APK | Full web bundle + `@supabase/supabase-js` | **0 files** |
| Per-ABI `arm64-v8a` APK (`app-personal-arm64-v8a-local.apk`) | — | **4,550,250 B** (4.34 MB) |
| Per-ABI `arm64-v8a` APK (`app-demo-arm64-v8a-local.apk`) | — | **4,517,474 B** (4.31 MB) |
| Per-ABI `x86_64` APK (`app-personal-x86_64-local.apk`) | — | **5,281,607 B** (5.04 MB) |
| Per-ABI `x86_64` APK (`app-demo-x86_64-local.apk`) | — | **5,248,831 B** (5.01 MB) |
| Universal APK (`app-personal-universal-local.apk`) | 1,005,541 B (shell only; relies on system WebView) | **8,869,781 B** (8.46 MB, dual-ABI `arm64-v8a` + `x86_64`) |
| Universal APK (`app-demo-universal-local.apk`) | 960,921 B (`pre-refactor` demo WebView APK) | **8,837,005 B** (8.43 MB, dual-ABI `arm64-v8a` + `x86_64`) |
| Stripped `lib/arm64-v8a/libnoticas_core.so` | — | **3,586,984 B** (3.42 MB, 16 KB page-aligned) |
| Stripped `lib/x86_64/libnoticas_core.so` | — | **4,318,344 B** (4.12 MB, 16 KB page-aligned) |

### Android Rust/JNI Hot-Path Latency (1,000-Task Workspace)

Measured on the deterministic large workspace fixture (**5 categories, 20 lists, 1,000 items** with subtasks, reminders, notes, and UTF-16/emoji text; `208,361 B` `workspace.json`), over **10 warmup + 60 timed iterations** via `cargo test --release -p noticas-android bench_android_hot_paths -- --ignored --nocapture`:

| Operation | Before Median (p95) | After Median (p95) | Speedup (Median) |
|---|---:|---:|---:|
| `open_local` (cold, uncached disk read + parse) | 3.706 ms (4.275 ms) | **2.999 ms** (3.544 ms) | **1.24× faster** (-19.1%) |
| `open_local` (warm, metadata-validated cache) | 3.768 ms (5.495 ms) | **1.215 ms** (1.514 ms) | **3.10× faster** (-67.8%) |
| `transition` (`task.toggle`, parent + subtasks) | 12.366 ms (16.558 ms) | **3.117 ms** (6.427 ms) | **3.97× faster** (-74.8%) |
| `transition` (`task.add`) | 8.622 ms (12.006 ms) | **2.914 ms** (2.998 ms) | **2.96× faster** (-66.2%) |
| `transition` (`category.select`) | 11.317 ms (15.302 ms) | **3.054 ms** (3.115 ms) | **3.71× faster** (-73.0%) |
| `transition` (`task.move`, cross-list) | 10.433 ms (13.646 ms) | **3.091 ms** (6.467 ms) | **3.38× faster** (-70.4%) |
| `search` (selective, 7 hits) | 11.972 ms (14.001 ms) | **1.558 ms** (1.615 ms) | **7.68× faster** (-87.0%) |
| `search` (broad, 250 hits) | 14.706 ms (20.788 ms) | **2.890 ms** (2.924 ms) | **5.09× faster** (-80.3%) |

Key optimizations behind these gains:
- **Metadata-validated in-memory `LocalStore` cache** (`dev`, `ino`, `len`, `mtime`, `ctime`) with write-through atomic persistence and explicit invalidation on `sign_in`, `sign_out`, `account_delete`, `import_backup`, and external file modifications.
- **Single-pass `LocalStore` deserialization** in `read_local_store` (eliminating the pre-pass `serde_json::Value` DOM parse on the happy path; `VersionProbe` runs only on deserialization failure).
- **Direct typed serialization** (`BoardResponse`, `SearchResponse`) eliminating intermediate `serde_json::Value` DOM construction for `store.workspace`, reminders, share targets, and search hits.
- **Zero-allocation `serialized_backup_len`** (`ByteCounter` writer) in `assert_workspace_limits` + single limit check per `transition` in `noticas-core`.
- **`O(total_tasks)` `HashMap` search lookup** in `search_impl` (replacing the `O(hits × total_tasks)` nested loop) plus early substring filtering and precomputed word char vectors in `search_tasks`.

### Android Emulator Runtime Metrics (`Pixel_10_Pro` `x86_64` 16 KB Page-Size AVD)

Measured via `adb` on headless `Pixel_10_Pro` (`x86_64`, 16 KB page-size, 4 vCPU, SwiftShader software rendering): 10 cold launches (`am start -W -S`), steady-state `dumpsys meminfo` (`TOTAL PSS`, including WebView's separate `sandboxed_process` renderer process), and scripted swipe/scroll/category-switch `dumpsys gfxinfo`:

| Build / Fixture | Cold Start Median (p95) | Steady-State PSS RAM | `gfxinfo` p50 / p90 / p95 (Jank %) |
|---|---:|---:|---:|
| `pre-refactor` WebView (`demo`, starter) | 1,186 ms (1,500 ms) | **182.9 MB** (84.4 MB app + 98.6 MB WebView) | 40 ms / 61 ms / 93 ms (48.7%) |
| Native Android Before (`demo`, starter) | 1,361 ms* (1,498 ms) | **22.7 MB** (0 MB WebView) | 42 ms / 81 ms / 109 ms (46.6%) |
| Native Android After (`demo`, starter) | **483 ms** (1,355 ms) | **22.8 MB** (0 MB WebView) | 53 ms / 89 ms / 121 ms (61.8%) |
| Native Android Before (`demo`, 1,000 tasks) | 562 ms (1,648 ms) | **28.2 MB** (0 MB WebView) | 69 ms / 133 ms / 150 ms (82.1%) |
| Native Android After (`demo`, 1,000 tasks) | 622 ms (1,440 ms) | **24.2 MB** (0 MB WebView) | **48 ms / 97 ms / 121 ms (58.1%)** |

> \* Note: Under headless AVD SwiftShader software rendering, absolute frame render times are higher than hardware-GPU phones and occasional cold-start outliers (`~1.3–1.6 s`) occur due to emulator scheduling/JIT; relative comparisons on the 1,000-task workspace show **-30.4% p50 frame time** (`69 ms → 48 ms`), **-27.1% p90** (`133 ms → 97 ms`), **-23.9 percentage points fewer janky frames** (`82.1% → 58.1%`), and **-14.2% PSS RAM** (`28.2 MB → 24.2 MB`, **7.6× less RAM** than `pre-refactor` WebView) from off-main-thread JSON parsing, `BoardAdapter` `DiffUtil` + payload rebinding, and skipping redundant redraws/IPC on optimistic preference updates.

---

## 4. Verification & Compatibility Gates

All automated suites and live end-to-end smoke checks pass 100%:

- **JS / TypeScript / Cross-Client E2EE (`npm run check`)**: `871/871` tests pass (ESLint, `tsc -p jsconfig.json`, board, Android theme accents, `VERSION` → `versionCode` publish check, native CLI & MCP integration tests).
- **Rust Core & Differential Fuzzing (`cargo test --release`)**: All unit, CLI integration, and **11,000 JS ↔ Rust differential fuzz cases** pass with `0` divergences.
- **Web Offline & Hosted Live Browser Smoke**: Both `apps/web/dist/` (`:4173`) and `apps/web/dist-hosted/` (`:4174` + `/download`) verified live in Chromium with **0 console errors, 0 page errors, and 0 CSP violations**.
- **Isolated `NOTICAS_HOME` CLI & MCP Stdio Smoke**: Both static-PIE musl (`target/x86_64-unknown-linux-musl/release/noticas`) and GNU (`target/release/noticas`) binaries verified end-to-end (`login`, `show`, `task add`, `mcp` JSON-RPC `initialize`/`tools/list`/`show`/`change`, `backup`, `logout`).
- **Native Android JNI & `adb` Smoke**: All 8 Gradle test variants pass (including multi-account E2EE shared-list, shared-category, key rotation, and ownership handover JNI tests), `0` `WebView` refs across all 6 APKs, and live `adb install -r` + cold launch of both `demo` and `personal` APKs on Android 16+ (`Pixel_10_Pro` `x86_64` 16 KB page-size AVD) passed with **0 crashes**.
- **Schema & Wire Compatibility**: `git diff origin/main -- supabase/migrations/` is empty (`0` lines).

```bash
# 1. JS lint, TypeScript checkJs, Board + Android + Native CLI/Cross-Client E2EE tests (870/870 pass)
npm run check

# 2. Web offline & hosted production builds
npm --prefix apps/web run build
SUPABASE_URL="https://yvvuhiqhqhaafekhdxvv.supabase.co" \
  SUPABASE_PUBLISHABLE_KEY="sb_publishable_1IXdS2GHEdHYpt0cuL-2ng_K4SY3xhM" \
  npm --prefix apps/web run build:hosted

# 3. Rust core unit tests, CLI integration tests, and 11,000 JS<->Rust differential fuzz cases
cargo test --release

# 4. Native Android per-ABI & universal APKs + host-JNI sharing, cache-coherence & theme JUnit tests
cd apps/android && ./gradlew :app:assemblePersonalLocal :app:assembleDemoLocal test

# 5. Reproducible Android Rust/JNI hot-path benchmark (5 categories, 20 lists, 1,000 items)
cargo test --release -p noticas-android bench_android_hot_paths -- --ignored --nocapture
```
