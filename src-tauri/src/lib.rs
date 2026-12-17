mod apple_notes;
mod webdav;

use apple_notes::{read_all_apple_notes, ImportedAppleNote};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Mutex;
use tauri::{Manager, State};
use webdav::WebDavClient;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct NoteItem {
    pub id: String,
    pub title: String,
    pub snippet: String,
    pub folder: String,
    pub tags: Vec<String>,
    pub content_html: String,
    pub updated_at: String,
    pub webdav_path: String,
}

#[derive(Deserialize)]
pub struct WebDavConfig {
    pub base_url: String,
    pub username: String,
    pub password: String,
    pub root_folder: String,
    pub allow_insecure: bool,
}

pub struct AppState {
    pub client: Mutex<Option<WebDavClient>>,
    pub resolved_root: Mutex<String>,
}

fn parse_markdown_note(raw: &str, fallback_path: &str, fallback_folder: &str) -> NoteItem {
    let mut id = uuid::Uuid::new_v4().to_string();
    let mut title = "Untitled Note".to_string();
    let mut folder = fallback_folder.to_string();
    let mut tags: Vec<String> = Vec::new();
    let mut updated_at = chrono::Utc::now().to_rfc3339();
    let mut body = raw.to_string();

    if let Some(stripped) = raw.strip_prefix("---\n") {
        if let Some((fm, rest)) = stripped.split_once("\n---\n") {
            body = rest.trim_start().to_string();
            for line in fm.lines() {
                if let Some(v) = line.strip_prefix("id:") {
                    let raw_val = v.trim();
                    id = serde_json::from_str::<String>(raw_val)
                        .unwrap_or_else(|_| raw_val.trim_matches('"').to_string());
                } else if let Some(v) = line.strip_prefix("title:") {
                    let raw_val = v.trim();
                    title = serde_json::from_str::<String>(raw_val)
                        .unwrap_or_else(|_| raw_val.trim_matches('"').replace("\\\"", "\""));
                } else if let Some(v) = line.strip_prefix("folder:") {
                    let raw_val = v.trim();
                    folder = serde_json::from_str::<String>(raw_val)
                        .unwrap_or_else(|_| raw_val.trim_matches('"').to_string());
                } else if let Some(v) = line.strip_prefix("updated_at:") {
                    let raw_val = v.trim();
                    updated_at = serde_json::from_str::<String>(raw_val)
                        .unwrap_or_else(|_| raw_val.trim_matches('"').to_string());
                } else if let Some(v) = line.strip_prefix("tags:") {
                    let raw_val = v.trim();
                    if let Ok(parsed_tags) = serde_json::from_str::<Vec<String>>(raw_val) {
                        tags = parsed_tags.into_iter().filter(|s| !s.is_empty()).collect();
                    } else {
                        let clean = raw_val.trim_start_matches('[').trim_end_matches(']');
                        tags = clean
                            .split(',')
                            .map(|s| s.trim().trim_matches('"').trim_matches('\'').to_string())
                            .filter(|s| !s.is_empty())
                            .collect();
                    }
                }
            }
        }
    }

    let plain_snippet: String = body
        .replace('<', " <")
        .split('>')
        .filter_map(|chunk| chunk.split('<').next())
        .collect::<Vec<_>>()
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(100)
        .collect();

    NoteItem {
        id,
        title,
        snippet: if plain_snippet.is_empty() {
            "No additional text".to_string()
        } else {
            plain_snippet
        },
        folder,
        tags,
        content_html: body,
        updated_at,
        webdav_path: fallback_path.to_string(),
    }
}

