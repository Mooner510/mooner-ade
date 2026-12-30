#!/bin/sh
# Run from any directory. The output comes from this module.
set -eu
if [ "$#" -ne 1 ]; then
  printf '%s\n' 'Usage: build.sh OUTPUT_DIRECTORY' >&2
  exit 2
fi

mkdir -p "$1"
output=$(cd "$1" && pwd)
stage=$(mktemp -d "$output/.ade-build.XXXXXXXX")
trap 'rm -f "$stage"/ade-* "$stage/SHA256SUMS"; rmdir "$stage"' EXIT
cd "$(dirname "$0")"

for platform in darwin-amd64 darwin-arm64 linux-amd64 linux-arm64 windows-amd64 windows-arm64; do
  os=${platform%-*}
  arch=${platform#*-}
  name=ade-$platform
  if [ "$os" = windows ]; then name=$name.exe; fi
  CGO_ENABLED=0 GOOS="$os" GOARCH="$arch" go build -mod=readonly -trimpath -ldflags='-s -w' -o "$stage/$name" .
done

cd "$stage"
set -- ade-darwin-amd64 ade-darwin-arm64 ade-linux-amd64 ade-linux-arm64 ade-windows-amd64.exe ade-windows-arm64.exe
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$@" > SHA256SUMS
else
  shasum -a 256 "$@" > SHA256SUMS
fi

mv "$@" "$output/"
mv SHA256SUMS "$output/"
