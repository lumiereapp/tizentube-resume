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

`dist/userScript-<version>.js` (versioned name, to avoid stale CDN copies) is the unmodified upstream build with `src/resumeRecovery.js` appended.
`dist/service.js` is unchanged upstream.

## Install in TizenBrew
Module manager → add module → `gh/lumiereapp/tizentube-resume@1.15.2-resume.2`, then launch it instead of the regular TizenTube.

Always use a pinned version (`@<tag>`): jsDelivr can serve a stale copy of an unpinned GitHub URL for up to 12 hours.
