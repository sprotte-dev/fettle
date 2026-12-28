use std::{error::Error, io, process::ExitCode};

use clap::{Parser, Subcommand};
use fettle_core::{
    app,
    credentials::Credentials,
    issue::{Issue, search},
    jira::JiraClient,
    store::Store,
    sync::Syncer,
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
    /// Load your issues and the current sprint from Jira and save them on this Mac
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
    match command {
        Command::Login => login().await,
        Command::Fetch => fetch().await,
        Command::List => {
            let mut issues = saved_issues()?;
            issues.retain(|issue| issue.is_mine);
            print_issues(&issues);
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
    JiraClient::new(&credentials)?.current_user().await?;
    credentials.save()?;
    eprintln!("Logged in. Run `fettle-cli fetch` to load your issues.");
    Ok(())
}

async fn fetch() -> Result<(), Box<dyn Error>> {
    let credentials = Credentials::load()?;
    Syncer::new(&credentials, open_store()?)?.sync().await?;
    eprintln!("Issues saved: {}", open_store()?.issues()?.len());
    Ok(())
}

fn saved_issues() -> Result<Vec<Issue>, Box<dyn Error>> {
    let issues = open_store()?.issues()?;
    if issues.is_empty() {
        eprintln!("No issues saved. Run `fettle-cli fetch` to load them.");
    }
    Ok(issues)
}

fn open_store() -> Result<Store, Box<dyn Error>> {
    Ok(Store::open(&app::database())?)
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
