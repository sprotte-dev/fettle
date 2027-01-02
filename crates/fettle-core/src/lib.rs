//! Jira client, storage and sync for Fettle. Knows nothing about Tauri.

pub mod accounts;
pub mod app;
pub mod change;
pub mod create;
pub mod credentials;
#[cfg(debug_assertions)]
pub mod demo;
mod emojis;
pub mod fields;
pub mod files;
pub mod inbox;
pub mod issue;
pub mod jira;
pub mod list;
pub mod log;
pub mod logins;
pub mod store;
pub mod sync;
