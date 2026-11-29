#!/bin/sh
# Builds FFmpeg for macOS packages (run by scripts/fetch-ffmpeg.mjs, with the pins from scripts/ffmpeg-builds.json):
#   sh scripts/build-ffmpeg-macos.sh <prefix> <ffmpeg repo> <ffmpeg commit> <x264 repo> <x264 commit>
# GPL, with x264 (software H.264) and VideoToolbox (Apple's hardware encoder). x264 is linked in statically, and
# FFmpeg's own libraries too, so <prefix>/bin/ffmpeg and ffprobe only need macOS itself. The sources are fetched
# at exactly the pinned commits (a commit id is a hash of its content). Needs Xcode's command line tools and
# pkg-config; nasm too on Intel Macs.
set -eu
PREFIX="$1"
FFMPEG_REPO="$2"
FFMPEG_COMMIT="$3"
X264_REPO="$4"
X264_COMMIT="$5"
JOBS="$(sysctl -n hw.ncpu)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Fetches one commit; servers that refuse a fetch by commit id get a deeper fetch of their default branch.
fetch() {
  repo="$1"; dir="$2"; commit="$3"
  git init -q "$dir"
  if ! git -C "$dir" fetch -q --depth 1 "$repo" "$commit"; then
    git -C "$dir" fetch -q --depth 500 "$repo"
  fi
  git -C "$dir" -c advice.detachedHead=false checkout -q "$commit"
  test "$(git -C "$dir" rev-parse HEAD)" = "$commit"
}

echo "Fetching x264 $X264_COMMIT and FFmpeg $FFMPEG_COMMIT" >&2
fetch "$X264_REPO" "$WORK/x264" "$X264_COMMIT"
fetch "$FFMPEG_REPO" "$WORK/ffmpeg" "$FFMPEG_COMMIT"

echo "Building x264" >&2
cd "$WORK/x264"
./configure --prefix="$WORK/deps" --enable-static --disable-cli --enable-pic >&2
make -j"$JOBS" >&2
make install >&2

echo "Building FFmpeg" >&2
cd "$WORK/ffmpeg"
PKG_CONFIG_PATH="$WORK/deps/lib/pkgconfig" ./configure \
  --prefix="$PREFIX" \
  --enable-gpl --enable-libx264 \
  --enable-videotoolbox --enable-audiotoolbox \
  --enable-static --disable-shared \
  --disable-ffplay --disable-doc --disable-debug \
  --pkg-config-flags="--static" \
  --extra-cflags="-I$WORK/deps/include" --extra-ldflags="-L$WORK/deps/lib" >&2
make -j"$JOBS" >&2
make install >&2

# The licences travel with the binaries (scripts/package.mjs copies these from beside bin/).
cp COPYING.GPLv3 LICENSE.md "$PREFIX/"
cp "$WORK/x264/COPYING" "$PREFIX/COPYING.x264"
# Headers, static libraries and pkg-config files aren't needed by the package.
rm -rf "$PREFIX/include" "$PREFIX/lib" "$PREFIX/share"
"$PREFIX/bin/ffmpeg" -hide_banner -version | head -1 >&2
