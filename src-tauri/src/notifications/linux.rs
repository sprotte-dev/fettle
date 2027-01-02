//! Not there yet. The inbox has everything that they would say.

use tauri::AppHandle;

use super::Notification;

pub fn show(_app: &AppHandle, _account: &str, _notifications: Vec<Notification>) {}

pub fn remove(_account: &str, _event_ids: &[String]) {}

pub fn remove_all() {}

pub fn set_badge(_app: &AppHandle, _count: i64) {}

pub fn listen(_app: &AppHandle) {}
