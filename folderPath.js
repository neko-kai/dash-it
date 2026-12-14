import GLib from 'gi://GLib';

const directories = {
    home: {icon: 'user-home'},
    desktop: {icon: 'user-desktop', xdg: GLib.UserDirectory.DIRECTORY_DESKTOP},
    documents: {icon: 'folder-documents', xdg: GLib.UserDirectory.DIRECTORY_DOCUMENTS},
    downloads: {icon: 'folder-download', xdg: GLib.UserDirectory.DIRECTORY_DOWNLOAD},
    music: {icon: 'folder-music', xdg: GLib.UserDirectory.DIRECTORY_MUSIC},
    pictures: {icon: 'folder-pictures', xdg: GLib.UserDirectory.DIRECTORY_PICTURES},
    projects: {icon: 'folder-projects', xdg: GLib.UserDirectory.DIRECTORY_PROJECTS},
    public: {icon: 'folder-publicshare', xdg: GLib.UserDirectory.DIRECTORY_PUBLIC_SHARE},
    videos: {icon: 'folder-videos', xdg: GLib.UserDirectory.DIRECTORY_VIDEOS},
};

export function folderIcon(id) {
    return directories[id].icon;
}

export function resolveFolderPath(id) {
    if (id === 'home') return GLib.get_home_dir();
    const {xdg} = directories[id];
    if (xdg === undefined) return null;
    const path = GLib.get_user_special_dir(xdg);
    if (id === 'downloads' && !path)
        return GLib.build_filenamev([GLib.get_home_dir(), 'Downloads']);
    return path;
}

export function migrateFolder(settings) {
    const path = settings.get_string('folder-path');
    if (!path) return;
    if (!settings.get_user_value('folder')) {
        const matches = Object.keys(directories).filter(id => resolveFolderPath(id) === path);
        if (matches.length !== 1) {
            console.warn('Dash It! Cannot identify the old shortcut folder. Choose it again in Preferences.');
            return;
        }
        if (!settings.set_string('folder', matches[0])) return;
    }
    settings.reset('folder-path');
}
