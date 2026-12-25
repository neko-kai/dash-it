#!/usr/bin/env bash
set -euo pipefail

project=$(dirname "$(dirname "$(realpath "$0")")")
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
for scenario in single dual; do
    dir="$root/$scenario"
    mkdir -p -m 700 "$dir/run"
    status=0
    env -i PATH="$PATH" LANG=C.UTF-8 HOME="$dir" XDG_RUNTIME_DIR="$dir/run" \
        XDG_CONFIG_HOME="$dir/config" XDG_CACHE_HOME="$dir/cache" XDG_DATA_HOME="$dir/data" \
        XDG_DATA_DIRS="$dir/test:$dir/extension:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}" \
        GSETTINGS_BACKEND=keyfile GIO_USE_VFS=local GTK_A11Y=none XDG_SESSION_TYPE=wayland \
        XDG_CURRENT_DESKTOP=GNOME LIBGL_ALWAYS_SOFTWARE=1 GSK_RENDERER=cairo \
        SCENARIO="$scenario" PROJECT="$project" GNOME_SHELL="${GNOME_SHELL:-gnome-shell}" \
        PROBE="$dir/test/gnome-shell/extensions/position-test@local" \
        timeout -k 2 25 dbus-run-session -- bash -eu -s >"$dir/log" 2>&1 <<'SESSION' || status=$?
export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"
mkdir -p "$PROBE" "$HOME/extension/gnome-shell/extensions" "$XDG_DATA_HOME/applications"
cp "$PROJECT/tests/position.js" "$PROBE/extension.js"
printf '%s\n' '{"uuid":"position-test@local","name":"Position","description":"Headless tests","shell-version":["49","50","51"]}' > "$PROBE/metadata.json"
ln -s "$PROJECT" "$HOME/extension/gnome-shell/extensions/dash-it@mr-pixel-dev"
gsettings set org.gnome.desktop.background picture-options none
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell welcome-dialog-last-shown-version 51.1
gsettings set org.gnome.shell enabled-extensions "['position-test@local', 'dash-it@mr-pixel-dev']"
monitor=(--virtual-monitor 1280x800)
count=10
if [[ $SCENARIO == dual ]]; then
    monitor+=(--virtual-monitor 1024x768)
    count=48
    gsettings --schemadir "$PROJECT/schemas" set org.gnome.shell.extensions.dash-it dash-position right
    gsettings --schemadir "$PROJECT/schemas" set org.gnome.shell.extensions.dash-it peek-enabled true
fi
favorites=()
for ((n=1; n<=count; n++)); do
    printf '[Desktop Entry]\nType=Application\nName=App %s\nExec=true\nIcon=folder\n' "$n" > "$XDG_DATA_HOME/applications/app$n.desktop"
    favorites+=("'app$n.desktop'")
done
IFS=,
gsettings set org.gnome.shell favorite-apps "[${favorites[*]}]"
"$GNOME_SHELL" --wayland --headless --no-x11 --force-animations "${monitor[@]}"
SESSION
    if ((status != 0)) || ! grep -Fq 'DASH-IT position PASS' "$dir/log" ||
        grep -Eq 'JS ERROR|Gjs-CRITICAL' "$dir/log"; then
        echo "FAIL $scenario (session status $status)" >&2
        grep -E 'DASH-IT|JS ERROR|Gjs-CRITICAL' "$dir/log" >&2 || tail -n 20 "$dir/log" >&2
        exit 1
    fi
    echo "PASS $scenario"
done
