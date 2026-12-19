# Portal host

The Swift helper inside Zugoid for Mac that shares one window of this Mac into a Zugoid Portal.
The Server serves the guest page and relays signalling; this helper owns window capture, H.264/Opus
encoding, input and the portal connection. It is built by `apps/desktop/scripts/build.mjs` and runs
as `Zugoid.app/Contents/MacOS/zugoid-portal-host`; the user never installs a separate app.

The code came from the PartyPortal experiment (MIT, see `LICENSE`). `Zugoid.app` launches it with
`--portal <page> --portal-key <host key> --token <guest key> --web <assets>`; the app checks the link
and asks the person before launching it.

## Layout

- `Sources/PortalHost/` — capture (`Capture.swift`), encode (`Encoder.swift`, `Audio.swift`), input
  (`Input.swift`, `InputPolicy.swift`), accessibility (`AX.swift`), relay (`PortalLink.swift`,
  `Server.swift`), state (`Core.swift`), app shell and panel (`HostApp.swift`, `main.swift`).
- `Web/` — host panel and the WebRTC bridge page. The Server serves the guest page from
  `server/assets/portal-guest.html`.
- `Tests/PortalHostTests/` — input policy, settings and portal protocol tests.

## Build and test

`pnpm macos:dev` and `pnpm macos:build` build and bundle the helper. To test it alone:

```sh
swift test --package-path apps/desktop/portal-host
```
