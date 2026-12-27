use std::{env, error::Error, io, process::ExitCode};

use clap::{Parser, Subcommand};
use fettle_core::{
    credentials::Credentials,
    issue::{Issue, search},
    jira::JiraClient,
    store::Store,
};

/// Your Jira issues in the terminal, also without a connection.
#[derive(Parser)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Check your Jira login and save it in the macOS Keychain
    Login,
    /// Load your assigned issues from Jira and save them on this Mac
    Fetch,
    /// List the saved issues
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
    match command {
        Command::Login => login().await,
        Command::Fetch => fetch().await,
        Command::List => {
            print_issues(&saved_issues()?);
            Ok(())
        }
        Command::Search { words } => {
            let saved = saved_issues()?;
            let nothing_saved = saved.is_empty();
            let found = search(saved, &words.join(" "));
            if found.is_empty() && !nothing_saved {
                eprintln!("No saved issue matches.");
            }
            print_issues(&found);
            Ok(())
        }
    }
}

async fn login() -> Result<(), Box<dyn Error>> {
    let credentials = Credentials {
        site: ask("Jira site (your-site.atlassian.net)", read_line)?,
        email: ask("Email", read_line)?,
        token: ask("API token (hidden)", rpassword::read_password)?,
    };
    JiraClient::new(&credentials)?.check_login().await?;
    credentials.save()?;
    eprintln!("Logged in. Run `fettle-cli fetch` to load your issues.");
    Ok(())
}

async fn fetch() -> Result<(), Box<dyn Error>> {
    let credentials = match credentials_from_env()? {
        Some(credentials) => credentials,
        None => {
            Credentials::load()?.ok_or("You are not logged in. Run `fettle-cli login` first.")?
        }
    };
    let issues = JiraClient::new(&credentials)?.assigned_issues().await?;
    open_store()?.replace_issues(&issues)?;
    eprintln!("Issues saved: {}", issues.len());
    Ok(())
}

/// Lets scripts and tests run without the Keychain.
fn credentials_from_env() -> Result<Option<Credentials>, Box<dyn Error>> {
    match ["FETTLE_SITE", "FETTLE_EMAIL", "FETTLE_TOKEN"].map(|name| env::var(name).ok()) {
        [Some(site), Some(email), Some(token)] => Ok(Some(Credentials { site, email, token })),
        [None, None, None] => Ok(None),
        _ => {
            Err("Set FETTLE_SITE, FETTLE_EMAIL and FETTLE_TOKEN together, or none of them.".into())
        }
    }
}

fn saved_issues() -> Result<Vec<Issue>, Box<dyn Error>> {
    let issues = open_store()?.issues()?;
    if issues.is_empty() {
        eprintln!("No issues saved. Run `fettle-cli fetch` to load them.");
    }
    Ok(issues)
}

fn open_store() -> Result<Store, Box<dyn Error>> {
    Ok(Store::open(&Store::default_path())?)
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
    let status_width = width(|issue| &issue.status);

    for issue in issues {
        println!(
            "{:key_width$}  {:status_width$}  {}",
            issue.key, issue.status, issue.summary
        );
    }
}
