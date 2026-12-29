#!/usr/bin/env bash
# Makes the files of a release from the last commit, in release/ (or the folder given):
#
#   systemcraft-VERSION.zip             the project with the server and the web app already built, for deploy/setup.sh --zip
#   systemcraft.cjs                     the command line in one file
#   systemcraft-github-action.zip       the GitHub Action with its command line
#   systemcraft-VERSION.cdx.json        every package that ships, as a CycloneDX parts list
#   SHA256SUMS                          the checksum of each of them
#
# It builds a clean copy, so nothing that is only on this machine gets in. Run the checks in CONTRIBUTING.md first.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=$(realpath -m "${1:-release}")
[ -z "$(git status --porcelain)" ] || { echo "release: commit your changes first: a release is made from the last commit" >&2; exit 1; }
VERSION=$(node -p 'require("./package.json").version')
COMMIT=$(git rev-parse HEAD) WHEN=$(git log -1 --format=%ct)
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
COPY=$WORK/systemcraft; mkdir "$COPY"
git archive HEAD | tar -x -C "$COPY"
(cd "$COPY" && npm ci --no-audit --no-fund --loglevel=error && npm run build && npm sbom --omit dev --sbom-format cyclonedx >"$WORK/sbom.json") >&2
rm -rf "$COPY/node_modules" "$COPY"/packages/*/node_modules "$COPY"/apps/*/node_modules
# setup.sh sees this file and installs what is here instead of building it again
printf 'version=%s\ncommit=%s\n' "$VERSION" "$COMMIT" >"$COPY/BUILD"
mkdir "$WORK/action"; cp "$COPY/ci/action.yml" "$COPY/dist/systemcraft.cjs" "$COPY/dist/THIRD-PARTY-NOTICES.txt" "$COPY/LICENSE" "$WORK/action/"
mkdir -p "$OUT"
rm -f "$OUT"/systemcraft* "$OUT/SHA256SUMS"
# sorted and with the time of the commit, so that the same files give the same zip
python3 - "$WHEN" "$COPY" "$OUT/systemcraft-$VERSION.zip" "$WORK/action" "$OUT/systemcraft-github-action.zip" <<'PY'
import os, sys, time, zipfile
when = time.gmtime(int(sys.argv[1]))[:6]
for folder, target in zip(sys.argv[2::2], sys.argv[3::2]):
    prefix = "systemcraft/" if os.path.basename(folder) == "systemcraft" else ""
    names = sorted(os.path.relpath(os.path.join(d, f), folder) for d, _, fs in os.walk(folder) for f in fs)
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        for n in names:
            info = zipfile.ZipInfo(prefix + n, when)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o755 if n.endswith(".sh") else 0o644) << 16
            with open(os.path.join(folder, n), "rb") as f: z.writestr(info, f.read())
PY
cp "$COPY/dist/systemcraft.cjs" "$OUT/"
cp "$WORK/sbom.json" "$OUT/systemcraft-$VERSION.cdx.json"
(cd "$OUT" && sha256sum systemcraft* >SHA256SUMS && cat SHA256SUMS)