#[tauri::command]
async fn connect_webdav(
    config: WebDavConfig,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let client = WebDavClient::new(
        &config.base_url,
        &config.username,
        &config.password,
        config.allow_insecure,
    )?;

    let mut cache = HashSet::new();
    let hidden_folder = config.root_folder.trim_matches('/');
    let hidden_name = if hidden_folder.is_empty() || hidden_folder == "zilog-notes" {
        ".zilog-notes".to_string()
    } else if !hidden_folder.starts_with('.') {
        format!(".{hidden_folder}")
    } else {
        hidden_folder.to_string()
    };

    let _ = client.list_dir("").await?;
    let target_root = hidden_name;

    client.ensure_dir(&target_root, &mut cache).await?;
    client
        .ensure_dir(&format!("{target_root}/_assets"), &mut cache)
        .await?;

    *state.client.lock().unwrap() = Some(client);
    *state.resolved_root.lock().unwrap() = target_root.clone();
    Ok(target_root)
}

#[tauri::command]
async fn load_notes_from_webdav(state: State<'_, AppState>) -> Result<Vec<NoteItem>, String> {
    let client = {
        let guard = state.client.lock().unwrap();
        guard.clone().ok_or("WebDAV not connected")?
    };
    let root = {
        let guard = state.resolved_root.lock().unwrap();
        guard.clone()
    };

    let mut loaded_notes = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();
    let mut dirs_to_scan = vec![root.clone()];

    while let Some(current_dir) = dirs_to_scan.pop() {
        let entries = match client.list_dir(&current_dir).await {
            Ok(list) => list,
            Err(_) => continue,
        };

        for entry in entries {
            if entry.is_dir {
                if entry.name != "_assets" && !entry.name.starts_with('.') {
                    dirs_to_scan.push(entry.path);
                }
            } else if entry.name.ends_with(".md") {
                if let Ok(bytes) = client.download_bytes(&entry.path).await {
                    if let Ok(text) = String::from_utf8(bytes) {
                        let folder_name = current_dir
                            .strip_prefix(&root)
                            .unwrap_or("")
                            .trim_matches('/')
                            .to_string();
                        let folder_label = if folder_name.is_empty() {
                            "Notes".to_string()
                        } else {
                            folder_name
                        };
                        let note = parse_markdown_note(&text, &entry.path, &folder_label);
                        if seen_ids.insert(note.id.clone()) {
                            loaded_notes.push(note);
                        }
                    }
                }
            }
        }
    }

    Ok(loaded_notes)
}

#[tauri::command]
async fn upload_note_asset(
    file_name: String,
    bytes: Vec<u8>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let client = {
        let guard = state.client.lock().unwrap();
        guard.clone().ok_or("WebDAV not connected")?
    };
    let root = {
        let guard = state.resolved_root.lock().unwrap();
        guard.clone()
    };

    let safe_name = format!(
        "{}-{}",
        chrono::Utc::now().format("%Y%m%d%H%M%S"),
        file_name.replace(' ', "_")
    );
    let rel_path = format!("{root}/_assets/{safe_name}");
    client.upload_bytes(bytes, &rel_path).await?;
    Ok(rel_path)
}

#[tauri::command]
async fn save_note_to_webdav(
    note: NoteItem,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let client = {
        let guard = state.client.lock().unwrap();
        guard.clone().ok_or("WebDAV not connected")?
    };
    let root = {
        let guard = state.resolved_root.lock().unwrap();
        guard.clone()
    };

    let mut cache = HashSet::new();
    let folder_clean = note.folder.trim_matches('/').replace(' ', "-");
    let target_dir = format!("{root}/{folder_clean}");

    let file_path = if !note.webdav_path.is_empty()
        && note.webdav_path.starts_with(&format!("{root}/"))
        && note.webdav_path.ends_with(".md")
    {
        if let Some(parent_dir) = note.webdav_path.rsplit_once('/').map(|(p, _)| p) {
            client.ensure_dir(parent_dir, &mut cache).await?;
        }
        note.webdav_path.clone()
    } else {
        client.ensure_dir(&target_dir, &mut cache).await?;
        format!("{target_dir}/{}.md", note.id)
    };

    let id_json = serde_json::to_string(&note.id).unwrap_or_else(|_| format!("\"{}\"", note.id));
    let title_json =
        serde_json::to_string(&note.title).unwrap_or_else(|_| format!("\"{}\"", note.title.replace('"', "\\\"")));
    let folder_json =
        serde_json::to_string(&note.folder).unwrap_or_else(|_| format!("\"{}\"", note.folder));
    let tags_json = serde_json::to_string(&note.tags).unwrap_or_else(|_| format!("{:?}", note.tags));
    let updated_json =
        serde_json::to_string(&note.updated_at).unwrap_or_else(|_| format!("\"{}\"", note.updated_at));

    let frontmatter = format!(
        "---\nid: {id_json}\ntitle: {title_json}\nfolder: {folder_json}\ntags: {tags_json}\nupdated_at: {updated_json}\n---\n\n{}",
        note.content_html
    );

    client
        .upload_bytes(frontmatter.into_bytes(), &file_path)
        .await?;
    Ok(file_path)
}

