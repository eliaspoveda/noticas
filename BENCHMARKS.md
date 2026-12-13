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
| Offline `noticas show` median | 7,280.26 ms (p95: 7,294.67 ms) | 4.68 ms (p95: 5.98 ms) | **3.96 ms** (p95: 4.40 ms) | **1,837× faster** |
| `noticas mcp` idle RSS (`VmRSS`) | 66.16 MB | 3.50 MB (3,588 kB) | **1.71 MB** (1,756 kB) | **38.7× less RAM** |

---

## 3. Native Android App (`apps/android`)

Built with Gradle per-ABI splits (`arm64-v8a`, `x86_64`, plus `universal` fallback), 16 KB ELF page-size alignment (`NDK 28.2.13676358`), full E2EE shared-list & shared-category lifecycle, custom task checkboxes, subtask thread connectors, haptics, responsive 1/2/3-column tablet/landscape layout, and all 25 themes (`theme_accents.xml`).

| Artifact / Metric | Before (Chromium WebView Wrapper) | After (Native Views + Rust JNI) |
|---|---:|---:|
| WebView / Chromium runtime booted | Yes (~150+ MB Chromium renderer + GPU RAM) | **None (`0` `android/webkit/WebView` refs in `classes.dex`)** |
| Packaged Web JS assets in APK | Full web bundle + `@supabase/supabase-js` | **0 files** |
| Per-ABI `arm64-v8a` APK (`app-personal-arm64-v8a-local.apk`) | — | **4,316,010 B** (4.12 MB) |
| Per-ABI `arm64-v8a` APK (`app-demo-arm64-v8a-local.apk`) | — | **4,283,238 B** (4.08 MB) |
| Per-ABI `x86_64` APK (`app-personal-x86_64-local.apk`) | — | **5,005,087 B** (4.77 MB) |
| Per-ABI `x86_64` APK (`app-demo-x86_64-local.apk`) | — | **4,972,315 B** (4.74 MB) |
| Universal APK (`app-personal-universal-local.apk`) | 1,005,541 B (shell only; relies on ~250 MB system WebView) | **8,396,653 B** (8.01 MB, dual-ABI `arm64-v8a` + `x86_64`) |
| Universal APK (`app-demo-universal-local.apk`) | — | **8,363,881 B** (7.98 MB, dual-ABI `arm64-v8a` + `x86_64`) |
| Stripped `lib/arm64-v8a/libnoticas_core.so` | — | **3,385,552 B** (3.23 MB, 16 KB page-aligned) |
| Stripped `lib/x86_64/libnoticas_core.so` | — | **4,074,632 B** (3.89 MB, 16 KB page-aligned) |

---

## 4. Verification & Compatibility Gates

All automated suites and live end-to-end smoke checks pass 100%:

- **JS / TypeScript / Cross-Client E2EE (`npm run check`)**: `870/870` tests pass (ESLint, `tsc -p jsconfig.json`, board, Android theme accents, `VERSION` → `versionCode` publish check, native CLI & MCP integration tests).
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

# 4. Native Android per-ABI & universal APKs + host-JNI sharing & theme JUnit tests
cd apps/android && ./gradlew :app:assemblePersonalLocal :app:assembleDemoLocal test
```
