//! Windows shows no notifications yet. The inbox has everything they would say.

use tauri::AppHandle;

use super::Notification;

pub fn show(_account: &str, _notifications: Vec<Notification>) {}

pub fn remove(_account: &str, _event_ids: &[String]) {}

pub fn remove_all() {}

pub fn listen(_app: &AppHandle) {}
