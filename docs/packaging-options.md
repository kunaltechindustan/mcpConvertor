# Tester package: other packaging options

Today: `npm run package -- --platform <win-x64|mac-arm64|mac-x64|linux-x64|all>` builds, on this PC, a folder
with Node + bundled code + Playwright, packed as a `.zip` (Windows) or `.tar.gz` (Mac/Linux). Testers unpack it
and use `gametest` in a terminal. Below: three ways to go further. Nothing here is built yet.

## 1. Installer (Windows: Inno Setup or MSIX; Mac: .pkg)

| | |
|---|---|
| What | A `GameTest-Setup.exe` that installs to `%LOCALAPPDATA%\GameTest`, puts `gametest` on PATH, adds a Start-menu "GameTest terminal" and an uninstaller |
| Pros | Testers type `gametest` anywhere; no unzip/Unblock step; clean upgrades (same install folder, `.auth` and `results` kept); uninstall entry |
| Cons | Without a code-signing certificate SmartScreen warns ("unknown publisher") - worse than the zip's Unblock step. MSIX needs signing anyway. Mac `.pkg` needs an Apple Developer ID ($99/yr) + notarization or Gatekeeper blocks it. One more tool (Inno Setup) in the build |
| Effort | Inno Setup script ~1 day for Windows; Mac pkg + notarization ~1-2 days once an Apple account exists |

## 2. Single executable (Node SEA)

| | |
|---|---|
| What | One `gametest.exe` / `gametest` file: Node with `tester.mjs` injected (`node --experimental-sea-config`, `postject`) |
| Pros | One file instead of `node\` + `app\tester.mjs`; looks like a real program |
| Cons | Playwright cannot live inside the SEA blob: its `node_modules` (and the GameTest bundle that Playwright's runner loads from disk) must still ship next to it, so the package stays a folder - the gain is cosmetic. On macOS the injected binary must be re-signed (`codesign --sign -`), and without notarization Gatekeeper is stricter than for the official notarized `node`. Still experimental in Node |
| Effort | ~1 day, plus Mac signing trouble |

## 3. CI-built packages (GitHub Actions matrix)

| | |
|---|---|
| What | A workflow on `windows-latest`, `macos-14` (arm64), `macos-13` (x64), `ubuntu-latest` that runs `npm run package` natively on each and uploads the archives as artifacts/releases |
| Pros | **Each package is built AND smoke-tested on its own OS** (`gametest check`, `gametest list`, even a headless run) - the one thing this PC cannot do for Mac/Linux. Uses that runner's own Node (no `.node-cache` download). Reproducible, versioned releases; nobody depends on this PC |
| Cons | Both repos (GameTest + MCPTestConvertor) and the converted workbooks (`output\`, gitignored today) must be reachable from CI - needs a games source (a release asset, a private repo, or Testiny conversion in CI with `TESTINY_API_KEY` as a secret). A real run needs a Stake Engine login, which must NOT go into CI; smoke tests stay at check/list/headless-without-login. macOS runner minutes cost 10x Linux on private repos |
| Effort | ~1-2 days, mostly deciding where the workbooks come from |

## Recommendation

1. **Now:** keep the zip / tar.gz packages. Before the first Mac tester gets one, try it once on any Mac
   (`./gametest check`, `./gametest login`, one TC-280 run) - that is the only untested part.
2. **Next:** CI matrix (option 3) - it is what turns "built on Windows, hoped to work on Mac" into "tested on Mac",
   and it removes this PC as a single point of failure. Start with check/list smoke tests only.
3. **Later, only if testers struggle with unzip/terminal:** an Inno Setup installer for Windows, ideally once a
   code-signing certificate exists. Skip Node SEA: Playwright keeps the package a folder anyway.
