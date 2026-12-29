use serde_json::json;
use wiremock::{Request, ResponseTemplate};

use super::{FakeJira, PROJECT, ok, page, param, refused};

impl FakeJira {
    pub(super) fn answer_board(&self, path: &str, request: &Request) -> ResponseTemplate {
        assert_eq!(request.method, "GET");
        if path.is_empty() {
            let is_asked_for = param(request, "projectKeyOrId").unwrap() == PROJECT.to_string();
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
        }
        let (id, route) = path.strip_prefix('/').unwrap().split_once('/').unwrap();
        let sprints_requested = match route {
            "sprint" => {
                assert_eq!(param(request, "state").as_deref(), Some("active"));
                true
            }
            "configuration" => false,
            _ => panic!("unexpected board path {path}"),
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
        if sprints_requested {
            if *kind == "kanban" {
                return refused("The board has no sprints");
            }
            let sprints = self.active_sprints.iter();
            let sprints = sprints.map(|id| json!({ "id": id, "name": format!("Sprint {id}") }));
            return page(sprints.collect());
        }
        ok(json!({
            "filter": { "id": id },
            "columnConfig": { "columns": [
                { "name": "Backlog", "statuses": [] },
                { "name": "To do", "statuses": [{ "id": "1" }] },
                { "name": "Doing", "statuses": [{ "id": "2" }] },
                { "name": "Done", "statuses": [{ "id": "3" }] },
            ] },
        }))
    }
}
