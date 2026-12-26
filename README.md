# test-kit

One command to check any project, on your computer or on GitHub, without watching it.

```
check quick     the fast checks, only for the files that changed
check full      every check
check cloud     pushes this work branch, waits for GitHub, prints the outcome
```

It runs independent checks side by side, prints one line for each, and shows only the lines that explain a failure:

```
PASS  web:lint              6.1 s
PASS  web:unit              4.8 s
FAIL  web:types             9.0 s

--- web:types: npx tsc --noEmit
src/cart.ts(12,7): error TS2322: Type 'string' is not assignable to type 'number'.
(all of it: ~/.cache/test-kit/.../web-types.log)

2 passed, 1 failed in 9 s
```

## Add it to a project

**1. `checks.txt`** in the project's main folder:

```
# name | quick or full | files it depends on | folder | command
web:types | quick | web/* | web | npx tsc --noEmit
web:unit  | quick | web/* | web | npm test
---
web:build | full  | web/* | web | npm run build
```

- `*` also matches folders inside folders. Several patterns are separated by commas.
- A line of dashes means: finish everything above first. Use it when two checks would write to the same folder.
- `web:` is a group: `--only web` runs all of it.
- A command that can't run here ends with code 77 and says why on its last line. That counts as "not run", and on GitHub as a failure.
- A check may take 15 minutes. One that needs longer says so after `quick` or `full`: `full 40` is 40 minutes.
- `$KIT` is this folder. `$KIT/bin/venv requirements.txt python ...` runs Python with those packages, installed once and reused until that file, or one it pulls in with `-r` or `-c`, changes.

**2. `.github/workflows/checks.yml`**:

```yaml
name: Checks
on: { push: { paths-ignore: ["docs/**", "**.md"] }, workflow_dispatch: {} }
concurrency: { group: "checks-${{ github.ref }}", cancel-in-progress: true }
jobs:
  web:
    uses: Dian-Us-Suqlain/test-kit/.github/workflows/checks.yml@v1
    with: { only: web, node: web }
```

Other inputs: `python`, `java`, `postgres`, `browsers`, `setup`, `env`, `minutes`. They are described in [the workflow](.github/workflows/checks.yml). When a check fails, its full log is kept on GitHub for three days, with the files named in `evidence`. Never put a secret in `env`.

## Open every page

`smoke/smoke.mjs` follows the links of a website at phone and desktop width. It fails on script errors, dead links, missing pictures, failed calls to an API (also one on another address), empty pages and sideways scrolling.

```
node $KIT/smoke/smoke.mjs --url http://localhost:3000 --start "npm start"
```

Pages in the same folder, such as hundreds of products, are sampled: four are opened and the rest are only asked whether they answer (`--per-folder`). `--ignore` takes a pattern for known faults and `--state` a saved Playwright sign-in, which fails the test once it has run out. When `--url` ends in a folder, such as `/app/`, only pages in that folder are opened.

## Draw every page of an iPhone app

A driven screen test takes about a minute. Drawing takes about a second a picture, because all pages are drawn inside the app in one launch, without tapping: plain, dark, the largest text and right to left. Each is compared with a kept picture, and a long page with several, down to its end, so an old page can't change much without anyone noticing. Up to 60 changed points pass, such as one small digit, and so does a slight colour change on less than 1% of the page.

1. Copy `ios/Drawing.swift` into a unit test target hosted by the app, and `ios/draw.sh` into `scripts/`.
2. Write `scripts/draw.settings`: `PROJECT=App.xcodeproj SCHEME=AppDrawn TARGET=AppDrawnTests PHONE="iPhone 17e"`, one on each line. The scheme starts the app with its test data.
3. Add a line for each page:

```swift
final class Pages: Drawing {
    override func dressed(_ page: AnyView) -> AnyView { AnyView(page.environment(Model.sample).tint(.brand)) }
    @MainActor func testSettings() async throws { try await draw("settings") { SettingsView() } }
}
```

`scripts/draw.sh record` keeps how the pages look now, and `scripts/draw.sh` compares. It sees looks, not behaviour: keep a few driven tests for the main journeys. It needs a Mac with a simulator, so it runs here and not on GitHub.

## What it costs

Nothing. The workflow runs on Linux only and stops after 15 minutes. Public repos are free. Private repos share GitHub's free monthly allowance, about 2,000 Linux minutes. Without a payment card on the account, GitHub stops at the limit instead of charging. `check cloud` refuses Mac and Windows runners in a private repo unless you add `--allow-mac`.

It also refuses to push `main` and branches that sound like a release, such as `v1`, `release/2` or `production`, because that can publish something.

## Changing the kit

Run `bin/check full`. Projects use the `v1` branch, so a change reaches them only with `git push origin main:v1`, after `main` has passed on GitHub.
