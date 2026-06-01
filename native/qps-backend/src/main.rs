use anyhow::{anyhow, Context, Result};
use futures::stream::{self, StreamExt};
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION, USER_AGENT};
use reqwest::{Client, StatusCode};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::env;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::OnceLock;
use std::time::Duration;
use tokio::fs;
use tokio::io::{self, AsyncReadExt};

const COMMUNITY_PLUGINS_URL: &str =
    "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-plugins.json";
const COMMUNITY_THEMES_URL: &str =
    "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/master/community-css-themes.json";
const DEFAULT_CONCURRENCY: usize = 6;
const REQUEST_TIMEOUT_SECS: u64 = 30;

static GITHUB_TOKEN: OnceLock<String> = OnceLock::new();

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommandPayload {
    obsidian_dir: PathBuf,
    plugins_dir: Option<PathBuf>,
    themes_dir: Option<PathBuf>,
    ids: Option<Vec<String>>,
    themes: Option<Vec<String>>,
    self_plugin_id: Option<String>,
    max_concurrency: Option<usize>,
    github_token: Option<String>,
    plugin_registry: Option<Vec<PluginRegistryEntry>>,
    theme_registry: Option<Vec<ThemeRegistryEntry>>,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
struct PluginRegistryEntry {
    id: String,
    name: String,
    author: String,
    description: String,
    repo: String,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
struct ThemeRegistryEntry {
    name: String,
    author: String,
    repo: String,
    #[serde(default)]
    screenshot: Option<String>,
    #[serde(default)]
    modes: Vec<String>,
    #[serde(default)]
    legacy: bool,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    id: Option<String>,
    name: Option<String>,
    version: Option<String>,
    author: Option<String>,
    description: Option<String>,
    #[serde(default)]
    min_app_version: Option<String>,
    #[serde(default)]
    is_desktop_only: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ThemeManifest {
    name: Option<String>,
    version: Option<String>,
    author: Option<String>,
    #[serde(default)]
    min_app_version: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckPluginUpdatesResponse {
    ok: bool,
    checked: usize,
    skipped_dev: usize,
    updates: Vec<PluginUpdate>,
    errors: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckThemeUpdatesResponse {
    ok: bool,
    checked: usize,
    updates: Vec<ThemeUpdate>,
    errors: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PluginUpdate {
    id: String,
    name: String,
    repo: String,
    current_version: String,
    latest_version: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemeUpdate {
    name: String,
    repo: String,
    current_version: String,
    latest_version: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallEntry {
    id: Option<String>,
    name: String,
    repo: String,
    version: Option<String>,
}

#[derive(Debug, Serialize)]
struct InstallResponse {
    ok: bool,
    installed: Vec<InstallEntry>,
    updated: Vec<InstallEntry>,
    skipped: Vec<InstallEntry>,
    errors: Vec<String>,
}

struct PluginPackage {
    manifest_bytes: Vec<u8>,
    main_js: Vec<u8>,
    styles_css: Option<Vec<u8>>,
    manifest: Manifest,
}

enum ThemePackage {
    Modern {
        manifest_bytes: Vec<u8>,
        css: Vec<u8>,
        manifest: ThemeManifest,
    },
    Legacy {
        css: Vec<u8>,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent {
    event: &'static str,
    operation: &'static str,
    kind: &'static str,
    name: String,
    id: Option<String>,
    repo: String,
    version: Option<String>,
    current: Option<usize>,
    total: usize,
    error: Option<String>,
}

#[tokio::main]
async fn main() -> Result<()> {
    let command = env::args()
        .nth(1)
        .ok_or_else(|| anyhow!("missing backend command"))?;
    let payload = read_payload().await?;
    if let Some(token) = payload
        .github_token
        .as_deref()
        .map(str::trim)
        .filter(|token| !token.is_empty())
    {
        let _ = GITHUB_TOKEN.set(token.to_string());
    }

    let client = Client::builder()
        .default_headers(github_headers()?)
        .connect_timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .build()?;

    match command.as_str() {
        "check-plugin-updates" => print_json(&check_plugin_updates(&client, &payload).await?)?,
        "install-plugins" => {
            print_json(&install_or_update_plugins(&client, &payload, false).await?)?
        }
        "update-plugins" => print_json(&install_or_update_plugins(&client, &payload, true).await?)?,
        "check-theme-updates" => print_json(&check_theme_updates(&client, &payload).await?)?,
        "install-themes" => print_json(&install_or_update_themes(&client, &payload, false).await?)?,
        "update-themes" => print_json(&install_or_update_themes(&client, &payload, true).await?)?,
        other => return Err(anyhow!("unknown backend command: {other}")),
    }

    Ok(())
}

async fn read_payload() -> Result<CommandPayload> {
    let mut stdin = io::stdin();
    let mut input = String::new();
    stdin.read_to_string(&mut input).await?;
    serde_json::from_str(&input).context("failed to parse command payload")
}

fn github_headers() -> Result<HeaderMap> {
    let mut headers = HeaderMap::new();
    headers.insert(
        USER_AGENT,
        HeaderValue::from_static("quick-plugin-switcher"),
    );
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("application/vnd.github+json"),
    );
    Ok(headers)
}

fn print_json<T: Serialize>(value: &T) -> Result<()> {
    println!("{}", serde_json::to_string(value)?);
    Ok(())
}

fn print_progress(event: ProgressEvent) {
    if let Ok(json) = serde_json::to_string(&event) {
        eprintln!("QPS_PROGRESS {json}");
    }
}

fn progress_event(
    event: &'static str,
    operation: &'static str,
    kind: &'static str,
    name: impl Into<String>,
    id: Option<String>,
    repo: impl Into<String>,
    version: Option<String>,
    current: Option<usize>,
    total: usize,
    error: Option<String>,
) -> ProgressEvent {
    ProgressEvent {
        event,
        operation,
        kind,
        name: name.into(),
        id,
        repo: repo.into(),
        version,
        current,
        total,
        error,
    }
}

fn plugins_dir(payload: &CommandPayload) -> PathBuf {
    payload
        .plugins_dir
        .clone()
        .unwrap_or_else(|| payload.obsidian_dir.join("plugins"))
}

fn themes_dir(payload: &CommandPayload) -> PathBuf {
    payload
        .themes_dir
        .clone()
        .unwrap_or_else(|| payload.obsidian_dir.join("themes"))
}

fn normalize_version(version: &str) -> &str {
    version
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V')
        .trim_start_matches('.')
}

fn parsed_version(version: &str) -> Option<Version> {
    Version::parse(normalize_version(version)).ok()
}

fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    match (parsed_version(a), parsed_version(b)) {
        (Some(a), Some(b)) => a.cmp(&b),
        _ => normalize_version(a).cmp(normalize_version(b)),
    }
}

fn is_newer(latest: &str, current: &str) -> bool {
    compare_versions(latest, current).is_gt()
}

fn github_get(client: &Client, url: &str) -> reqwest::RequestBuilder {
    let request = client.get(url);
    if is_github_auth_url(url) {
        if let Some(token) = GITHUB_TOKEN.get() {
            return request.header(AUTHORIZATION, format!("Bearer {token}"));
        }
    }
    request
}

fn is_github_auth_url(url: &str) -> bool {
    url.starts_with("https://api.github.com/")
        || url.starts_with("https://raw.githubusercontent.com/")
}

async fn fetch_bytes(client: &Client, url: &str) -> Result<Vec<u8>> {
    let response = github_get(client, url)
        .send()
        .await
        .with_context(|| url.to_string())?;
    if response.status() == StatusCode::NOT_FOUND {
        return Err(anyhow!("not found: {url}"));
    }
    let status = response.status();
    if !status.is_success() {
        return Err(anyhow!("GET {url} failed with HTTP {status}"));
    }
    Ok(response.bytes().await?.to_vec())
}

async fn fetch_json<T: for<'de> Deserialize<'de>>(client: &Client, url: &str) -> Result<T> {
    let bytes = fetch_bytes(client, url).await?;
    serde_json::from_slice(&bytes).with_context(|| format!("{url} is not valid JSON"))
}

async fn load_plugin_registry(
    client: &Client,
    payload: &CommandPayload,
) -> Result<HashMap<String, PluginRegistryEntry>> {
    let entries = match &payload.plugin_registry {
        Some(entries) => entries.clone(),
        None => fetch_json(client, COMMUNITY_PLUGINS_URL).await?,
    };
    Ok(entries
        .into_iter()
        .map(|entry| (entry.id.to_lowercase(), entry))
        .collect())
}

async fn load_theme_registry(
    client: &Client,
    payload: &CommandPayload,
) -> Result<HashMap<String, ThemeRegistryEntry>> {
    let entries = match &payload.theme_registry {
        Some(entries) => entries.clone(),
        None => fetch_json(client, COMMUNITY_THEMES_URL).await?,
    };
    Ok(entries
        .into_iter()
        .map(|entry| (entry.name.to_lowercase(), entry))
        .collect())
}

fn get_plugin_entry<'a>(
    registry: &'a HashMap<String, PluginRegistryEntry>,
    id: &str,
) -> Option<&'a PluginRegistryEntry> {
    registry.get(&id.to_lowercase()).or_else(|| {
        registry.values().find(|entry| {
            entry.id.eq_ignore_ascii_case(id)
                || entry.name.eq_ignore_ascii_case(id)
                || entry.repo.eq_ignore_ascii_case(id)
        })
    })
}

fn get_theme_entry<'a>(
    registry: &'a HashMap<String, ThemeRegistryEntry>,
    name: &str,
) -> Option<&'a ThemeRegistryEntry> {
    registry.get(&name.to_lowercase()).or_else(|| {
        registry.values().find(|entry| {
            entry.name.eq_ignore_ascii_case(name) || entry.repo.eq_ignore_ascii_case(name)
        })
    })
}

async fn read_json_file<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<T> {
    let content = fs::read_to_string(path).await?;
    Ok(serde_json::from_str(&content)?)
}

async fn installed_plugin_manifests(plugins_dir: &Path) -> Result<Vec<(PathBuf, Manifest)>> {
    let mut plugins = Vec::new();
    let mut entries = match fs::read_dir(plugins_dir).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(plugins),
        Err(error) => return Err(error.into()),
    };

    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        let manifest_path = path.join("manifest.json");
        if let Ok(manifest) = read_json_file::<Manifest>(&manifest_path).await {
            plugins.push((path, manifest));
        }
    }

    Ok(plugins)
}

async fn installed_theme_manifests(themes_dir: &Path) -> Result<Vec<(PathBuf, ThemeManifest)>> {
    let mut themes = Vec::new();
    let mut entries = match fs::read_dir(themes_dir).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(themes),
        Err(error) => return Err(error.into()),
    };

    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        let manifest_path = path.join("manifest.json");
        if let Ok(manifest) = read_json_file::<ThemeManifest>(&manifest_path).await {
            themes.push((path, manifest));
        }
    }

    Ok(themes)
}

