#!/usr/bin/env bash
set -euo pipefail

if [[ ${1:-} == --help ]]; then
    printf '%s\n' 'DOCK_DIR=/path/to/dash-to-dock@micxgx.gmail.com bash tests/run.sh [minimize|replug|startup|startup-dock|trash|folder|rollback|position|dual]...' \
        'Runs all cases by default. Override DASH_IT_DIR, GNOME_SHELL, GTK4_DEMO or XDG_DATA_DIRS as needed.' \
        'Requires headless GNOME Shell, gtk4-demo, gsettings, dbus-run-session, timeout and (for replug) PipeWire.'
    exit 0
fi

here=$(dirname "$(realpath "$0")")
project=$(realpath "${DASH_IT_DIR:-$here/..}")
dock=$(realpath "${DOCK_DIR:-/usr/share/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com}")
for path in "$project" "$dock"; do
    [[ -f $path/extension.js && -f $path/schemas/gschemas.compiled ]] || {
        echo "Missing extension or compiled schemas in $path" >&2
        exit 1
    }
done
demo=$(command -v "${GTK4_DEMO:-gtk4-demo}") || { echo 'Set GTK4_DEMO to gtk4-demo' >&2; exit 1; }
root=$(mktemp -d "${TMPDIR:-/tmp}/dash-it.XXXXXX")
trap 'rm -rf -- "$root"' EXIT
if (($# == 0)); then set -- minimize replug startup startup-dock trash folder rollback position dual; fi
failed=0
for scenario; do
    case $scenario in
        minimize|replug|startup|startup-dock|trash|folder|rollback|position|dual) ;;
        *) echo "Unknown scenario: $scenario (see --help)" >&2; exit 1 ;;
    esac
    dir=$(mktemp -d "$root/XXXXXX")
    mkdir -m 700 "$dir/run"
    status=0
    env -i PATH="$PATH" LANG=C.UTF-8 HOME="$dir" XDG_RUNTIME_DIR="$dir/run" \
        XDG_CONFIG_HOME="$dir/config" XDG_CACHE_HOME="$dir/cache" XDG_DATA_HOME="$dir/data" \
        XDG_DATA_DIRS="$dir/probe:$dir/it:$dir/dock:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}" \
        GSETTINGS_BACKEND=keyfile GIO_USE_VFS=local GTK_A11Y=none XDG_SESSION_TYPE=wayland \
        XDG_CURRENT_DESKTOP=GNOME LIBGL_ALWAYS_SOFTWARE=1 GSK_RENDERER=cairo \
        SCENARIO="$scenario" GTK4_DEMO="$demo" PROBE="$dir/probe/gnome-shell/extensions/lifecycle@local" \
        TESTS="$here" DASH_IT_DIR="$project" DOCK_DIR="$dock" GNOME_SHELL="${GNOME_SHELL:-gnome-shell}" \
        timeout -k 2 25 dbus-run-session -- bash -eu -s >"$dir/log" 2>&1 <<'SESSION' || status=$?
export DBUS_SYSTEM_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS"
mkdir -p "$PROBE" "$HOME"/{it,dock}/gnome-shell/extensions "$XDG_DATA_HOME/applications"
cp "$TESTS/lifecycle.js" "$PROBE/extension.js"
printf '%s\n' '{"uuid":"lifecycle@local","name":"Lifecycle","description":"Headless tests","shell-version":["49","50","51"]}' >"$PROBE/metadata.json"
ln -s "$DASH_IT_DIR" "$HOME/it/gnome-shell/extensions/dash-it@mr-pixel-dev"
ln -s "$DOCK_DIR" "$HOME/dock/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com"
printf '[Desktop Entry]\nType=Application\nName=Demo\nStartupWMClass=gtk4-demo\nExec=%s\nIcon=folder\n' "$GTK4_DEMO" >"$XDG_DATA_HOME/applications/org.gtk.Demo4.desktop"

enabled="'lifecycle@local', 'dash-it@mr-pixel-dev'"
if [[ $SCENARIO == minimize || $SCENARIO == startup-dock ]]; then
    enabled+=", 'dash-to-dock@micxgx.gmail.com'"
fi
peek=false
trash=false
[[ $SCENARIO == minimize ]] && peek=true
[[ $SCENARIO == trash ]] && trash=true
if [[ $SCENARIO == folder ]]; then
    mkdir -p "$XDG_CONFIG_HOME" "$HOME/Incoming files"
    printf '%s\n' 'XDG_DOWNLOAD_DIR="$HOME/Incoming files"' > "$XDG_CONFIG_HOME/user-dirs.dirs"
    gsettings --schemadir "$DASH_IT_DIR/schemas" set org.gnome.shell.extensions.dash-it folder-path "$HOME/Incoming files"
    gsettings --schemadir "$DASH_IT_DIR/schemas" set org.gnome.shell.extensions.dash-it show-folder true
fi
if [[ $SCENARIO == rollback ]]; then
    enabled="'lifecycle@local'"
    peek=true
    gsettings --schemadir "$DASH_IT_DIR/schemas" set org.gnome.shell.extensions.dash-it show-folder true
fi
gsettings set org.gnome.desktop.background picture-options none
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell allow-extension-installation false
gsettings set org.gnome.shell welcome-dialog-last-shown-version 51.1
gsettings set org.gnome.shell enabled-extensions "[$enabled]"
favorites="'org.gtk.Demo4.desktop'"
if [[ $SCENARIO == position || $SCENARIO == dual ]]; then
    count=8
    [[ $SCENARIO == dual ]] && count=30
    for ((n=1; n<=count; n++)); do
        printf '[Desktop Entry]\nType=Application\nName=App %s\nExec=true\nIcon=folder\n' "$n" > "$XDG_DATA_HOME/applications/app$n.desktop"
        favorites+=", 'app$n.desktop'"
    done
fi
gsettings set org.gnome.shell favorite-apps "[$favorites]"
gsettings --schemadir "$DASH_IT_DIR/schemas" set org.gnome.shell.extensions.dash-it peek-enabled "$peek"
gsettings --schemadir "$DASH_IT_DIR/schemas" set org.gnome.shell.extensions.dash-it show-trash "$trash"
gsettings --schemadir "$DOCK_DIR/schemas" set org.gnome.shell.extensions.dash-to-dock show-mounts false
gsettings --schemadir "$DOCK_DIR/schemas" set org.gnome.shell.extensions.dash-to-dock show-trash false
gsettings --schemadir "$DOCK_DIR/schemas" set org.gnome.shell.extensions.dash-to-dock disable-overview-on-startup false

monitor=(--virtual-monitor 1280x800)
if [[ $SCENARIO == dual ]]; then
    monitor+=(--virtual-monitor 1024x768)
elif [[ $SCENARIO == replug ]]; then
    monitor=()
    command -v pipewire >/dev/null || { echo 'Missing PipeWire' >&2; exit 1; }
    pipewire &
    pw=$!
    trap 'kill "$pw"; wait "$pw" || true' EXIT
fi
"$GNOME_SHELL" --wayland --headless --no-x11 --force-animations "${monitor[@]}"
SESSION
    if ((status == 0)) && grep -Fq "DASH-IT $scenario PASS" "$dir/log"; then
        echo "PASS $scenario"
    else
        echo "FAIL $scenario (session status $status)" >&2
        grep -E 'DASH-IT|JS ERROR' "$dir/log" >&2 || tail -n 20 "$dir/log" >&2
        failed=1
    fi
done
exit "$failed"
