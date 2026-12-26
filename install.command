#!/bin/bash
# Installs EdgeMeter: copies EdgeMeter.app from this folder to /Applications (or ~/Applications), removes the
# download mark (quarantine) from that copy, and opens it. No sudo, nothing else is changed.
# Written for the bash 3.2 that comes with macOS.
set -u
PATH=/usr/bin:/bin:/usr/sbin:/sbin

name="EdgeMeter.app"
stage=""
backup=""
target=""

finish() {
  # Runs on every exit. Puts the old version back if the new one did not get into place.
  if [ -n "$backup" ] && [ -e "$backup/$name" ] && [ ! -e "$target" ]; then
    mv "$backup/$name" "$target" && echo "Your previous version was kept."
  fi
  if [ -n "$stage" ]; then rm -rf "$stage"; fi
  if [ -n "$backup" ] && [ ! -e "$backup/$name" ]; then rmdir "$backup" 2>/dev/null; fi
}
trap finish EXIT
trap 'exit 1' HUP INT TERM

fail() {
  echo
  echo "EdgeMeter was not installed: $1"
  exit 1
}

here="$(cd "$(dirname "$0")" && pwd -P)" || fail "this folder cannot be opened."
source="$here/$name"

[ "$(uname -s)" = "Darwin" ] || fail "this is not a Mac."
[ -d "$source" ] || fail "$name is not next to this script. Unpack the whole zip and try again."

macos="$(sw_vers -productVersion)"
needed="$(plutil -extract LSMinimumSystemVersion raw -o - "$source/Contents/Info.plist" 2>/dev/null || echo 13.0)"
if [ "${macos%%.*}" -lt "${needed%%.*}" ]; then
  fail "it needs macOS $needed or later, and this Mac has $macos."
fi

# hw.optional.arm64 is 1 on Apple silicon, even when Terminal itself runs under Rosetta.
chip="$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)"
kind="$(file -b "$source/Contents/MacOS/EdgeMeter")"
case "$chip/$kind" in
  1/*x86_64*) echo "Note: this is the Intel version. On this Mac the arm64 download is faster." ;;
  1/*) ;;
  *arm64*) fail "this download is for Apple silicon. This Mac has an Intel chip: get the x64 zip." ;;
esac

# An update names the folder the app already lies in.
folder="${1:-/Applications}"
if [ $# -gt 0 ]; then
  [ -w "$folder" ] || fail "$folder cannot be written to."
elif [ ! -w "$folder" ]; then
  folder="$HOME/Applications"
  mkdir -p "$folder" || fail "$folder cannot be created."
fi
target="$folder/$name"
[ "$source" != "$target" ] || fail "start this script from the unpacked download, not from $folder."

# By exact process name, only this user's. Helper processes have other names and quit with the app.
# -a: also when EdgeMeter itself started this script for an update; macOS leaves out such ancestors otherwise.
running() { pgrep -a -U "$(id -u)" -x EdgeMeter >/dev/null; }
if running; then
  echo "Quitting the running EdgeMeter ..."
  pkill -a -U "$(id -u)" -x EdgeMeter
  tries=0
  while running && [ "$tries" -lt 20 ]; do
    sleep 0.5
    tries=$((tries + 1))
  done
  if running; then fail "the old version is still running. Quit it from the menu bar and try again."; fi
fi

echo "Copying to $folder ..."
stage="$(mktemp -d "$folder/.edgemeter-new.XXXXXX")" || fail "$folder cannot be written to."
ditto "$source" "$stage/$name" || fail "copying failed. Is the disk full?"

# Only this copy of this app. macOS puts the mark on everything that comes from a browser.
xattr -dr com.apple.quarantine "$stage/$name" 2>/dev/null
if xattr -p com.apple.quarantine "$stage/$name" >/dev/null 2>&1; then
  echo "Note: the download mark could not be removed. macOS may ask you to allow EdgeMeter in System Settings."
fi
if ! codesign --verify --deep --strict "$stage/$name"; then
  echo "Note: the signature check failed. If EdgeMeter does not open, download the zip again and unpack it in Finder."
fi

if [ -e "$target" ]; then
  backup="$(mktemp -d "$folder/.edgemeter-old.XXXXXX")" || fail "$folder cannot be written to."
  if ! mv "$target" "$backup/$name"; then
    fail "the old version in $folder cannot be replaced. Move it to the Trash in Finder, then try again."
  fi
fi
mv "$stage/$name" "$target" || fail "the app could not be moved into $folder."
if [ -n "$backup" ]; then
  rm -rf "$backup"
  backup=""
fi

if ! open "$target"; then
  echo
  echo "EdgeMeter is installed in $folder, but macOS did not open it. Try opening it from there."
  exit 1
fi
echo
echo "Done. EdgeMeter is in $folder and running: look for the small black bump on the right edge of the screen."
echo "You can close this window and delete the download."