async fn is_dev_plugin(plugin_dir: &Path) -> bool {
    fs::metadata(plugin_dir.join("package.json")).await.is_ok()
}

async fn fetch_plugin_package(client: &Client, repo: &str) -> Result<PluginPackage> {
    let manifest_url = release_asset_url(repo, "manifest.json");
    let main_url = release_asset_url(repo, "main.js");
    let styles_url = release_asset_url(repo, "styles.css");
    let manifest_bytes = fetch_bytes(client, &manifest_url)
        .await
        .with_context(|| format!("failed to download latest release manifest.json from {repo}"))?;
    let manifest = serde_json::from_slice::<Manifest>(&manifest_bytes)
        .context("release manifest.json is not valid JSON")?;
    let main_js = fetch_bytes(client, &main_url)
        .await
        .with_context(|| format!("failed to download latest release main.js from {repo}"))?;
    let styles_css = fetch_bytes(client, &styles_url).await.ok();
    Ok(PluginPackage {
        manifest_bytes,
        main_js,
        styles_css,
        manifest,
    })
}

async fn fetch_theme_package(client: &Client, repo: &str) -> Result<ThemePackage> {
    let manifest_url = raw_head_url(repo, "manifest.json");
    let theme_url = raw_head_url(repo, "theme.css");
    let legacy_url = raw_head_url(repo, "obsidian.css");
    match (
        fetch_bytes(client, &manifest_url).await,
        fetch_bytes(client, &theme_url).await,
    ) {
        (Ok(manifest_bytes), Ok(css)) => {
            let manifest = serde_json::from_slice::<ThemeManifest>(&manifest_bytes)
                .context("theme manifest.json is not valid JSON")?;
            Ok(ThemePackage::Modern {
                manifest_bytes,
                css,
                manifest,
            })
        }
        _ => {
            let css = fetch_bytes(client, &legacy_url)
                .await
                .context("theme has no theme.css or obsidian.css")?;
            Ok(ThemePackage::Legacy { css })
        }
    }
}

