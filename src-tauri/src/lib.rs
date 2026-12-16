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
                    id = v.trim().trim_matches('"').to_string();
                } else if let Some(v) = line.strip_prefix("title:") {
                    title = v.trim().trim_matches('"').replace("\\\"", "\"");
                } else if let Some(v) = line.strip_prefix("folder:") {
                    folder = v.trim().trim_matches('"').to_string();
                } else if let Some(v) = line.strip_prefix("updated_at:") {
                    updated_at = v.trim().trim_matches('"').to_string();
                } else if let Some(v) = line.strip_prefix("tags:") {
                    let clean = v.trim().trim_start_matches('[').trim_end_matches(']');
                    tags = clean
                        .split(',')
                        .map(|s| s.trim().trim_matches('"').trim_matches('\'').to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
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
                        loaded_notes.push(parse_markdown_note(&text, &entry.path, &folder_label));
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
    client.ensure_dir(&target_dir, &mut cache).await?;

    let frontmatter = format!(
        "---\nid: \"{}\"\ntitle: \"{}\"\nfolder: \"{}\"\ntags: {:?}\nupdated_at: \"{}\"\n---\n\n{}",
        note.id,
        note.title.replace('"', "\\\""),
        note.folder,
        note.tags,
        note.updated_at,
        note.content_html
    );

    let file_path = format!("{target_dir}/{}.md", note.id);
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

    for item in imported.iter().filter(|n| n.account_type == "On My Mac") {
        let folder_slug = format!("On-My-Mac/{}", item.folder.replace(' ', "-"));
        let target_dir = format!("{root}/{folder_slug}");
        client.ensure_dir(&target_dir, &mut dir_cache).await?;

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

        let payload = format!(
            "---\nid: \"{}\"\ntitle: \"{}\"\nfolder: \"{}\"\ntags: {:?}\ncreated_at: \"{}\"\nupdated_at: \"{}\"\n---\n\n{}",
            file_stem,
            item.title.replace('"', "\\\""),
            item.folder,
            item.tags,
            item.created_at,
            item.updated_at,
            item.body_html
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
            load_apple_notes_on_startup
        ])
        .run(tauri::generate_context!())
        .expect("error while running Zilog-Notes");
}