use std::{env, error::Error, io, process::ExitCode};

use fettle_core::{issue::Issue, jira::JiraClient};

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Error: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), Box<dyn Error>> {
    let site = setting(
        "FETTLE_SITE",
        "Jira site (your-site.atlassian.net)",
        read_line,
    )?;
    let email = setting("FETTLE_EMAIL", "Email", read_line)?;
    let token = setting(
        "FETTLE_TOKEN",
        "API token (hidden)",
        rpassword::read_password,
    )?;

    let issues = JiraClient::new(&site, email, token)?
        .assigned_issues()
        .await?;
    print_issues(&issues);
    Ok(())
}

/// Reads a setting from the environment and asks for it when it is not set.
fn setting(
    variable: &str,
    label: &str,
    read: impl FnOnce() -> io::Result<String>,
) -> io::Result<String> {
    if let Ok(value) = env::var(variable) {
        return Ok(value);
    }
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
    if issues.is_empty() {
        eprintln!("No issues are assigned to you.");
        return;
    }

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
