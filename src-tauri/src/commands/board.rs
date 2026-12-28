use fettle_core::list::{Board, ListId};
use tauri::State;

use crate::LocalStore;

#[tauri::command(async)]
pub fn read_board(store: State<LocalStore>, list: ListId) -> Result<Option<Board>, String> {
    store.with(|store| match &list {
        ListId::Board(id) => store.board(id),
        ListId::Project(id) => store.project_board(id),
        _ => Ok(None),
    })
}
