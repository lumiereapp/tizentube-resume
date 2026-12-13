# TizenTube (Resume Fix)

TizenTube 1.15.2 ([reisxd/TizenTube](https://github.com/reisxd/TizenTube), GPL-3.0) plus one addition:
[`src/resumeRecovery.js`](src/resumeRecovery.js).

On some Samsung TVs (seen on the 2019 Frame, Tizen 5), opening another app and going back leaves
YouTube frozen or black until TizenBrew is force-restarted
([reisxd/TizenTube#117](https://github.com/reisxd/TizenTube/issues/117)).

Cause (verified on the TV with remote DevTools): after another app is opened, Tizen breaks
YouTube's `<video>` element for good. `play()` never settles, even after YouTube reloads the stream,
while a newly created `<video>` plays fine. A page reload is no fix either, because TizenBrew only
injects TizenTube through a debugger connection that is gone by then.

The fix: when the app becomes visible again, it swaps YouTube's `<video>` for a fresh one inside
YouTube's media-element wrapper (moving its event listeners), reloads the video through
`PlayerService`, and seeks back to where you were.

## Fix 2: TizenTube sometimes not loading

TizenBrew's launcher tells its service to inject the module and navigates to YouTube at the same
moment, without waiting. When the page wins that race (or after any reload), TizenTube is never
injected and YouTube shows ads. [`src/injectWatchdog.js`](src/injectWatchdog.js) runs in this module's
service (set it as the autolaunch service), finds the app's DevTools endpoint on the TV, and injects
TizenTube when the YouTube page doesn't have it. The bundle is wrapped in a `window.__ttBundle` guard,
so a late injection by TizenBrew itself is skipped.

## Build

`./build.sh <unpacked @foxreis/tizentube package> <tag>` writes versioned `dist/` files (to avoid
stale CDN copies): the upstream userscript wrapped in the guard with `src/resumeRecovery.js` appended,
and the upstream service with `src/injectWatchdog.js` appended.

## Install in TizenBrew
Module manager → add module → `gh/lumiereapp/tizentube-resume@1.15.2-resume.3`, then launch it instead of the regular TizenTube.

Always use a pinned version (`@<tag>`): jsDelivr can serve a stale copy of an unpinned GitHub URL for up to 12 hours.