#[tauri::command]
async fn delete_note_from_webdav(
    rel_path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let client = {
        let guard = state.client.lock().unwrap();
        guard.clone().ok_or("WebDAV not connected")?
    };
    if !rel_path.is_empty() {
        client.delete_path(&rel_path).await?;
    }
    Ok(())
}

async fn upload_on_my_mac_notes_to_webdav(
    imported: &[ImportedAppleNote],
    client: &WebDavClient,
    root: &str,
) -> Result<(), String> {
    let mut dir_cache = HashSet::new();
    let mut existing_files_by_dir: std::collections::HashMap<String, HashSet<String>> =
        std::collections::HashMap::new();
    let mut uploaded_assets: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    let assets_dir = format!("{}/_assets", root.trim_matches('/'));
    let media_re = regex::Regex::new(r#"zilog-media://localhost/apple/([^"'\s>]+)"#)
        .map_err(|e| e.to_string())?;

    for item in imported.iter().filter(|n| n.account_type == "On My Mac") {
        let folder_slug = format!("On-My-Mac/{}", item.folder.replace(' ', "-"));
        let target_dir = format!("{root}/{folder_slug}");
        client.ensure_dir(&target_dir, &mut dir_cache).await?;

        if !existing_files_by_dir.contains_key(&target_dir) {
            let existing_names: HashSet<String> = match client.list_dir(&target_dir).await {
                Ok(entries) => entries
                    .into_iter()
                    .filter(|e| !e.is_dir && e.name.ends_with(".md"))
                    .map(|e| e.name)
                    .collect(),
                Err(_) => HashSet::new(),
            };
            existing_files_by_dir.insert(target_dir.clone(), existing_names);
        }

        let safe_slug: String = item
            .title
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect();
        let file_stem = if safe_slug.trim_matches('-').is_empty() {
            uuid::Uuid::new_v4().to_string()
        } else {
            safe_slug.trim_matches('-').chars().take(60).collect()
        };

        let file_name = format!("{file_stem}.md");
        if existing_files_by_dir
            .get(&target_dir)
            .is_some_and(|names| names.contains(&file_name))
        {
            // Already migrated/present on WebDAV: skip reading attachments from disk and re-uploading
            continue;
        }

        let mut synced_html = item.body_html.clone();
        for cap in media_re.captures_iter(&item.body_html) {
            let full_src = cap[0].to_string();
            if let Some(dav_src) = uploaded_assets.get(&full_src) {
                synced_html = synced_html.replace(&full_src, dav_src);
                continue;
            }
            let decoded = urlencoding::decode(&cap[1])
                .map(|s| s.into_owned())
                .unwrap_or_default();
            let rel_path = std::path::Path::new(&decoded);
            let has_parent = rel_path
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir));
            if decoded.is_empty() || has_parent {
                continue;
            }
            if let Some(bytes) = dirs::home_dir().and_then(|home| {
                let full = home
                    .join("Library/Group Containers/group.com.apple.notes")
                    .join(rel_path);
                std::fs::read(full).ok()
            }) {
                let base_name = rel_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("image.png");
                let safe_name = format!(
                    "{}_{}",
                    uploaded_assets.len(),
                    base_name
                        .chars()
                        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
                        .collect::<String>()
                );
                if client.ensure_dir(&assets_dir, &mut dir_cache).await.is_ok() {
                    let dav_rel = format!("{assets_dir}/{safe_name}");
                    if client.upload_bytes(bytes, &dav_rel).await.is_ok() {
                        let dav_src = format!(
                            "zilog-media://localhost/webdav/{}",
                            urlencoding::encode(&dav_rel)
                        );
                        synced_html = synced_html.replace(&full_src, &dav_src);
                        uploaded_assets.insert(full_src, dav_src);
                    }
                }
            }
        }

        let payload = format!(
            "---\nid: \"{}\"\ntitle: \"{}\"\nfolder: \"{}\"\ntags: {:?}\ncreated_at: \"{}\"\nupdated_at: \"{}\"\n---\n\n{}",
            file_stem,
            item.title.replace('"', "\\\""),
            item.folder,
            item.tags,
            item.created_at,
            item.updated_at,
            synced_html
        );
        let rel_path = format!("{target_dir}/{file_stem}.md");
        if let Err(e) = client.upload_bytes(payload.into_bytes(), &rel_path).await {
            eprintln!("Failed uploading note '{}' to WebDAV: {e}", item.title);
        }
    }

    Ok(())
}

