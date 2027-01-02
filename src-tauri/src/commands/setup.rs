use std::sync::Mutex;

use fettle_core::{
    credentials::{Credentials, CredentialsError},
    issue::Person,
    sync::account::{self, CheckedLogin, LoginProblem},
};
use jiff::civil::Date;
use serde::Serialize;
use tauri::{AppHandle, State};

use super::updates::can_update;
use crate::{LocalStore, database, is_demo, sync};

/// A login that has worked and waits for the user to say that they want to switch to it. This way,
/// the token has to come from the window only once.
#[derive(Default)]
pub struct LoginCheck(Mutex<Attempt>);

#[derive(Default)]
struct Attempt {
    /// Tells a late answer for an earlier attempt from the current one.
    number: u32,
    login: Option<CheckedLogin>,
}

impl LoginCheck {
    fn begin(&self) -> u32 {
        let mut attempt = self.0.lock().expect("no earlier attempt panicked");
        attempt.number += 1;
        attempt.login = None;
        attempt.number
    }

    fn finish(&self, number: u32, login: CheckedLogin) {
        let mut attempt = self.0.lock().expect("no earlier attempt panicked");
        if attempt.number == number {
            attempt.login = Some(login);
        }
    }

    fn take(&self) -> Option<CheckedLogin> {
        let mut attempt = self.0.lock().expect("no earlier attempt panicked");
        attempt.login.take()
    }
}

#[derive(Serialize)]
pub struct SessionInfo {
    /// Whose data is saved on this Mac, also when the login does not work any more.
    account: Option<String>,
    user: Option<Person>,
    #[serde(flatten)]
    session: sync::Session,
}

#[tauri::command(async)]
pub fn read_session(store: State<LocalStore>, background: State<sync::Background>) -> SessionInfo {
    // Why the database cannot be read shows up in the list.
    let state = store.state().ok().flatten();
    let (account, user) = state.map(|state| (state.account, state.user)).unzip();
    SessionInfo {
        account,
        user,
        session: background.session(),
    }
}

fn problem(message: String) -> LoginProblem {
    LoginProblem {
        field: None,
        message,
    }
}

/// Asks whether there is such a Jira site. Returns its address.
#[tauri::command]
pub async fn check_site(site: String) -> Result<String, LoginProblem> {
    account::check_site(&site).await
}

/// Whether Fettle already uses this token. A renewal needs another one.
#[tauri::command(async)]
pub fn uses_token(background: State<sync::Background>, token: String) -> bool {
    background.uses_token(&token)
}

/// Asks Jira whether the login works. Returns how many unsent changes stay behind with the
/// account that is in use now. `log_in` switches to the new one.
#[tauri::command]
pub async fn check_login(
    store: State<'_, LocalStore>,
    check: State<'_, LoginCheck>,
    site: String,
    email: String,
    token: String,
    token_expires: Option<Date>,
) -> Result<usize, LoginProblem> {
    let number = check.begin();
    match Credentials::from_environment() {
        Ok(None) if !is_demo() => {}
        Err(error @ CredentialsError::IncompleteEnvironment) => {
            return Err(problem(error.to_string()));
        }
        _ => return Err(problem("This version of Fettle has a fixed login.".into())),
    }
    let login = CheckedLogin::check(&site, &email, &token, token_expires).await?;
    let current = store.state().map_err(problem)?;
    let account = current.map(|state| state.account).unwrap_or_default();
    let left_behind = store
        .read(&account, |store| login.changes_left_behind(store))
        .map_err(problem)?;
    check.finish(number, login);
    Ok(left_behind)
}

/// The user does not want to log in after all.
#[tauri::command(async)]
pub fn forget_login(check: State<LoginCheck>) {
    check.begin();
}

#[tauri::command]
pub async fn log_in(
    background: State<'_, sync::Background>,
    check: State<'_, LoginCheck>,
) -> Result<(), String> {
    let login = check.take().ok_or("Check the login again first.")?;
    background.switch(Some(login)).await
}

#[tauri::command]
pub async fn log_out(background: State<'_, sync::Background>) -> Result<(), String> {
    background.switch(None).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct About {
    version: String,
    database: String,
    can_update: bool,
}

#[tauri::command(async)]
pub fn about(app: AppHandle) -> About {
    About {
        version: app.package_info().version.to_string(),
        database: database().display().to_string(),
        can_update: can_update(&app),
    }
}