fn release_asset_url(repo: &str, file: &str) -> String {
    format!("https://github.com/{repo}/releases/latest/download/{file}")
}

fn raw_head_url(repo: &str, file: &str) -> String {
    format!("https://raw.githubusercontent.com/{repo}/HEAD/{file}")
}

async fn check_plugin_updates(
    client: &Client,
    payload: &CommandPayload,
) -> Result<CheckPluginUpdatesResponse> {
    let registry = load_plugin_registry(client, payload).await?;
    let plugin_root = plugins_dir(payload);
    let installed = installed_plugin_manifests(&plugin_root).await?;
    let self_id = payload.self_plugin_id.as_deref();
    let concurrency = payload
        .max_concurrency
        .unwrap_or(DEFAULT_CONCURRENCY)
        .max(1);
    let mut skipped_dev = 0;
    let mut errors = Vec::new();
    let mut candidates = Vec::new();

    for (plugin_dir, manifest) in installed {
        let id = match manifest.id.clone() {
            Some(id) => id,
            None => continue,
        };
        if Some(id.as_str()) == self_id {
            continue;
        }
        if is_dev_plugin(&plugin_dir).await {
            skipped_dev += 1;
            continue;
        }
        let Some(entry) = get_plugin_entry(&registry, &id).cloned() else {
            continue;
        };
        let Some(current_version) = manifest.version.clone() else {
            errors.push(format!("{id}: installed manifest has no version"));
            continue;
        };
        candidates.push((manifest, entry, current_version));
    }

    let checked = candidates.len();
    let completed = AtomicUsize::new(0);
    let results = stream::iter(candidates)
        .map(|(manifest, entry, current_version)| {
            let completed = &completed;
            async move {
                print_progress(progress_event(
                    "start",
                    "check",
                    "plugin",
                    manifest.name.clone().unwrap_or_else(|| entry.name.clone()),
                    Some(entry.id.clone()),
                    entry.repo.clone(),
                    None,
                    None,
                    checked,
                    None,
                ));
                let latest_manifest = fetch_json::<Manifest>(
                    client,
                    &release_asset_url(&entry.repo, "manifest.json"),
                )
                .await;
                let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                match latest_manifest {
                    Ok(latest_manifest) => {
                        let Some(latest_version) = latest_manifest.version.clone() else {
                            return Err(format!("{}: latest manifest has no version", entry.id));
                        };
                        if is_newer(&latest_version, &current_version) {
                            let update = PluginUpdate {
                                id: entry.id,
                                name: manifest.name.unwrap_or(entry.name),
                                repo: entry.repo,
                                current_version,
                                latest_version,
                            };
                            print_progress(progress_event(
                                "success",
                                "check",
                                "plugin",
                                update.name.clone(),
                                Some(update.id.clone()),
                                update.repo.clone(),
                                Some(update.latest_version.clone()),
                                Some(current),
                                checked,
                                None,
                            ));
                            Ok(Some(update))
                        } else {
                            Ok(None)
                        }
                    }
                    Err(error) => Err(format!("{}: {error}", entry.id)),
                }
            }
        })
        .buffer_unordered(concurrency)
        .collect::<Vec<_>>()
        .await;

    let mut updates = Vec::new();
    for result in results {
        match result {
            Ok(Some(update)) => updates.push(update),
            Ok(None) => {}
            Err(error) => errors.push(error),
        }
    }

    Ok(CheckPluginUpdatesResponse {
        ok: errors.is_empty(),
        checked,
        skipped_dev,
        updates,
        errors,
    })
}