#[tauri::command]
async fn sync_from_apple_notes(
    upload_local_to_webdav: bool,
    state: State<'_, AppState>,
) -> Result<Vec<ImportedAppleNote>, String> {
    let temp_dir = std::env::temp_dir().join("zilog-notes-import");
    let imported = read_all_apple_notes(&temp_dir)?;

    if upload_local_to_webdav {
        let client_opt = {
            let guard = state.client.lock().unwrap();
            guard.clone()
        };
        let root = {
            let guard = state.resolved_root.lock().unwrap();
            guard.clone()
        };

        if let Some(client) = client_opt {
            if let Err(e) = upload_on_my_mac_notes_to_webdav(&imported, &client, &root).await {
                eprintln!("WebDAV startup sync warning: {e}");
            }
        }
    }

    Ok(imported)
}

#[tauri::command]
async fn load_apple_notes_on_startup(
    sync_on_my_mac_to_webdav: bool,
    state: State<'_, AppState>,
) -> Result<Vec<ImportedAppleNote>, String> {
    let temp_dir = std::env::temp_dir().join("zilog-notes-startup-read");
    let imported = read_all_apple_notes(&temp_dir)?;

    if sync_on_my_mac_to_webdav {
        let client_opt = {
            let guard = state.client.lock().unwrap();
            guard.clone()
        };
        let root = {
            let guard = state.resolved_root.lock().unwrap();
            guard.clone()
        };

        if let Some(client) = client_opt {
            if let Err(e) = upload_on_my_mac_notes_to_webdav(&imported, &client, &root).await {
                eprintln!("WebDAV startup sync warning: {e}");
            }
        }
    }

    Ok(imported)
}

