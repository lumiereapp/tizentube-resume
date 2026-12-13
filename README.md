# TizenTube (Resume Fix)

TizenTube 1.15.2 ([reisxd/TizenTube](https://github.com/reisxd/TizenTube), GPL-3.0) plus one addition:
[`src/resumeRecovery.js`](src/resumeRecovery.js).

On some Samsung TVs (seen on the 2019 Frame, Tizen 5), opening another app and going back leaves
YouTube frozen or black until TizenBrew is force-restarted
([reisxd/TizenTube#117](https://github.com/reisxd/TizenTube/issues/117)).

The fix detects the return to the app, checks whether video really plays, and if not:
1. reloads the video through YouTube's own player at the same position, then
2. if that fails, reloads the page and seeks back (at most once per 90 s).

`dist/userScript.js` is the unmodified upstream build with `src/resumeRecovery.js` appended.
`dist/service.js` is unchanged upstream.

## Install in TizenBrew
Module manager → add module → `gh/lumiereapp/tizentube-resume`, then launch it instead of the regular TizenTube.
