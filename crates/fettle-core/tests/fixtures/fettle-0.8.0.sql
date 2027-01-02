-- A database of Fettle 0.8.0 with made-up data, written by its own code. Sam uses it now, and an
-- earlier account has left its unsent work.
PRAGMA foreign_keys = OFF;
BEGIN TRANSACTION;
CREATE TABLE boards (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        project_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        columns TEXT,
        sprints TEXT NOT NULL
    , swimlanes TEXT) STRICT;
CREATE TABLE changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        issue_key TEXT NOT NULL,
        edit TEXT NOT NULL,
        before TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        rejection TEXT,
        created_ms INTEGER NOT NULL
    , revision INTEGER NOT NULL DEFAULT 0, may_have_arrived INTEGER NOT NULL DEFAULT 0) STRICT;
INSERT INTO "changes" VALUES(1,'me example.atlassian.net','1','DEMO-1','{"field":"summary","value":"Order more tea"}','{"field":"summary","value":"Kettle does not whistle"}',0,NULL,1798909709327,0,0);
INSERT INTO "changes" VALUES(2,'me example.atlassian.net','2','DEMO-2','{"field":"comment","value":{"body":{"content":[{"content":[{"text":"Green tea","type":"text"}],"type":"paragraph"}],"type":"doc","version":1}}}',NULL,1,'{"reason":"No permission","isConflict":false}',1798909709327,0,1);
INSERT INTO "changes" VALUES(3,'sam example.atlassian.net','1','DEMO-1','{"field":"summary","value":"Order more tea"}','{"field":"summary","value":"Kettle does not whistle"}',0,NULL,1798909709384,0,0);
INSERT INTO "changes" VALUES(4,'sam example.atlassian.net','2','DEMO-2','{"field":"comment","value":{"body":{"content":[{"content":[{"text":"Green tea","type":"text"}],"type":"paragraph"}],"type":"doc","version":1}}}',NULL,0,NULL,1798909709384,0,0);
CREATE TABLE choices (
        what TEXT PRIMARY KEY,
        choices TEXT NOT NULL
    ) STRICT;
CREATE TABLE drafts (
        account TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        field TEXT NOT NULL,
        draft TEXT NOT NULL,
        PRIMARY KEY (account, issue_id, field)
    ) STRICT;
INSERT INTO "drafts" VALUES('me example.atlassian.net','1','"comment"','{"text":"Not finished","before":null}');
INSERT INTO "drafts" VALUES('sam example.atlassian.net','1','"comment"','{"text":"Not finished","before":null}');
CREATE TABLE events (
        account TEXT NOT NULL,
        id TEXT NOT NULL,
        issue_id TEXT NOT NULL,
        created_ms INTEGER NOT NULL,
        is_read INTEGER NOT NULL,
        event TEXT NOT NULL,
        PRIMARY KEY (account, id)
    ) STRICT;
INSERT INTO "events" VALUES('me example.atlassian.net','comment 7','1',1798365500000,0,'{"made up":true}');
INSERT INTO "events" VALUES('sam example.atlassian.net','comment 7','1',1798365500000,0,'{"made up":true}');
CREATE TABLE filters (
        account TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        is_chosen INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (account, id)
    ) STRICT;
INSERT INTO "filters" VALUES('me example.atlassian.net','5','Broken kettles',1);
INSERT INTO "filters" VALUES('sam example.atlassian.net','5','Broken kettles',1);
CREATE TABLE issue_details (
        issue_id TEXT PRIMARY KEY REFERENCES issues ON DELETE CASCADE,
        transitions TEXT,
        details_ms INTEGER,
        description TEXT,
        comments TEXT NOT NULL DEFAULT '[]',
        comment_count INTEGER NOT NULL DEFAULT 0
    , content TEXT) STRICT;
INSERT INTO "issue_details" VALUES('1','[{"id":"t1","to":{"id":"1","name":"To Do","category":"toDo"},"needsInput":false,"resolutions":[],"fields":[],"optional":[],"hasUnknownForm":false},{"id":"t2","to":{"id":"2","name":"In Progress","category":"inProgress"},"needsInput":false,"resolutions":[],"fields":[],"optional":[],"hasUnknownForm":false},{"id":"t3","to":{"id":"3","name":"Done","category":"done"},"needsInput":false,"resolutions":[],"fields":[],"optional":[],"hasUnknownForm":false}]',1796115600000,NULL,'[]',0,'{"attachments":[],"links":[],"webLinks":null,"subtasks":[],"fields":[],"form":null,"rights":null,"deletable":null}');
INSERT INTO "issue_details" VALUES('2','[{"id":"t1","to":{"id":"1","name":"To Do","category":"toDo"},"needsInput":false,"resolutions":[],"fields":[],"optional":[],"hasUnknownForm":false},{"id":"t2","to":{"id":"2","name":"In Progress","category":"inProgress"},"needsInput":false,"resolutions":[],"fields":[],"optional":[],"hasUnknownForm":false},{"id":"t3","to":{"id":"3","name":"Done","category":"done"},"needsInput":false,"resolutions":[],"fields":[],"optional":[],"hasUnknownForm":false}]',1796115600000,NULL,'[]',0,'{"attachments":[],"links":[],"webLinks":null,"subtasks":[],"fields":[],"form":null,"rights":null,"deletable":null}');
CREATE TABLE issues (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL,
        summary TEXT NOT NULL,
        status TEXT NOT NULL,
        priority TEXT,
        assignee TEXT,
        updated_ms INTEGER NOT NULL,
        fields TEXT
    ) STRICT;
