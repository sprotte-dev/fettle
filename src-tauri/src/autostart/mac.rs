use objc2_foundation::NSAppleEventManager;
use objc2_service_management::{SMAppService, SMAppServiceStatus};
use tauri::AppHandle;

use super::Autostart;
use crate::commands::updates::is_installed;

// From AppleEvents.h and AERegistry.h.
const OPEN_APPLICATION: u32 = u32::from_be_bytes(*b"oapp");
const REASON: u32 = u32::from_be_bytes(*b"prdt");
const LOGIN_ITEM: u32 = u32::from_be_bytes(*b"lgit");

pub fn read(_app: &AppHandle) -> Result<Option<Autostart>, String> {
    if !is_installed() {
        return Ok(None);
    }
    // SAFETY: It only asks macOS.
    let status = unsafe { SMAppService::mainAppService().status() };
    Ok(Some(match status {
        SMAppServiceStatus::Enabled => Autostart::On,
        SMAppServiceStatus::RequiresApproval => Autostart::Blocked,
        _ => Autostart::Off,
    }))
}

pub fn set(_app: &AppHandle, is_on: bool) -> Result<(), String> {
    // SAFETY: Both only take the app itself.
    let result = unsafe {
        let service = SMAppService::mainAppService();
        if is_on {
            service.registerAndReturnError()
        } else {
            service.unregisterAndReturnError()
        }
    };
    result.map_err(|error| error.localizedDescription().to_string())
}

/// Whether macOS has opened Fettle because the user has logged in. Only knows it while the app
/// starts.
pub fn was_used() -> bool {
    let event = NSAppleEventManager::sharedAppleEventManager().currentAppleEvent();
    event.is_some_and(|event| {
        let reason = event.paramDescriptorForKeyword(REASON);
        event.eventID() == OPEN_APPLICATION
            && reason.is_some_and(|reason| reason.enumCodeValue() == LOGIN_ITEM)
    })
}