async fn install_or_update_plugins(
    client: &Client,
    payload: &CommandPayload,
    update_only: bool,
) -> Result<InstallResponse> {
    let registry = load_plugin_registry(client, payload).await?;
    let plugin_root = plugins_dir(payload);
    fs::create_dir_all(&plugin_root).await?;
    let installed = installed_plugin_versions(&plugin_root).await?;
    let self_id = payload.self_plugin_id.as_deref();
    let ids = payload
        .ids
        .clone()
        .unwrap_or_default()
        .into_iter()
        .filter(|id| Some(id.as_str()) != self_id)
        .collect::<Vec<_>>();
    let total = ids.len();
    let concurrency = payload
        .max_concurrency
        .unwrap_or(DEFAULT_CONCURRENCY)
        .max(1);
    let operation = if update_only { "update" } else { "install" };
    let completed = AtomicUsize::new(0);

    let results = stream::iter(ids)
        .map(|id| {
            let registry = registry.clone();
            let installed = installed.clone();
            let plugin_root = plugin_root.clone();
            let completed = &completed;
            async move {
                let Some(entry) = get_plugin_entry(&registry, &id).cloned() else {
                    let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                    print_progress(progress_event(
                        "error",
                        operation,
                        "plugin",
                        id.clone(),
                        Some(id.clone()),
                        "",
                        None,
                        Some(current),
                        total,
                        Some("not found in community plugin registry".to_string()),
                    ));
                    return Err(format!("{id}: not found in community plugin registry"));
                };
                if !update_only && installed.contains_key(&entry.id.to_lowercase()) {
                    let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                    print_progress(progress_event(
                        "skipped",
                        operation,
                        "plugin",
                        entry.name.clone(),
                        Some(entry.id.clone()),
                        entry.repo.clone(),
                        installed.get(&entry.id.to_lowercase()).cloned(),
                        Some(current),
                        total,
                        Some("already installed".to_string()),
                    ));
                    return Ok(OperationOutcome::Skipped(InstallEntry {
                        id: Some(entry.id),
                        name: entry.name,
                        repo: entry.repo,
                        version: None,
                    }));
                }
                print_progress(progress_event(
                    "start",
                    operation,
                    "plugin",
                    entry.name.clone(),
                    Some(entry.id.clone()),
                    entry.repo.clone(),
                    None,
                    None,
                    total,
                    None,
                ));
                let package = match fetch_plugin_package(client, &entry.repo).await {
                    Ok(package) => package,
                    Err(error) => {
                        let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                        print_progress(progress_event(
                            "error",
                            operation,
                            "plugin",
                            entry.name.clone(),
                            Some(entry.id.clone()),
                            entry.repo.clone(),
                            None,
                            Some(current),
                            total,
                            Some(error.to_string()),
                        ));
                        return Err(format!("{}: {error}", entry.name));
                    }
                };
                if update_only {
                    if let Some(current_version) = installed.get(&entry.id.to_lowercase()) {
                        let latest_version = package.manifest.version.as_deref().unwrap_or("");
                        if !is_newer(latest_version, current_version) {
                            let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                            print_progress(progress_event(
                                "skipped",
                                operation,
                                "plugin",
                                entry.name.clone(),
                                Some(entry.id.clone()),
                                entry.repo.clone(),
                                Some(latest_version.to_string()),
                                Some(current),
                                total,
                                Some("already latest version".to_string()),
                            ));
                            return Ok(OperationOutcome::Skipped(InstallEntry {
                                id: Some(entry.id),
                                name: entry.name,
                                repo: entry.repo,
                                version: Some(latest_version.to_string()),
                            }));
                        }
                    }
                }
                let install_entry =
                    match install_plugin_package(&plugin_root, &entry, package).await {
                        Ok(install_entry) => install_entry,
                        Err(error) => {
                            let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                            print_progress(progress_event(
                                "error",
                                operation,
                                "plugin",
                                entry.name.clone(),
                                Some(entry.id.clone()),
                                entry.repo.clone(),
                                None,
                                Some(current),
                                total,
                                Some(error.to_string()),
                            ));
                            return Err(format!("{}: {error}", entry.name));
                        }
                    };
                let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                print_progress(progress_event(
                    "success",
                    operation,
                    "plugin",
                    install_entry.name.clone(),
                    install_entry.id.clone(),
                    install_entry.repo.clone(),
                    install_entry.version.clone(),
                    Some(current),
                    total,
                    None,
                ));
                if update_only {
                    Ok(OperationOutcome::Updated(install_entry))
                } else {
                    Ok(OperationOutcome::Installed(install_entry))
                }
            }
        })
        .buffer_unordered(concurrency)
        .collect::<Vec<_>>()
        .await;

    Ok(install_response_from_results(results))
}

