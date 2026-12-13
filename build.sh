#!/bin/sh
# Usage: ./build.sh <upstream package dir> <release tag, e.g. 1.15.2-resume.3>
# Builds dist/ from an unpacked @foxreis/tizentube npm package plus src/.
set -e
UP="$1"; TAG="$2"; SUFFIX="${TAG#*-}"   # e.g. resume.3
REPO="lumiereapp/tizentube-resume"
USER_FILE="dist/userScript-$SUFFIX.js"
SERVICE_FILE="dist/service-$SUFFIX.js"
BUNDLE_URL="https://cdn.jsdelivr.net/gh/$REPO@$TAG/$USER_FILE"
rm -rf dist && mkdir dist
{
  printf 'if (!window.__ttBundle) { window.__ttBundle = 1;\n'
  cat "$UP/dist/userScript.js"; printf '\n;\n'
  cat src/resumeRecovery.js
  printf '\n}\n'
} > "$USER_FILE"
{
  cat "$UP/dist/service.js"; printf '\n;\n'
  sed "s#__TT_BUNDLE_URL__#$BUNDLE_URL#" src/injectWatchdog.js
} > "$SERVICE_FILE"
python3 -I - "$UP/package.json" "$TAG" "$USER_FILE" "$SERVICE_FILE" "$REPO" <<'PY' > package.json
import json, sys
p = json.load(open(sys.argv[1]))
tag, main, svc, repo = sys.argv[2:6]
p.update(name="tizentube-resume", appName="TizenTube (Resume Fix)", version=tag,
         description="TizenTube plus fixes for frozen playback after switching apps and for TizenTube sometimes not loading.",
         main=main, serviceFile=svc, repository={"url": "https://github.com/" + repo})
print(json.dumps(p, indent=2))
PY
echo "built $TAG: $USER_FILE, $SERVICE_FILE"
