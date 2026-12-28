use fettle_core::list::Board;
use tauri::State;

use crate::LocalStore;

#[tauri::command(async)]
pub fn read_board(store: State<LocalStore>, id: &str) -> Result<Option<Board>, String> {
    store.with(|store| store.board(id))
}
