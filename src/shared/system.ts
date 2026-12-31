// The only place that knows how the two systems call things.

export const IS_WINDOWS = navigator.userAgent.includes("Windows");

export const COMPUTER = IS_WINDOWS ? "this PC" : "this Mac";
/** Where the login is saved. */
export const LOGIN_STORE = IS_WINDOWS ? "the Credential Manager" : "the Keychain";
/** Where the system lists the apps that it opens after the login. */
export const STARTUP_SETTINGS = IS_WINDOWS
  ? "Settings > Apps > Startup"
  : "System Settings > General > Login Items";
/** Where Fettle is while its window is closed. */
export const BACKGROUND = IS_WINDOWS ? "next to the clock" : "in the Dock";
export const FILE_MANAGER = IS_WINDOWS ? "Explorer" : "the Finder";