INSERT INTO "issues" VALUES('1','DEMO-1','Kettle does not whistle','{"id":"1","name":"To Do","category":"toDo"}',NULL,'{"id":"sam","name":"Sam Potter"}',1796115600000,'{"kind":null,"labels":[],"parent":null,"due":null,"reporter":null,"creator":null,"created":null,"project":null,"hasCustomers":null,"watching":{"isWatching":false,"count":1},"others":{}}');
INSERT INTO "issues" VALUES('2','DEMO-2','Kettle does not whistle','{"id":"1","name":"To Do","category":"toDo"}',NULL,'{"id":"sam","name":"Sam Potter"}',1796115600000,'{"kind":null,"labels":[],"parent":null,"due":null,"reporter":null,"creator":null,"created":null,"project":null,"hasCustomers":null,"watching":{"isWatching":false,"count":1},"others":{}}');
CREATE TABLE list_issues (
        list_id INTEGER NOT NULL REFERENCES lists ON DELETE CASCADE,
        issue_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        PRIMARY KEY (list_id, issue_id)
    ) STRICT, WITHOUT ROWID;
INSERT INTO "list_issues" VALUES(1,'1',0);
INSERT INTO "list_issues" VALUES(1,'2',0);
CREATE TABLE lists (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE, -- a ListId as JSON
        state TEXT NOT NULL
    ) STRICT;
INSERT INTO "lists" VALUES(1,'{"kind":"mine"}','{"synced":"2027-01-02T17:08:29.378136875Z","isLoading":false,"error":null,"isShortened":false,"fullySynced":null,"touched":null,"outdated":[]}');
INSERT INTO "lists" VALUES(2,'{"kind":"sprint"}','{"synced":"2027-01-02T17:08:29.378136875Z","isLoading":false,"error":null,"isShortened":false,"fullySynced":null,"touched":null,"outdated":[]}');
CREATE TABLE people (
        project TEXT PRIMARY KEY,
        people TEXT NOT NULL
    ) STRICT;
CREATE TABLE pictures (
        person_id TEXT PRIMARY KEY,
        address TEXT NOT NULL
    ) STRICT;
INSERT INTO "pictures" VALUES('sam','https://pictures.example/sam');
CREATE TABLE projects (
        account TEXT NOT NULL,
        id TEXT NOT NULL,
        key TEXT NOT NULL,
        name TEXT NOT NULL,
        is_chosen INTEGER NOT NULL DEFAULT 0, statuses TEXT,
        PRIMARY KEY (account, id)
    ) STRICT;
INSERT INTO "projects" VALUES('me example.atlassian.net','10','DEMO','Kettles',1,NULL);
INSERT INTO "projects" VALUES('sam example.atlassian.net','10','DEMO','Kettles',1,NULL);
CREATE TABLE releases (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        release TEXT NOT NULL
    ) STRICT;
CREATE TABLE settings (
        account TEXT NOT NULL,
        name TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (account, name)
    ) STRICT;
INSERT INTO "settings" VALUES('me example.atlassian.net','dashboards','[{"columns":[],"id":"1","name":"Today"}]');
INSERT INTO "settings" VALUES('sam example.atlassian.net','dashboards','[{"columns":[],"id":"1","name":"Today"}]');
CREATE TABLE sync (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        account TEXT NOT NULL,
        site TEXT NOT NULL,
        user TEXT NOT NULL,
        synced_ms INTEGER NOT NULL,
        fully_synced_ms INTEGER NOT NULL
    ) STRICT;
INSERT INTO "sync" VALUES(1,'sam example.atlassian.net','https://example.atlassian.net','{"id":"sam","name":"Sam Potter"}',1798909709378,1798909709378);
CREATE TABLE views (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account TEXT NOT NULL,
        name TEXT NOT NULL,
        view TEXT NOT NULL
    ) STRICT;
INSERT INTO "views" VALUES(1,'me example.atlassian.net','Late','{"list":{"kind":"mine"}}');
INSERT INTO "views" VALUES(2,'sam example.atlassian.net','Late','{"list":{"kind":"mine"}}');
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('changes',4);
INSERT INTO "sqlite_sequence" VALUES('views',2);
COMMIT;
PRAGMA user_version = 14;
