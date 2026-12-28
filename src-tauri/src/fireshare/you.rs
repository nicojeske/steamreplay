//! "You are": the Person on Fireshare who records on this PC. The choice keeps the Person's name, so it
//! works without a connection; every list of Persons the app reads brings that name up to date.

use tauri::AppHandle;

use super::{Client, Person, config, is_video_id};
use crate::settings::{read, write};
use steamreplay_core::app::{self as app_dirs, YOU_ARE_KEY, You};
use steamreplay_core::error::{AppError, AppResult};
use steamreplay_core::ledger;

/// The uploads asked for their Persons before the clips awaiting review: some may be deleted on Fireshare.
const UPLOADS_TRIED: usize = 5;

/// The chosen Person; `None` when nobody is.
pub fn stored(app: &AppHandle) -> Option<You> {
    read(app, YOU_ARE_KEY)
}

/// Chooses a Person of the connected server, or nobody.
pub fn set(app: &AppHandle, person: Option<Person>) -> AppResult<()> {
    let server = config::get(app).url.unwrap_or_default();
    write(app, YOU_ARE_KEY, person.map(|p| You { person_id: p.id, name: p.name, server }))
}

/// Takes over a new name of the chosen Person from `persons`, which the connected server just listed.
/// One who isn't listed any more stays chosen, by the last name known.
pub fn refresh(app: &AppHandle, persons: &[Person]) {
    let (Some(you), Some(server)) = (stored(app), config::get(app).url) else { return };
    if let Some(now) = found(&you, persons, &server).filter(|now| *now != you)
        && let Err(e) = write(app, YOU_ARE_KEY, Some(now))
    {
        log::warn!("could not store the new name of the \"You are\" Person: {}", e.full());
    }
}

/// `you` as `server` lists them now: the Person with the id, which counts only on the server it is from, or
/// else the one with the name.
fn found(you: &You, persons: &[Person], server: &str) -> Option<You> {
    let by_id = persons.iter().find(|p| you.server == server && p.id == you.person_id);
    let now = by_id.or_else(|| persons.iter().find(|p| p.name == you.name))?;
    Some(You { person_id: now.id, name: now.name.clone(), server: server.to_owned() })
}

/// Every Person on the connected Fireshare, by name. An API token gets them only together with a clip's
/// Speakers, so this asks about a clip that is there: one of ours, or one awaiting review.
pub async fn persons(client: &Client) -> AppResult<Vec<Person>> {
    let uploads = tauri::async_runtime::spawn_blocking(|| ledger::uploaded(&app_dirs::data_dir()?))
        .await
        .map_err(|e| AppError::Io(format!("background task failed: {e}").into()))??;
    let pages = format!("{}/w/", client.base);
    let ours = uploads.iter().rev().filter_map(|c| c.url.strip_prefix(&pages)).filter(|id| is_video_id(id));
    persons_of(client, ours.take(UPLOADS_TRIED).map(str::to_owned).collect()).await
}

async fn persons_of(client: &Client, clips: Vec<String>) -> AppResult<Vec<Person>> {
    for id in clips {
        match client.speakers(&id).await {
            Ok(list) => return Ok(list.persons),
            Err(AppError::Fireshare(e)) => log::info!("no Persons with clip {id}: {}", e.text),
            Err(e) => return Err(e),
        }
    }
    if client.review_states(&[]).await?.token_queue
        && let Some(clip) = client.review_queue().await?.first()
    {
        return Ok(client.speakers(&clip.video_id).await?.persons);
    }
    Err(AppError::NotFound(
        "Fireshare lists its people only together with a clip, and there is none yet. Upload one, then choose here."
            .into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fireshare::test_server::{mock, test_client};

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

    const LIST: &str = r#"{"speakers": [], "persons": [{"id": 3, "name": "Ana"}]}"#;

    #[tokio::test]
    async fn a_deleted_upload_is_passed_over() {
        let (base, _) = mock(vec![(404, r#"{"error": "Clip not found."}"#), (200, LIST)]).await;
        let got = persons_of(&test_client(&base), vec!["aa".into(), "bb".into()]).await.unwrap();
        assert_eq!(got, [person(3, "Ana")]);
    }

    #[tokio::test]
    async fn without_uploads_a_clip_awaiting_review_gives_the_persons() {
        let queue = r#"[{"video_id": "cc", "title": null, "own": false, "held_at": null}]"#;
        let (base, _) = mock(vec![(200, r#"{"token_queue": true, "clips": []}"#), (200, queue), (200, LIST)]).await;
        assert_eq!(persons_of(&test_client(&base), vec![]).await.unwrap(), [person(3, "Ana")]);
    }

    #[tokio::test]
    async fn a_fireshare_without_clips_says_what_to_do() {
        let (base, _) = mock(vec![(200, r#"{"token_queue": true, "clips": []}"#), (200, "[]")]).await;
        let e = persons_of(&test_client(&base), vec![]).await.unwrap_err();
        assert!(e.to_string().contains("Upload one"), "{e}");
    }
}