async fn check_theme_updates(
    client: &Client,
    payload: &CommandPayload,
) -> Result<CheckThemeUpdatesResponse> {
    let registry = load_theme_registry(client, payload).await?;
    let theme_root = themes_dir(payload);
    let installed = installed_theme_manifests(&theme_root).await?;
    let concurrency = payload
        .max_concurrency
        .unwrap_or(DEFAULT_CONCURRENCY)
        .max(1);
    let candidates = installed
        .into_iter()
        .filter_map(|(_, manifest)| {
            let name = manifest.name.clone()?;
            let current_version = manifest.version.clone()?;
            let entry = get_theme_entry(&registry, &name)?.clone();
            Some((manifest, entry, current_version))
        })
        .collect::<Vec<_>>();
    let checked = candidates.len();
    let completed = AtomicUsize::new(0);

    let results = stream::iter(candidates)
        .map(|(manifest, entry, current_version)| {
            let completed = &completed;
            async move {
                let package = fetch_theme_package(client, &entry.repo).await;
                let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                match package {
                    Ok(package) => {
                        let Some(latest_version) = theme_package_version(&package) else {
                            return Ok(None);
                        };
                        if is_newer(&latest_version, &current_version) {
                            let update = ThemeUpdate {
                                name: manifest.name.unwrap_or(entry.name),
                                repo: entry.repo,
                                current_version,
                                latest_version,
                            };
                            print_progress(progress_event(
                                "success",
                                "check",
                                "theme",
                                update.name.clone(),
                                None,
                                update.repo.clone(),
                                Some(update.latest_version.clone()),
                                Some(current),
                                checked,
                                None,
                            ));
                            Ok(Some(update))
                        } else {
                            Ok(None)
                        }
                    }
                    Err(error) => Err(format!("{}: {error}", entry.name)),
                }
            }
        })
        .buffer_unordered(concurrency)
        .collect::<Vec<_>>()
        .await;

    let mut updates = Vec::new();
    let mut errors = Vec::new();
    for result in results {
        match result {
            Ok(Some(update)) => updates.push(update),
            Ok(None) => {}
            Err(error) => errors.push(error),
        }
    }
    Ok(CheckThemeUpdatesResponse {
        ok: errors.is_empty(),
        checked,
        updates,
        errors,
    })
}

