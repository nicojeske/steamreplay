//! "You are": the Person on Fireshare who records on this PC. The choice keeps the Person's name, so it
//! works without a connection; every list of Persons the app reads brings that name up to date.

use tauri::AppHandle;

use super::{Client, FireshareOptions, Person, config};
use crate::settings::{read, write};
use steamreplay_core::app::{YOU_ARE_KEY, You};
use steamreplay_core::error::AppResult;

/// Where the choice is kept: the app's settings.
pub trait Choice: Send + Sync {
    /// The chosen Person; `None` when nobody is.
    fn stored(&self) -> Option<You>;
    fn keep(&self, you: Option<You>) -> AppResult<()>;
}

impl Choice for AppHandle {
    fn stored(&self) -> Option<You> {
        read(self, YOU_ARE_KEY)
    }

    fn keep(&self, you: Option<You>) -> AppResult<()> {
        write(self, YOU_ARE_KEY, you)
    }
}

/// Chooses a Person of the connected server, or nobody.
pub fn set(app: &AppHandle, person: Option<Person>) -> AppResult<()> {
    let server = config::get(app).url.unwrap_or_default();
    app.keep(person.map(|p| You { person_id: p.id, name: p.name, server }))
}

/// The upload options of the server, whose Persons bring the chosen one's name up to date.
pub async fn options(choice: &dyn Choice, client: &Client) -> AppResult<FireshareOptions> {
    let options = client.options().await?;
    refresh(choice, &options.persons, client.server());
    Ok(options)
}

/// Takes over a new name of the chosen Person from `persons`, which `server` just listed.
/// One who isn't listed any more stays chosen, by the last name known.
pub fn refresh(choice: &dyn Choice, persons: &[Person], server: &str) {
    let Some(you) = choice.stored() else { return };
    if let Some(now) = found(&you, persons, server).filter(|now| *now != you)
        && let Err(e) = choice.keep(Some(now))
    {
        log::warn!("could not store the new name of the \"You are\" Person: {}", e.full());
    }
}

/// `you` as `server` lists them now: the Person with the id, which counts only on the server it is from, or
/// else the one with the name. `None`: `server` doesn't list them.
pub fn found(you: &You, persons: &[Person], server: &str) -> Option<You> {
    let by_id = persons.iter().find(|p| you.server == server && p.id == you.person_id);
    let now = by_id.or_else(|| persons.iter().find(|p| p.name == you.name))?;
    Some(You { person_id: now.id, name: now.name.clone(), server: server.to_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "https://clips.example.com";

    fn person(id: u32, name: &str) -> Person {
        Person { id, name: name.into() }
    }

    fn ana() -> You {
        You { person_id: 3, name: "Ana".into(), server: HOME.into() }
    }

    #[test]
    fn a_renamed_person_is_found_by_id_and_one_who_is_gone_is_not() {
        let renamed = found(&ana(), &[person(4, "Ana"), person(3, "Anna")], HOME).unwrap();
        assert_eq!((renamed.person_id, renamed.name.as_str()), (3, "Anna"));
        assert_eq!(found(&ana(), &[person(4, "Ben")], HOME), None);
        // Their tag was deleted and made again.
        assert_eq!(found(&ana(), &[person(9, "Ana")], HOME).unwrap().person_id, 9);
    }

    #[test]
    fn on_another_server_only_the_name_counts() {
        let other = "https://other.example.com";
        assert_eq!(found(&ana(), &[person(3, "Ben")], other), None);
        let there = found(&ana(), &[person(3, "Ben"), person(8, "Ana")], other).unwrap();
        assert_eq!(there, You { person_id: 8, name: "Ana".into(), server: other.into() });
    }
}
