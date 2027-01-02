//! What the window can ask for. `src/backend.ts` is the other side.
//!
//! The commands are async so that a slow disk never blocks the window.

pub mod board;
pub mod create;
pub mod files;
pub mod filters;
pub mod inbox;
pub mod issue;
pub mod links;
pub mod lists;
pub mod releases;
pub mod report;
pub mod setup;
pub mod updates;

#[cfg(test)]
mod tests;
