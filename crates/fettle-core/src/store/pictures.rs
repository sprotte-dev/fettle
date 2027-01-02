//! Where Jira has the pictures of people. The pictures themselves are in `files::Cache`.

use rusqlite::{Connection, OptionalExtension};

use super::{Store, StoreError, issues::expect_account};
use crate::issue::Person;

impl Store {
    /// The address of the picture of a person.
    pub fn picture(&self, person_id: &str) -> Result<Option<String>, StoreError> {
        Ok(find(&self.db, person_id)?)
    }

    /// For people from `account` that are in nothing else that is saved.
    pub fn save_pictures<'a>(
        &mut self,
        account: &str,
        people: impl IntoIterator<Item = &'a Person>,
    ) -> Result<(), StoreError> {
        let mut new = Vec::new();
        for person in people {
            if person.picture.is_some() && find(&self.db, &person.id)? != person.picture {
                new.push(person);
            }
        }
        // Usually there is nothing new, and a search does not have to wait for a sync that writes.
        if new.is_empty() {
            return Ok(());
        }
        let transaction = self.write()?;
        expect_account(&transaction, account)?;
        save_pictures(&transaction, new)?;
        transaction.commit()?;
        Ok(())
    }
}

fn find(db: &Connection, person_id: &str) -> rusqlite::Result<Option<String>> {
    db.prepare_cached("SELECT address FROM pictures WHERE person_id = ?1")?
        .query_row([person_id], |row| row.get(0))
        .optional()
}

pub(super) fn save_pictures<'a>(
    db: &Connection,
    people: impl IntoIterator<Item = &'a Person>,
) -> Result<(), StoreError> {
    let mut upsert = db.prepare_cached(
        "INSERT INTO pictures (person_id, address) VALUES (?1, ?2)
         ON CONFLICT DO UPDATE SET address = excluded.address
         WHERE address IS NOT excluded.address",
    )?;
    for person in people {
        if let Some(address) = &person.picture {
            upsert.execute([&person.id, address])?;
        }
    }
    Ok(())
}
