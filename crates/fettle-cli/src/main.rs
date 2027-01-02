use std::{error::Error, io, process::ExitCode};

use clap::{Parser, Subcommand};
use fettle_core::{
    app,
    credentials::{Credentials, CredentialsError},
    files::Cache,
    issue::Issue,
    store::Store,
    sync::{SyncError, Syncer, account::CheckedLogin},
};

/// Your Jira issues in the terminal, also without a connection.
#[derive(Parser)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Check your Jira login and save it in the macOS Keychain, the Windows Credential Manager or the
    /// keyring of a Linux desktop
    Login,
    /// Load your issues and the current sprint from Jira and save them on this computer
    Fetch,
    /// List the saved issues that are assigned to you
    List,
    /// Search the saved issues by key and summary
    Search {
        #[arg(required = true)]
        words: Vec<String>,
    },
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match run(Cli::parse().command).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Error: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn run(command: Command) -> Result<(), Box<dyn Error>> {
    #[cfg(target_os = "linux")]
    app::protect_folders()?;
    match command {
        Command::Login => login().await,
        Command::Fetch => fetch().await,
        Command::List => {
            let mut issues = saved_issues(&open_store()?)?;
            issues.retain(|issue| issue.is_mine);
            print_issues(&issues);
            Ok(())
        }
        Command::Search { words } => {
            let store = open_store()?;
            let found = store.search(&words.join(" "))?;
            if found.is_empty() && !saved_issues(&store)?.is_empty() {
                eprintln!("No saved issue matches.");
            }
            print_issues(&found);
            Ok(())
        }
    }
}

async fn login() -> Result<(), Box<dyn Error>> {
    let site = ask("Jira site (your-site.atlassian.net)", read_line)?;
    let email = ask("Email", read_line)?;
    let token = ask("API token (hidden)", rpassword::read_password)?;
    let login = CheckedLogin::check(&site, &email, &token, None)
        .await
        .map_err(|problem| problem.message)?;
    let mut store = open_store()?;
    remove_files(login.log_in(&mut store, &app::logins())?);
    // The login is saved. If this fails, the next start makes up for it.
    let _ = app::accounts().read();
    eprintln!("Logged in. Run `fettle-cli fetch` to load your issues.");
    Ok(())
}

/// Of an account that is not in use any more. What another program has open goes when Fettle starts.
fn remove_files(left_account: Option<String>) {
    if let Some(account) = left_account {
        Cache::new(app::files()).forget(&account);
    }
}

async fn fetch() -> Result<(), Box<dyn Error>> {
    let environment = Credentials::from_environment()?;
    let database = app::accounts().shown_database()?;
    let (_, mut syncer) =
        Syncer::from_saved(&database, &app::logins(), environment).inspect_err(|error| {
            if matches!(error, SyncError::Credentials(CredentialsError::NotLoggedIn)) {
                eprintln!("Log in with Fettle or with `fettle-cli login` first.");
            }
        })?;
    let result = syncer.sync().await;
    remove_files(syncer.take_left_account());
    result?;
    let store = open_store()?;
    eprintln!("Issues saved: {}", store.issues()?.len());
    let waiting = store.changes()?.waiting;
    if waiting > 0 {
        eprintln!("Changes still waiting: {waiting}");
    }
    Ok(())
}

fn saved_issues(store: &Store) -> Result<Vec<Issue>, Box<dyn Error>> {
    let issues = store.issues()?;
    if issues.is_empty() {
        eprintln!("No issues saved. Run `fettle-cli fetch` to load them.");
    }
    Ok(issues)
}

fn open_store() -> Result<Store, Box<dyn Error>> {
    Ok(Store::open(&app::accounts().shown_database()?)?)
}

fn ask(label: &str, read: impl FnOnce() -> io::Result<String>) -> io::Result<String> {
    // Prompts go to stderr so that piped output contains only issues.
    eprint!("{label}: ");
    Ok(read()?.trim().to_owned())
}

fn read_line() -> io::Result<String> {
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    Ok(line)
}

fn print_issues(issues: &[Issue]) {
    let width = |text: fn(&Issue) -> &str| {
        issues
            .iter()
            .map(|issue| text(issue).chars().count())
            .max()
            .unwrap_or_default()
    };
    let key_width = width(|issue| &issue.key);
    let status_width = width(|issue| &issue.status.name);

    for issue in issues {
        println!(
            "{:key_width$}  {:status_width$}  {}",
            issue.key, issue.status.name, issue.summary
        );
    }
}