fn mime_type_from_path(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

fn build_media_response(status: u16, content_type: &str, body: Vec<u8>) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", content_type)
        .header("Access-Control-Allow-Origin", "*")
        .header("Cache-Control", "public, max-age=3600")
        .body(body)
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ShareBlogResult {
    pub id: String,
    pub url: String,
    pub expires_at: Option<String>,
}

#[derive(Serialize)]
struct ShareBlogAssetPayload {
    name: String,
    mime_type: String,
    data_base64: String,
}

#[tauri::command]
async fn share_note_to_blog(
    base_url: String,
    username: String,
    password: String,
    allow_insecure: bool,
    title: String,
    folder: String,
    tags: Vec<String>,
    content_html: String,
    expires_in_seconds: Option<i64>,
    state: State<'_, AppState>,
) -> Result<ShareBlogResult, String> {
    use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};

    let parsed_url = reqwest::Url::parse(base_url.trim())
        .map_err(|e| format!("Invalid Zilog Cloud URL: {e}"))?;
    let origin = format!(
        "{}://{}{}",
        parsed_url.scheme(),
        parsed_url.host_str().ok_or("Missing host in URL")?,
        parsed_url
            .port()
            .map(|p| format!(":{p}"))
            .unwrap_or_default()
    );

    let mut rewritten_html = content_html.clone();
    let mut assets: Vec<ShareBlogAssetPayload> = Vec::new();
    let mut seen_srcs = std::collections::HashSet::new();

    let media_re = regex::Regex::new(r#"zilog-media://localhost/(apple|webdav)/([^"'\s>]+)"#)
        .map_err(|e| e.to_string())?;

    let (client_opt, resolved_root) = {
        let c = state.client.lock().unwrap().clone();
        let r = state.resolved_root.lock().unwrap().clone();
        (c, r)
    };

    // Prefer lightweight WebDAV individual PUT uploads so POST /api/blog/share stays tiny (<10 KB)
    let temp_dav_client = if client_opt.is_some() {
        client_opt
    } else {
        WebDavClient::new(&base_url, &username, &password, allow_insecure).ok()
    };
    let mut dir_cache = std::collections::HashSet::new();
    let assets_dir = format!("{}/.zilog-notes/_assets", "");
    let _ = assets_dir;
    let target_assets_dir = format!("{}/_assets", resolved_root.trim_matches('/'));

    for cap in media_re.captures_iter(&content_html) {
        let full_src = cap[0].to_string();
        if !seen_srcs.insert(full_src.clone()) {
            continue;
        }
        let kind = &cap[1];
        let raw_rel = &cap[2];
        let decoded = urlencoding::decode(raw_rel)
            .map(|s| s.into_owned())
            .unwrap_or_default();

        if kind == "webdav" {
            // Already on the server inside Documents/ — just reference via __DAV_ASSET__/!
            let clean_rel = decoded.trim_start_matches('/');
            rewritten_html = rewritten_html.replace(&full_src, &format!("__DAV_ASSET__/{clean_rel}"));
            continue;
        }

        if kind == "apple" {
            let rel_path = std::path::Path::new(&decoded);
            let has_parent = rel_path
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir));
            if !decoded.is_empty() && !has_parent {
                if let Some(bytes) = dirs::home_dir().and_then(|home| {
                    let full = home
                        .join("Library/Group Containers/group.com.apple.notes")
                        .join(rel_path);
                    std::fs::read(full).ok()
                }) {
                    let base_name = rel_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("image.png");
                    let safe_name = format!(
                        "{}_{}",
                        seen_srcs.len(),
                        base_name
                            .chars()
                            .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
                            .collect::<String>()
                    );

                    // Upload single image file via WebDAV PUT (lightweight, no 413 JSON limit)
                    let mut uploaded_via_dav = false;
                    if let Some(ref dav) = temp_dav_client {
                        if dav.ensure_dir(&target_assets_dir, &mut dir_cache).await.is_ok() {
                            let dav_rel = format!("{target_assets_dir}/{safe_name}");
                            if dav.upload_bytes(bytes.clone(), &dav_rel).await.is_ok() {
                                rewritten_html = rewritten_html
                                    .replace(&full_src, &format!("__DAV_ASSET__/{dav_rel}"));
                                uploaded_via_dav = true;
                            }
                        }
                    }

                    if !uploaded_via_dav {
                        let mime = mime_type_from_path(&decoded).to_string();
                        let b64 = BASE64.encode(&bytes);
                        rewritten_html = rewritten_html
                            .replace(&full_src, &format!("__BLOG_ASSET__/{safe_name}"));
                        assets.push(ShareBlogAssetPayload {
                            name: safe_name,
                            mime_type: mime,
                            data_base64: b64,
                        });
                    }
                }
            }
        }
    }

    let http = reqwest::Client::builder()
        .danger_accept_invalid_certs(allow_insecure)
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let payload = serde_json::json!({
        "title": title,
        "folder": folder,
        "tags": tags,
        "content_html": rewritten_html,
        "expires_in_seconds": expires_in_seconds,
        "assets": assets,
    });

    let body_json = serde_json::to_string(&payload)
        .map_err(|e| format!("Failed serializing payload: {e}"))?;

    let share_endpoint = format!("{origin}/api/blog/share");
    let resp = http
        .post(&share_endpoint)
        .basic_auth(username.trim(), Some(&password))
        .header("Content-Type", "application/json")
        .body(body_json)
        .send()
        .await
        .map_err(|e| format!("Failed connecting to Zilog Cloud: {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Share failed (HTTP {status}): {body}"));
    }

    let resp_text = resp
        .text()
        .await
        .map_err(|e| format!("Failed reading response from Zilog Cloud: {e}"))?;
    let json_resp: serde_json::Value = serde_json::from_str(&resp_text)
        .map_err(|e| format!("Invalid response from Zilog Cloud: {e}"))?;

    let id = json_resp["id"].as_str().unwrap_or_default().to_string();
    let path = json_resp["path"].as_str().unwrap_or_default().to_string();
    let expires_at = json_resp["expires_at"].as_str().map(|s| s.to_string());

    Ok(ShareBlogResult {
        id,
        url: format!("{origin}{path}"),
        expires_at,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(AppState {
            client: Mutex::new(None),
            resolved_root: Mutex::new(".zilog-notes".to_string()),
        })
        .register_asynchronous_uri_scheme_protocol("zilog-media", |ctx, request, responder| {
            let uri_path = request.uri().path().to_string();
            let app_handle = ctx.app_handle().clone();

            tauri::async_runtime::spawn(async move {
                if let Some(raw_rel) = uri_path.strip_prefix("/apple/") {
                    let decoded = urlencoding::decode(raw_rel)
                        .map(|s| s.into_owned())
                        .unwrap_or_default();
                    let rel_path = std::path::Path::new(&decoded);
                    let has_parent_ref = rel_path
                        .components()
                        .any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir));

                    if decoded.is_empty() || has_parent_ref {
                        responder.respond(build_media_response(400, "text/plain", b"Invalid path".to_vec()));
                        return;
                    }

                    if let Some(home) = dirs::home_dir() {
                        let full_path = home
                            .join("Library/Group Containers/group.com.apple.notes")
                            .join(rel_path);
                        match std::fs::read(&full_path) {
                            Ok(bytes) => {
                                let mime = mime_type_from_path(&decoded);
                                responder.respond(build_media_response(200, mime, bytes));
                                return;
                            }
                            Err(_) => {
                                responder.respond(build_media_response(404, "text/plain", b"Not found".to_vec()));
                                return;
                            }
                        }
                    }
                    responder.respond(build_media_response(404, "text/plain", b"Not found".to_vec()));
                } else if let Some(raw_rel) = uri_path.strip_prefix("/webdav/") {
                    let decoded = urlencoding::decode(raw_rel)
                        .map(|s| s.into_owned())
                        .unwrap_or_default();
                    let client_opt = {
                        let state = app_handle.state::<AppState>();
                        let guard = state.client.lock().unwrap();
                        guard.clone()
                    };
                    if let Some(client) = client_opt {
                        match client.download_bytes(&decoded).await {
                            Ok(bytes) => {
                                let mime = mime_type_from_path(&decoded);
                                responder.respond(build_media_response(200, mime, bytes));
                                return;
                            }
                            Err(_) => {
                                responder.respond(build_media_response(404, "text/plain", b"Not found".to_vec()));
                                return;
                            }
                        }
                    }
                    responder.respond(build_media_response(503, "text/plain", b"WebDAV not connected".to_vec()));
                } else {
                    responder.respond(build_media_response(404, "text/plain", b"Unknown media route".to_vec()));
                }
            });
        })
        .invoke_handler(tauri::generate_handler![
            connect_webdav,
            load_notes_from_webdav,
            upload_note_asset,
            save_note_to_webdav,
            delete_note_from_webdav,
            sync_from_apple_notes,
            load_apple_notes_on_startup,
            share_note_to_blog
        ])
        .run(tauri::generate_context!())
        .expect("error while running Zilog-Notes");
}