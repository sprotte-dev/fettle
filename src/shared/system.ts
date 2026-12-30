// The only place that knows how the two systems call things.

export const IS_WINDOWS = navigator.userAgent.includes("Windows");

export const COMPUTER = IS_WINDOWS ? "this PC" : "this Mac";
/** Where the login is saved. */
export const LOGIN_STORE = IS_WINDOWS ? "the Credential Manager" : "the Keychain";
export const FILE_MANAGER = IS_WINDOWS ? "Explorer" : "the Finder";