async fn install_or_update_themes(
    client: &Client,
    payload: &CommandPayload,
    update_only: bool,
) -> Result<InstallResponse> {
    let registry = load_theme_registry(client, payload).await?;
    let theme_root = themes_dir(payload);
    fs::create_dir_all(&theme_root).await?;
    let installed = installed_theme_versions(&theme_root).await?;
    let targets = payload.themes.clone().unwrap_or_default();
    let total = targets.len();
    let concurrency = payload
        .max_concurrency
        .unwrap_or(DEFAULT_CONCURRENCY)
        .max(1);
    let operation = if update_only { "update" } else { "install" };
    let completed = AtomicUsize::new(0);

    let results = stream::iter(targets)
        .map(|theme| {
            let registry = registry.clone();
            let installed = installed.clone();
            let theme_root = theme_root.clone();
            let completed = &completed;
            async move {
                let Some(entry) = get_theme_entry(&registry, &theme).cloned() else {
                    let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                    print_progress(progress_event(
                        "error",
                        operation,
                        "theme",
                        theme.clone(),
                        None,
                        "",
                        None,
                        Some(current),
                        total,
                        Some("not found in community theme registry".to_string()),
                    ));
                    return Err(format!("{theme}: not found in community theme registry"));
                };
                let installed_version = installed.get(&entry.name.to_lowercase()).cloned();
                if !update_only && installed_version.is_some() {
                    let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                    print_progress(progress_event(
                        "skipped",
                        operation,
                        "theme",
                        entry.name.clone(),
                        None,
                        entry.repo.clone(),
                        installed_version.clone(),
                        Some(current),
                        total,
                        Some("already installed".to_string()),
                    ));
                    return Ok(OperationOutcome::Skipped(InstallEntry {
                        id: None,
                        name: entry.name,
                        repo: entry.repo,
                        version: installed_version,
                    }));
                }
                print_progress(progress_event(
                    "start",
                    operation,
                    "theme",
                    entry.name.clone(),
                    None,
                    entry.repo.clone(),
                    None,
                    None,
                    total,
                    None,
                ));
                let package = match fetch_theme_package(client, &entry.repo).await {
                    Ok(package) => package,
                    Err(error) => {
                        let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                        print_progress(progress_event(
                            "error",
                            operation,
                            "theme",
                            entry.name.clone(),
                            None,
                            entry.repo.clone(),
                            None,
                            Some(current),
                            total,
                            Some(error.to_string()),
                        ));
                        return Err(format!("{}: {error}", entry.name));
                    }
                };
                if update_only {
                    if let (Some(current), Some(latest)) = (
                        installed_version.as_deref(),
                        theme_package_version(&package),
                    ) {
                        if !is_newer(&latest, current) {
                            let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                            print_progress(progress_event(
                                "skipped",
                                operation,
                                "theme",
                                entry.name.clone(),
                                None,
                                entry.repo.clone(),
                                Some(latest.clone()),
                                Some(current),
                                total,
                                Some("already latest version".to_string()),
                            ));
                            return Ok(OperationOutcome::Skipped(InstallEntry {
                                id: None,
                                name: entry.name,
                                repo: entry.repo,
                                version: Some(latest),
                            }));
                        }
                    }
                }
                let install_entry = match install_theme_package(&theme_root, &entry, package).await
                {
                    Ok(install_entry) => install_entry,
                    Err(error) => {
                        let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                        print_progress(progress_event(
                            "error",
                            operation,
                            "theme",
                            entry.name.clone(),
                            None,
                            entry.repo.clone(),
                            None,
                            Some(current),
                            total,
                            Some(error.to_string()),
                        ));
                        return Err(format!("{}: {error}", entry.name));
                    }
                };
                let current = completed.fetch_add(1, Ordering::Relaxed) + 1;
                print_progress(progress_event(
                    "success",
                    operation,
                    "theme",
                    install_entry.name.clone(),
                    None,
                    install_entry.repo.clone(),
                    install_entry.version.clone(),
                    Some(current),
                    total,
                    None,
                ));
                if update_only {
                    Ok(OperationOutcome::Updated(install_entry))
                } else {
                    Ok(OperationOutcome::Installed(install_entry))
                }
            }
        })
        .buffer_unordered(concurrency)
        .collect::<Vec<_>>()
        .await;

    Ok(install_response_from_results(results))
}

