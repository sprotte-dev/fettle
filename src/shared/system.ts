// The only place that knows how the systems call things.

type System = "mac" | "windows" | "linux";

const isOn = (name: string) => navigator.userAgent.includes(name);

export const SYSTEM: System = isOn("Windows") ? "windows" : isOn("Linux") ? "linux" : "mac";
export const IS_MAC = SYSTEM === "mac";

const NAMES = {
  mac: {
    computer: "this Mac",
    loginStore: "the Keychain",
    startupSettings: "System Settings > General > Login Items",
    background: "in the Dock",
    fileManager: "the Finder",
  },
  windows: {
    computer: "this PC",
    loginStore: "the Credential Manager",
    startupSettings: "Settings > Apps > Startup",
    background: "next to the clock",
    fileManager: "Explorer",
  },
  // Every desktop calls them something else.
  linux: {
    computer: "this computer",
    loginStore: "the keyring",
    startupSettings: "the settings of the system",
    background: "in the background",
    fileManager: "the file manager",
  },
}[SYSTEM];

export const COMPUTER = NAMES.computer;
/** Where the login is saved. */
export const LOGIN_STORE = NAMES.loginStore;
/** Where the system lists the apps that it opens after the login. */
export const STARTUP_SETTINGS = NAMES.startupSettings;
/** Where Fettle is while its window is closed. */
export const BACKGROUND = NAMES.background;
export const FILE_MANAGER = NAMES.fileManager;
