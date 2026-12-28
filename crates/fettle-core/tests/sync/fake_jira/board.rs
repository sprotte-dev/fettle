//! How the simulated Jira describes its boards.

use serde_json::json;
use wiremock::{Request, ResponseTemplate};

use super::{FakeJira, PROJECT, ok, page, refused};

impl FakeJira {
    pub(super) fn answer_board(&self, path: &str, request: &Request) -> ResponseTemplate {
        let mut parts = path.split('/').skip(1);
        let Some(id) = parts.next() else {
            let mut query = request.url.query_pairs();
            let is_asked_for = query.any(|(_, value)| value == PROJECT.to_string());
            let boards = self.boards.iter().filter(|_| is_asked_for);
            let boards: Vec<_> = boards
                .map(|(id, kind)| {
                    json!({
                        "id": id,
                        "name": format!("Board {id}"),
                        "type": kind,
                        "location": { "projectId": PROJECT },
                    })
                })
                .collect();
            return page(json!(boards));
        };
        if self
            .forbidden_board
            .is_some_and(|board| board.to_string() == id)
        {
            return refused("You are not allowed to see this board");
        }
        let (_, kind) = self
            .boards
            .iter()
            .find(|(board, _)| board.to_string() == id)
            .unwrap();
        match parts.next() {
            Some("sprint") if *kind == "kanban" => refused("The board has no sprints"),
            Some("sprint") => {
                let sprints = self.active_sprints.iter();
                let sprints = sprints.map(|id| json!({ "id": id, "name": format!("Sprint {id}") }));
                page(sprints.collect())
            }
            _ => ok(json!({
                "filter": { "id": id },
                "columnConfig": { "columns": [
                    { "name": "Backlog", "statuses": [] },
                    { "name": "To do", "statuses": [{ "id": "1" }] },
                    { "name": "Doing", "statuses": [{ "id": "2" }] },
                    { "name": "Done", "statuses": [{ "id": "3" }] },
                ] },
            })),
        }
    }
}