#[derive(Debug)]
enum OperationOutcome {
    Installed(InstallEntry),
    Updated(InstallEntry),
    Skipped(InstallEntry),
}

fn install_response_from_results(
    results: Vec<Result<OperationOutcome, String>>,
) -> InstallResponse {
    let mut installed = Vec::new();
    let mut updated = Vec::new();
    let mut skipped = Vec::new();
    let mut errors = Vec::new();
    for result in results {
        match result {
            Ok(OperationOutcome::Installed(entry)) => installed.push(entry),
            Ok(OperationOutcome::Updated(entry)) => updated.push(entry),
            Ok(OperationOutcome::Skipped(entry)) => skipped.push(entry),
            Err(error) => errors.push(error),
        }
    }
    InstallResponse {
        ok: errors.is_empty(),
        installed,
        updated,
        skipped,
        errors,
    }
}

async fn installed_plugin_versions(plugins_dir: &Path) -> Result<HashMap<String, String>> {
    Ok(installed_plugin_manifests(plugins_dir)
        .await?
        .into_iter()
        .filter_map(|(_, manifest)| manifest.id.zip(manifest.version))
        .map(|(id, version)| (id.to_lowercase(), version))
        .collect())
}

async fn installed_theme_versions(themes_dir: &Path) -> Result<HashMap<String, String>> {
    let mut versions: HashMap<String, String> = installed_theme_manifests(themes_dir)
        .await?
        .into_iter()
        .filter_map(|(_, manifest)| manifest.name.zip(manifest.version))
        .map(|(name, version)| (name.to_lowercase(), version))
        .collect();
    let mut entries = match fs::read_dir(themes_dir).await {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(versions),
        Err(error) => return Err(error.into()),
    };
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) == Some("css") {
            if let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) {
                versions.entry(stem.to_lowercase()).or_default();
            }
        }
    }
    Ok(versions)
}

