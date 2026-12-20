# Introduction

Dash It! is a Dash extension for GNOME Shell inspired by the macOS Dock. The minimal design blends discreetly into the GNOME UI, providing a familiar workflow for users transitioning from macOS while respecting GNOME's design principles.

The extension relocates minimized windows from the workspace view to the Dash, freeing up space for a larger active window view to provide a more Mac-like Exposé-style UI/UX.

This fork also supports Dash to Dock (tested with version 110 on GNOME Shell 51). Thumbnails follow the primary dock. Dash Peek pauses while Dash to Dock is active and resumes on the native Dash if enabled.

### Key Features:

- **Live Minimized Windows:** Minimized windows appear in the Dash as live thumbnail icons in a dedicated zone, sorted by most recent use.
- **XDG Folder Shortcut:** Optional module for pinning a folder (defaults to Home directory).
- **Trash Integration:** Optional module providing Trash access and direct management from the Dash.
- **Drives & Volumes:** Optional module providing access to mounted removable and network drives (only visible when a drive is mounted).
- **Granular Isolation:** Optional workspace isolation for minimized windows, running applications, or both.
- **Dash Position:** Choose Bottom, Left or Right in Settings. Side positions stack icons vertically in the Overview and desktop overlay. Dash to Dock uses its own position setting.
- **Dash Peek:** Optional desktop access to the GNOME Dash by pushing against the selected screen edge.
- **Hotkey Support:** Toggles the Dash via Super+D when Peek is enabled allowing Ctrl+Alt+Tab access.
- **CtrlAltTab Support:** Full keyboard access via GNOME's Ctrl+Alt+Tab keyboard navigation.

---

### Design Philosophy:

Dash It! augments GNOME's existing workflow rather than replacing it. Unlike traditional dock or taskbar extensions, it works *with* GNOME's full-screen launcher and Activities Overview, not against them.

#### Best Experienced:

- On vanilla GNOME with a clean default panel
- Without competing taskbar/dock extensions
- Embracing GNOME's unique interface paradigm
- Remember: The Dash is **NOW** a Dock!

**Works great in combination with our other extension! Search for 'Classic App Switcher' on GNOME Extensions**

#### Built for:

New users seeking familiarity and experienced users wanting enhanced, lightweight app and window management.

---

### Known Issues

- On first use, Show Apps may take a moment to initialise — this is a GNOME app-grid behaviour and not specific to Dash It!

#### Notice:

1. This extension will function perfectly well if you do not have the minimize button enabled for window management—though you may find it helpful to enable this via GNOME Tweaks for an enhanced experience, particularly if you tend to work with multiple windows and apps on a single workspace. *Note: GNOME 47+ disables the minimize button by default, but it can easily be re-enabled.*

**Pro Tip:** Instead of enabling the minimize button, you can middle-click any window's title bar to minimize it! This keeps your window chrome clean (only showing the close button) while still providing quick minimize access. Enable this in **GNOME Tweaks → Windows → Titlebar Actions → Middle-Click → Minimize**.