async fn install_plugin_package(
    plugins_dir: &Path,
    entry: &PluginRegistryEntry,
    package: PluginPackage,
) -> Result<InstallEntry> {
    let plugin_dir = plugins_dir.join(&entry.id);
    fs::create_dir_all(&plugin_dir).await?;
    fs::write(plugin_dir.join("manifest.json"), package.manifest_bytes).await?;
    fs::write(plugin_dir.join("main.js"), package.main_js).await?;
    if let Some(styles_css) = package.styles_css {
        fs::write(plugin_dir.join("styles.css"), styles_css).await?;
    }
    Ok(InstallEntry {
        id: Some(entry.id.clone()),
        name: package.manifest.name.unwrap_or_else(|| entry.name.clone()),
        repo: entry.repo.clone(),
        version: package.manifest.version,
    })
}

async fn install_theme_package(
    themes_dir: &Path,
    entry: &ThemeRegistryEntry,
    package: ThemePackage,
) -> Result<InstallEntry> {
    match package {
        ThemePackage::Modern {
            manifest_bytes,
            css,
            manifest,
        } => {
            let theme_name = manifest.name.clone().unwrap_or_else(|| entry.name.clone());
            let theme_dir = themes_dir.join(&theme_name);
            fs::create_dir_all(&theme_dir).await?;
            fs::write(theme_dir.join("manifest.json"), manifest_bytes).await?;
            fs::write(theme_dir.join("theme.css"), css).await?;
            Ok(InstallEntry {
                id: None,
                name: theme_name,
                repo: entry.repo.clone(),
                version: manifest.version,
            })
        }
        ThemePackage::Legacy { css } => {
            let file_name = format!("{}.css", sanitize_file_name(&entry.name));
            fs::write(themes_dir.join(file_name), css).await?;
            Ok(InstallEntry {
                id: None,
                name: entry.name.clone(),
                repo: entry.repo.clone(),
                version: None,
            })
        }
    }
}

fn theme_package_version(package: &ThemePackage) -> Option<String> {
    match package {
        ThemePackage::Modern { manifest, .. } => manifest.version.clone(),
        ThemePackage::Legacy { .. } => None,
    }
}

fn sanitize_file_name(name: &str) -> String {
    let sanitized = name
        .chars()
        .map(|ch| match ch {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '-',
            _ => ch,
        })
        .collect::<String>()
        .trim()
        .trim_matches('.')
        .to_string();
    if sanitized.is_empty() {
        "theme".to_string()
    } else {
        sanitized
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_versions_instead_of_lexical_strings() {
        assert!(is_newer("10.0.0", "9.9.9"));
        assert!(is_newer("v2.10.0", "2.9.9"));
        assert!(!is_newer("1.0.0", "1.0.0"));
    }

    #[test]
    fn builds_release_asset_urls_for_plugin_downloads() {
        assert_eq!(
            release_asset_url("liamcain/obsidian-calendar-plugin", "main.js"),
            "https://github.com/liamcain/obsidian-calendar-plugin/releases/latest/download/main.js"
        );
    }

    #[test]
    fn builds_raw_head_urls_for_theme_downloads() {
        assert_eq!(
            raw_head_url("kognise/obsidian-atom", "obsidian.css"),
            "https://raw.githubusercontent.com/kognise/obsidian-atom/HEAD/obsidian.css"
        );
    }

    #[test]
    fn sanitizes_legacy_theme_file_names() {
        assert_eq!(sanitize_file_name("Atom"), "Atom");
        assert_eq!(sanitize_file_name("bad/theme:name"), "bad-theme-name");
        assert_eq!(sanitize_file_name("..."), "theme");
    }
}
