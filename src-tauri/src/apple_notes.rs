use flate2::read::GzDecoder;
use regex::Regex;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone, Debug)]
pub struct ImportedAppleNote {
    pub title: String,
    pub snippet: String,
    pub folder: String,
    pub account_type: String,
    pub body_html: String,
    pub tags: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
    pub attachments: Vec<PathBuf>,
}

fn apple_notes_base_dir() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or("Could not locate home directory")?;
    let base = home.join("Library/Group Containers/group.com.apple.notes");
    if !base.exists() {
        return Err(format!("Apple Notes directory not found at {}", base.display()));
    }
    Ok(base)
}

fn read_varint(buf: &[u8]) -> (u64, usize) {
    let mut val = 0u64;
    let mut shift = 0;
    for (i, &b) in buf.iter().enumerate().take(10) {
        val |= ((b & 0x7F) as u64) << shift;
        if b & 0x80 == 0 {
            return (val, i + 1);
        }
        shift += 7;
    }
    (val, 1)
}

#[derive(Clone, Debug)]
struct AttachmentRun {
    start_u16: usize,
    end_u16: usize,
    uuid: String,
    type_uti: String,
}

struct ParsedProtobufNote {
    plain_text: String,
    mono_ranges: Vec<(usize, usize)>,
    attachment_runs: Vec<AttachmentRun>,
    ordered_attachment_uuids: Vec<String>,
}

fn is_uuid_string(s: &str) -> bool {
    if s.len() != 36 || !s.is_ascii() {
        return false;
    }
    let bytes = s.as_bytes();
    bytes[8] == b'-'
        && bytes[13] == b'-'
        && bytes[18] == b'-'
        && bytes[23] == b'-'
        && s.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

fn skip_protobuf_field(buf: &[u8], idx: usize, wire_type: u64) -> Option<usize> {
    match wire_type {
        0 => {
            let (_, step) = read_varint(&buf[idx..]);
            Some(idx + step)
        }
        1 => (idx + 8 <= buf.len()).then_some(idx + 8),
        2 => {
            let (len, step) = read_varint(&buf[idx..]);
            let end = idx + step + (len as usize);
            (end <= buf.len()).then_some(end)
        }
        5 => (idx + 4 <= buf.len()).then_some(idx + 4),
        _ => None,
    }
}

fn parse_paragraph_style_is_mono(sub: &[u8]) -> bool {
    let mut idx = 0usize;
    while idx < sub.len() {
        let (tag, t_step) = read_varint(&sub[idx..]);
        idx += t_step;
        let field_num = tag >> 3;
        let wire_type = tag & 0x07;
        if field_num == 1 && wire_type == 0 {
            let (style_type, v_step) = read_varint(&sub[idx..]);
            idx += v_step;
            if style_type == 4 {
                return true;
            }
        } else {
            match skip_protobuf_field(sub, idx, wire_type) {
                Some(next) => idx = next,
                None => break,
            }
        }
    }
    false
}

fn parse_attachment_info(sub: &[u8]) -> Option<(String, String)> {
    let mut idx = 0usize;
    let mut uuid: Option<String> = None;
    let mut type_uti = String::new();

    while idx < sub.len() {
        let (tag, t_step) = read_varint(&sub[idx..]);
        idx += t_step;
        let field_num = tag >> 3;
        let wire_type = tag & 0x07;
        if wire_type == 2 {
            let (len, v_step) = read_varint(&sub[idx..]);
            let start = idx + v_step;
            let end = start.saturating_add(len as usize);
            if end > sub.len() {
                break;
            }
            if field_num == 1 {
                if let Ok(s) = std::str::from_utf8(&sub[start..end]) {
                    if is_uuid_string(s) {
                        uuid = Some(s.to_uppercase());
                    }
                }
            } else if field_num == 2 {
                if let Ok(s) = std::str::from_utf8(&sub[start..end]) {
                    type_uti = s.to_string();
                }
            }
            idx = end;
        } else {
            match skip_protobuf_field(sub, idx, wire_type) {
                Some(next) => idx = next,
                None => break,
            }
        }
    }

    uuid.map(|u| (u, type_uti))
}

fn parse_attribute_run(
    run_slice: &[u8],
    char_cursor: &mut usize,
    mono_ranges: &mut Vec<(usize, usize)>,
    attachment_runs: &mut Vec<AttachmentRun>,
    ordered_attachment_uuids: &mut Vec<String>,
) {
    let mut r_idx = 0usize;
    let mut length_chars = 0usize;
    let mut is_monostyled = false;
    let mut attachment: Option<(String, String)> = None;

    while r_idx < run_slice.len() {
        let (tag, t_step) = read_varint(&run_slice[r_idx..]);
        r_idx += t_step;
        let field_num = tag >> 3;
        let wire_type = tag & 0x07;

        match (field_num, wire_type) {
            (1, 0) => {
                let (l, step) = read_varint(&run_slice[r_idx..]);
                length_chars = l as usize;
                r_idx += step;
            }
            (2, 2) => {
                let (sub_len, step) = read_varint(&run_slice[r_idx..]);
                let sub_start = r_idx + step;
                let sub_end = sub_start.saturating_add(sub_len as usize);
                if sub_end > run_slice.len() {
                    break;
                }
                if parse_paragraph_style_is_mono(&run_slice[sub_start..sub_end]) {
                    is_monostyled = true;
                }
                r_idx = sub_end;
            }
            (12, 2) => {
                let (sub_len, step) = read_varint(&run_slice[r_idx..]);
                let sub_start = r_idx + step;
                let sub_end = sub_start.saturating_add(sub_len as usize);
                if sub_end > run_slice.len() {
                    break;
                }
                if let Some((uuid, uti)) = parse_attachment_info(&run_slice[sub_start..sub_end]) {
                    attachment = Some((uuid, uti));
                }
                r_idx = sub_end;
            }
            _ => match skip_protobuf_field(run_slice, r_idx, wire_type) {
                Some(next) => r_idx = next,
                None => break,
            },
        }
    }

    if length_chars > 0 {
        let start_u16 = *char_cursor;
        let end_u16 = start_u16 + length_chars;
        if is_monostyled {
            mono_ranges.push((start_u16, end_u16));
        }
        if let Some((uuid, type_uti)) = attachment {
            ordered_attachment_uuids.push(uuid.clone());
            attachment_runs.push(AttachmentRun {
                start_u16,
                end_u16,
                uuid,
                type_uti,
            });
        }
        *char_cursor = end_u16;
    } else if let Some((uuid, _)) = attachment {
        ordered_attachment_uuids.push(uuid);
    }
}

fn extract_note_slice(raw: &[u8]) -> Option<&[u8]> {
    let mut idx = 0usize;
    while idx < raw.len() {
        let (tag, t_step) = read_varint(&raw[idx..]);
        idx += t_step;
        let field_num = tag >> 3;
        let wire_type = tag & 0x07;
        if field_num == 2 && wire_type == 2 {
            let (doc_len, d_step) = read_varint(&raw[idx..]);
            let doc_start = idx + d_step;
            let doc_end = doc_start.saturating_add(doc_len as usize);
            if doc_end > raw.len() {
                return None;
            }
            let doc = &raw[doc_start..doc_end];
            let mut d_idx = 0usize;
            while d_idx < doc.len() {
                let (d_tag, dt_step) = read_varint(&doc[d_idx..]);
                d_idx += dt_step;
                let d_field = d_tag >> 3;
                let d_wire = d_tag & 0x07;
                if d_field == 3 && d_wire == 2 {
                    let (note_len, n_step) = read_varint(&doc[d_idx..]);
                    let note_start = d_idx + n_step;
                    let note_end = note_start.saturating_add(note_len as usize);
                    if note_end <= doc.len() {
                        return Some(&doc[note_start..note_end]);
                    }
                    return None;
                }
                match skip_protobuf_field(doc, d_idx, d_wire) {
                    Some(next) => d_idx = next,
                    None => break,
                }
            }
            return None;
        }
        match skip_protobuf_field(raw, idx, wire_type) {
            Some(next) => idx = next,
            None => break,
        }
    }
    None
}

fn parse_apple_protobuf_raw(raw: &[u8]) -> Result<ParsedProtobufNote, String> {
    let mut mono_ranges: Vec<(usize, usize)> = Vec::new();
    let mut attachment_runs: Vec<AttachmentRun> = Vec::new();
    let mut ordered_attachment_uuids: Vec<String> = Vec::new();
    let mut char_cursor = 0usize;

    // 1. Coba decode terstruktur: NoteStoreProto -> Document -> Note
    if let Some(note_slice) = extract_note_slice(raw) {
        let mut plain_text: Option<String> = None;
        let mut n_idx = 0usize;
        while n_idx < note_slice.len() {
            let (tag, t_step) = read_varint(&note_slice[n_idx..]);
            n_idx += t_step;
            let field_num = tag >> 3;
            let wire_type = tag & 0x07;

            if field_num == 2 && wire_type == 2 {
                let (len, v_step) = read_varint(&note_slice[n_idx..]);
                let start = n_idx + v_step;
                let end = start.saturating_add(len as usize);
                if end <= note_slice.len() {
                    if let Ok(s) = std::str::from_utf8(&note_slice[start..end]) {
                        plain_text = Some(s.to_string());
                    }
                }
                n_idx = end.min(note_slice.len());
            } else if field_num == 5 && wire_type == 2 {
                let (run_len, v_step) = read_varint(&note_slice[n_idx..]);
                let run_start = n_idx + v_step;
                let run_end = run_start.saturating_add(run_len as usize);
                if run_end > note_slice.len() {
                    break;
                }
                parse_attribute_run(
                    &note_slice[run_start..run_end],
                    &mut char_cursor,
                    &mut mono_ranges,
                    &mut attachment_runs,
                    &mut ordered_attachment_uuids,
                );
                n_idx = run_end;
            } else {
                match skip_protobuf_field(note_slice, n_idx, wire_type) {
                    Some(next) => n_idx = next,
                    None => break,
                }
            }
        }

        if let Some(text) = plain_text {
            return Ok(ParsedProtobufNote {
                plain_text: text,
                mono_ranges,
                attachment_runs,
                ordered_attachment_uuids,
            });
        }
    }

    // 2. Fallback heuristic scan bila struktur luar berbeda
    let mut idx = 0;
    let mut best_text = String::new();
    let mut text_end_offset = 0;

    while idx < raw.len() {
        if raw[idx] == 0x12 && idx + 1 < raw.len() {
            let (len, bytes_read) = read_varint(&raw[idx + 1..]);
            let start = idx + 1 + bytes_read;
            let end = start.saturating_add(len as usize);
            if end <= raw.len() && len > 2 {
                if let Ok(candidate) = std::str::from_utf8(&raw[start..end]) {
                    let printable_ratio = candidate
                        .chars()
                        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t' || *c == '\u{FFFC}')
                        .count() as f32
                        / candidate.chars().count().max(1) as f32;

                    if printable_ratio > 0.85 && candidate.len() > best_text.len() {
                        best_text = candidate.to_string();
                        text_end_offset = end;
                    }
                }
            }
        }
        idx += 1;
    }

    mono_ranges.clear();
    attachment_runs.clear();
    ordered_attachment_uuids.clear();
    char_cursor = 0;
    let mut pos = text_end_offset;

    while pos + 2 < raw.len() {
        if raw[pos] == 0x2a {
            let (run_len, v_len) = read_varint(&raw[pos + 1..]);
            let run_start = pos + 1 + v_len;
            let run_end = run_start.saturating_add(run_len as usize);
            if run_end <= raw.len() {
                parse_attribute_run(
                    &raw[run_start..run_end],
                    &mut char_cursor,
                    &mut mono_ranges,
                    &mut attachment_runs,
                    &mut ordered_attachment_uuids,
                );
                pos = run_end;
                continue;
            }
        }
        pos += 1;
    }

    Ok(ParsedProtobufNote {
        plain_text: best_text,
        mono_ranges,
        attachment_runs,
        ordered_attachment_uuids,
    })
}

fn parse_apple_protobuf(gzip_bytes: &[u8]) -> Result<ParsedProtobufNote, String> {
    let mut decoder = GzDecoder::new(gzip_bytes);
    let mut raw = Vec::new();
    decoder
        .read_to_end(&mut raw)
        .map_err(|e| format!("Failed to decompress ZDATA gzip: {e}"))?;

    parse_apple_protobuf_raw(&raw)
}

fn is_likely_terminal_line(line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() {
        return false;
    }
    let cli_prefixes = [
        "sudo ", "kubectl ", "oc ", "hdfs ", "yarn ", "spark-submit", "beeline",
        "impala-shell", "kinit ", "ssh ", "scp ", "rsync ", "curl ", "wget ",
        "git ", "docker ", "podman ", "systemctl ", "journalctl ", "diskutil ",
        "dd ", "gunzip ", "tar ", "chmod ", "chown ", "export ", "cat ", "grep ",
        "awk ", "sed ", "vi ", "vim ", "nano ", "apt ", "apt-get ", "yum ", "dnf ",
        "tsm ", "gdebi ", "$ ", "# ", "./", "/",
    ];
    if cli_prefixes.iter().any(|p| t.starts_with(p)) {
        return true;
    }
    t.split_whitespace()
        .next()
        .map(|tok| tok.split('.').count() == 4 && tok.chars().all(|c| c.is_ascii_digit() || c == '.'))
        .unwrap_or(false)
}

fn render_attachment_html(base_dir: &Path, file_path: &Path, display_name: &str) -> Option<String> {
    let ext = file_path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    let is_image = matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic"
    );

    if is_image {
        if let Ok(rel) = file_path.strip_prefix(base_dir) {
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            let encoded_rel = urlencoding::encode(&rel_str);
            let safe_alt = display_name.replace('"', "&quot;");
            return Some(format!(
                r#"<p><img src="zilog-media://localhost/apple/{encoded_rel}" alt="{safe_alt}" width="100%" data-align="left" /></p>"#
            ));
        }
    }

    let safe_name = display_name
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let file_url = format!("file://{}", file_path.display());
    Some(format!(
        r#"<p><a href="{file_url}" target="_blank">📎 {safe_name}</a></p>"#
    ))
}

fn resolve_best_media_file(
    att_uuid: &str,
    att_to_media_uuids: &HashMap<String, Vec<String>>,
    media_index: &HashMap<String, Vec<PathBuf>>,
) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let upper_att = att_uuid.to_uppercase();

    if let Some(media_uuids) = att_to_media_uuids.get(&upper_att) {
        for mu in media_uuids {
            if let Some(files) = media_index.get(&mu.to_uppercase()) {
                candidates.extend(files.clone());
            }
        }
    }
    if let Some(files) = media_index.get(&upper_att) {
        candidates.extend(files.clone());
    }

    candidates.sort_by_key(|p| {
        let s = p.to_string_lossy();
        let dir_rank = if s.contains("/Media/") {
            0
        } else if s.contains("/FallbackImages/") {
            1
        } else if s.contains("/Previews/") {
            2
        } else {
            3
        };
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        let ext_rank = match ext.as_str() {
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" => 0,
            "" => 2,
            _ => 1,
        };
        (dir_rank, ext_rank)
    });

    candidates.into_iter().next()
}

fn build_html_with_exact_attachments(
    base_dir: &Path,
    parsed: &ParsedProtobufNote,
    att_to_media_uuids: &HashMap<String, Vec<String>>,
    media_index: &HashMap<String, Vec<PathBuf>>,
) -> (String, Vec<PathBuf>) {
    let mut html_parts: Vec<String> = Vec::new();
    let mut code_buffer: Vec<String> = Vec::new();
    let mut resolved_paths: Vec<PathBuf> = Vec::new();
    let mut utf16_offset = 0usize;
    let mut fallback_uuid_cursor = 0usize;

    let flush_code = |buf: &mut Vec<String>, out: &mut Vec<String>| {
        if !buf.is_empty() {
            let joined = buf
                .join("\n")
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;");
            out.push(format!("<pre><code>{joined}</code></pre>"));
            buf.clear();
        }
    };

    for (line_idx, raw_line) in parsed.plain_text.split('\n').enumerate() {
        let line_u16_len = raw_line.encode_utf16().count();
        let line_start = utf16_offset;
        let line_end = utf16_offset + line_u16_len;
        utf16_offset = line_end + 1;

        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);

        if line_idx == 0 {
            continue;
        }

        if line.contains('\u{FFFC}') {
            flush_code(&mut code_buffer, &mut html_parts);

            let mut seg_u16_cursor = line_start;
            let segments: Vec<&str> = line.split('\u{FFFC}').collect();
            for (seg_idx, segment) in segments.iter().enumerate() {
                let seg_u16_len = segment.encode_utf16().count();
                let obj_u16_pos = seg_u16_cursor + seg_u16_len;
                seg_u16_cursor = obj_u16_pos + 1;

                if !segment.trim().is_empty() {
                    let escaped = segment
                        .replace('&', "&amp;")
                        .replace('<', "&lt;")
                        .replace('>', "&gt;");
                    html_parts.push(format!("<p>{escaped}</p>"));
                }

                // Setiap pemisah antar segmen merepresentasikan 1 marker '\u{FFFC}'
                if seg_idx + 1 < segments.len() {
                    let matched_run = parsed
                        .attachment_runs
                        .iter()
                        .find(|r| obj_u16_pos >= r.start_u16 && obj_u16_pos < r.end_u16);

                    let att_uuid_opt: Option<&str> = if let Some(run) = matched_run {
                        if run.type_uti.starts_with("com.apple.notes.inlinetextattachment") {
                            None
                        } else {
                            Some(run.uuid.as_str())
                        }
                    } else if parsed.attachment_runs.is_empty()
                        && fallback_uuid_cursor < parsed.ordered_attachment_uuids.len()
                    {
                        let u = parsed.ordered_attachment_uuids[fallback_uuid_cursor].as_str();
                        fallback_uuid_cursor += 1;
                        Some(u)
                    } else {
                        None
                    };

                    if let Some(att_uuid) = att_uuid_opt {
                        if let Some(file_path) =
                            resolve_best_media_file(att_uuid, att_to_media_uuids, media_index)
                        {
                            let label = file_path
                                .file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or(att_uuid)
                                .to_string();
                            if let Some(att_html) = render_attachment_html(base_dir, &file_path, &label) {
                                html_parts.push(att_html);
                            }
                            resolved_paths.push(file_path);
                        }
                    }
                }
            }
            continue;
        }

        if line.trim().is_empty() {
            flush_code(&mut code_buffer, &mut html_parts);
            html_parts.push("<p></p>".to_string());
            continue;
        }

        let in_protobuf_mono = parsed
            .mono_ranges
            .iter()
            .any(|&(s, e)| line_start < e && line_end > s && (e - s) > 1);

        let is_mono = in_protobuf_mono || is_likely_terminal_line(line);

        if is_mono {
            code_buffer.push(line.to_string());
        } else {
            flush_code(&mut code_buffer, &mut html_parts);
            let escaped = line
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;");
            html_parts.push(format!("<p>{escaped}</p>"));
        }
    }

    flush_code(&mut code_buffer, &mut html_parts);
    (html_parts.join("\n"), resolved_paths)
}

fn index_apple_notes_media(base_dir: &Path) -> HashMap<String, Vec<PathBuf>> {
    let mut index: HashMap<String, Vec<PathBuf>> = HashMap::new();
    let uuid_re =
        Regex::new(r"[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}")
            .unwrap();
    let mut dirs_to_walk = vec![base_dir.to_path_buf()];

    while let Some(dir) = dirs_to_walk.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name != "tmp" && !name.starts_with('.') {
                    dirs_to_walk.push(path);
                }
            } else if path.is_file() {
                let file_name = entry.file_name().to_string_lossy().to_string();
                if file_name.starts_with('.') {
                    continue;
                }
                let ext = path
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_lowercase();
                if matches!(ext.as_str(), "sqlite" | "sqlite-wal" | "sqlite-shm" | "plist" | "db") {
                    continue;
                }

                if let Ok(rel) = path.strip_prefix(base_dir) {
                    let rel_str = rel.to_string_lossy();
                    for cap in uuid_re.find_iter(&rel_str) {
                        let upper = cap.as_str().to_uppercase();
                        let list = index.entry(upper).or_default();
                        if !list.contains(&path) {
                            list.push(path.clone());
                        }
                    }
                }
            }
        }
    }

    index
}

fn is_valid_note_tag(tag: &str) -> bool {
    if tag.len() < 2 || tag.len() > 32 {
        return false;
    }
    if tag.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    if (tag.len() == 3 || tag.len() == 6 || tag.len() == 8)
        && tag.chars().all(|c| c.is_ascii_hexdigit())
    {
        return false;
    }
    tag.chars().any(|c| c.is_ascii_alphabetic())
}

fn coredata_to_iso(ts: f64) -> String {
    if ts <= 0.0 {
        return chrono::Utc::now().to_rfc3339();
    }
    let unix_ts = (ts + 978_307_200.0) as i64;
    chrono::DateTime::from_timestamp(unix_ts, 0)
        .map(|dt| dt.to_rfc3339())
        .unwrap_or_else(|| chrono::Utc::now().to_rfc3339())
}

fn get_table_columns(conn: &Connection, table: &str) -> HashSet<String> {
    let mut cols = HashSet::new();
    if let Ok(mut stmt) = conn.prepare(&format!("PRAGMA table_info({table})")) {
        if let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1)) {
            for col in rows.flatten() {
                cols.insert(col.to_uppercase());
            }
        }
    }
    cols
}

fn pick_col<'a>(cols: &HashSet<String>, candidates: &[&'a str]) -> Option<&'a str> {
    candidates.iter().find(|c| cols.contains(**c)).copied()
}

fn add_mapping(map: &mut HashMap<String, Vec<String>>, att_id: String, med_id: String) {
    let up_att = att_id.to_uppercase();
    let up_med = med_id.to_uppercase();
    let list = map.entry(up_att).or_default();
    if !list.contains(&up_med) {
        list.push(up_med);
    }
}

pub fn read_all_apple_notes(temp_copy_dir: &Path) -> Result<Vec<ImportedAppleNote>, String> {
    let base_dir = apple_notes_base_dir()?;
    let src_db = base_dir.join("NoteStore.sqlite");

    if !src_db.exists() {
        return Err("NoteStore.sqlite not found.".into());
    }

    fs::create_dir_all(temp_copy_dir).map_err(|e| format!("Failed creating temp dir: {e}"))?;
    let snapshot_db = temp_copy_dir.join("NoteStore_snapshot.sqlite");

    fs::copy(&src_db, &snapshot_db).map_err(|e| {
        format!("Permission denied reading NoteStore.sqlite ({e}). Grant Full Disk Access in System Settings -> Privacy & Security -> Full Disk Access.")
    })?;
    let _ = fs::copy(
        base_dir.join("NoteStore.sqlite-wal"),
        temp_copy_dir.join("NoteStore_snapshot.sqlite-wal"),
    );
    let _ = fs::copy(
        base_dir.join("NoteStore.sqlite-shm"),
        temp_copy_dir.join("NoteStore_snapshot.sqlite-shm"),
    );

    let conn = Connection::open_with_flags(
        &snapshot_db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("SQLite open failed: {e}"))?;

    let cols = get_table_columns(&conn, "ZICCLOUDSYNCINGOBJECT");
    let media_index = index_apple_notes_media(&base_dir);

    let mut att_to_media_uuids: HashMap<String, Vec<String>> = HashMap::new();

    if cols.contains("ZIDENTIFIER") {
        // 1. Forward FK: attachment.ZMEDIA* -> media.Z_PK
        let mut media_cols: Vec<String> = cols
            .iter()
            .filter(|c| {
                *c == "ZMEDIA"
                    || (c.starts_with("ZMEDIA")
                        && c.len() > 6
                        && c[6..].chars().all(|ch| ch.is_ascii_digit()))
            })
            .cloned()
            .collect();
        media_cols.sort();

        for mcol in &media_cols {
            let map_query = format!(
                "SELECT a.ZIDENTIFIER, m.ZIDENTIFIER
                 FROM ZICCLOUDSYNCINGOBJECT a
                 JOIN ZICCLOUDSYNCINGOBJECT m ON a.{mcol} = m.Z_PK
                 WHERE a.ZIDENTIFIER IS NOT NULL AND m.ZIDENTIFIER IS NOT NULL"
            );
            if let Ok(mut stmt) = conn.prepare(&map_query) {
                if let Ok(rows) = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                }) {
                    for (att_id, med_id) in rows.flatten() {
                        add_mapping(&mut att_to_media_uuids, att_id, med_id);
                    }
                }
            }
        }

        // 2. Inverse FK: media.ZATTACHMENT* -> attachment.Z_PK
        let mut att_fk_cols: Vec<String> = cols
            .iter()
            .filter(|c| {
                *c == "ZATTACHMENT"
                    || (c.starts_with("ZATTACHMENT")
                        && c.len() > 11
                        && c[11..].chars().all(|ch| ch.is_ascii_digit()))
            })
            .cloned()
            .collect();
        att_fk_cols.sort();

        for acol in &att_fk_cols {
            let inv_query = format!(
                "SELECT a.ZIDENTIFIER, m.ZIDENTIFIER
                 FROM ZICCLOUDSYNCINGOBJECT m
                 JOIN ZICCLOUDSYNCINGOBJECT a ON m.{acol} = a.Z_PK
                 WHERE a.ZIDENTIFIER IS NOT NULL AND m.ZIDENTIFIER IS NOT NULL"
            );
            if let Ok(mut stmt) = conn.prepare(&inv_query) {
                if let Ok(rows) = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                }) {
                    for (att_id, med_id) in rows.flatten() {
                        add_mapping(&mut att_to_media_uuids, att_id, med_id);
                    }
                }
            }
        }

        // 3. Parent-Child Attachment FK: child.ZPARENTATTACHMENT* -> parent.Z_PK
        let parent_cols: Vec<String> = cols
            .iter()
            .filter(|c| *c == "ZPARENTATTACHMENT" || c.starts_with("ZPARENTATTACHMENT"))
            .cloned()
            .collect();

        for pcol in &parent_cols {
            let pc_query = format!(
                "SELECT p.ZIDENTIFIER, c.ZIDENTIFIER
                 FROM ZICCLOUDSYNCINGOBJECT c
                 JOIN ZICCLOUDSYNCINGOBJECT p ON c.{pcol} = p.Z_PK
                 WHERE p.ZIDENTIFIER IS NOT NULL AND c.ZIDENTIFIER IS NOT NULL"
            );
            if let Ok(mut stmt) = conn.prepare(&pc_query) {
                if let Ok(rows) = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                }) {
                    for (parent_id, child_id) in rows.flatten() {
                        let child_meds = att_to_media_uuids
                            .get(&child_id.to_uppercase())
                            .cloned()
                            .unwrap_or_default();
                        for cm in child_meds {
                            add_mapping(&mut att_to_media_uuids, parent_id.clone(), cm);
                        }
                        add_mapping(&mut att_to_media_uuids, parent_id, child_id);
                    }
                }
            }
        }
    }

    let title_col = pick_col(&cols, &["ZTITLE1", "ZTITLE"]).unwrap_or("ZTITLE1");
    let folder_title_col = pick_col(&cols, &["ZTITLE2", "ZTITLE1", "ZTITLE"]).unwrap_or("ZTITLE2");
    let snippet_col = pick_col(&cols, &["ZSNIPPET"])
        .map(|c| format!("n.{c}"))
        .unwrap_or_else(|| "NULL".to_string());
    let created_col = pick_col(&cols, &["ZCREATIONDATE3", "ZCREATIONDATE2", "ZCREATIONDATE1", "ZCREATIONDATE"])
        .map(|c| format!("n.{c}"))
        .unwrap_or_else(|| "0.0".to_string());
    let modified_col = pick_col(&cols, &["ZMODIFICATIONDATE1", "ZMODIFICATIONDATE"])
        .map(|c| format!("n.{c}"))
        .unwrap_or_else(|| "0.0".to_string());

    let acc_col = pick_col(&cols, &["ZACCOUNT4", "ZACCOUNT3", "ZACCOUNT2", "ZACCOUNT7", "ZACCOUNT"]);
    let acc_join_expr = match acc_col {
        Some(c) => format!("COALESCE(n.{c}, f.{c})"),
        None => "NULL".to_string(),
    };

    let acc_type_expr = if cols.contains("ZACCOUNTTYPE") {
        "COALESCE(acc.ZACCOUNTTYPE, 3)"
    } else {
        "3"
    };

    let deleted_filter = if cols.contains("ZMARKEDFORDELETION") {
        "COALESCE(n.ZMARKEDFORDELETION, 0) != 1 AND"
    } else {
        ""
    };

    let query = format!(
        "SELECT 
            n.{title_col},
            {snippet_col},
            {created_col},
            {modified_col},
            COALESCE(f.{folder_title_col}, 'Notes') AS folder_name,
            COALESCE(acc.ZNAME, '') AS account_name,
            {acc_type_expr} AS account_type_code,
            nd.ZDATA
         FROM ZICCLOUDSYNCINGOBJECT n
         JOIN ZICNOTEDATA nd ON nd.ZNOTE = n.Z_PK
         LEFT JOIN ZICCLOUDSYNCINGOBJECT f ON n.ZFOLDER = f.Z_PK
         LEFT JOIN ZICCLOUDSYNCINGOBJECT acc ON {acc_join_expr} = acc.Z_PK
         WHERE {deleted_filter} nd.ZDATA IS NOT NULL
         ORDER BY {modified_col} DESC"
    );

    let mut stmt = conn
        .prepare(&query)
        .map_err(|e| format!("SQL Prepare Error: {e}"))?;

    let tag_regex = Regex::new(r"(?:^|\s)#([a-zA-Z0-9_-]+)").unwrap();
    let mut results = Vec::new();

    let rows = stmt
        .query_map([], |row| {
            let title: Option<String> = row.get(0)?;
            let snippet: Option<String> = row.get(1)?;
            let created: Option<f64> = row.get(2)?;
            let modified: Option<f64> = row.get(3)?;
            let folder: String = row.get(4)?;
            let account: String = row.get(5)?;
            let account_code: i64 = row.get(6)?;
            let zdata: Vec<u8> = row.get(7)?;
            Ok((title, snippet, created, modified, folder, account, account_code, zdata))
        })
        .map_err(|e| format!("Query execution failed: {e}"))?;

    for r in rows.flatten() {
        let (title_opt, snippet_opt, created_opt, modified_opt, folder, account, account_code, zdata) = r;
        let parsed = match parse_apple_protobuf(&zdata) {
            Ok(p) => p,
            Err(_) => continue,
        };

        if parsed.plain_text.trim().is_empty() && title_opt.is_none() {
            continue;
        }

        let mut lines = parsed.plain_text.lines();
        let first_line = lines.next().unwrap_or("Untitled Note").trim().to_string();
        let title = title_opt
            .filter(|t| !t.trim().is_empty())
            .unwrap_or(first_line);

        let mut tags = Vec::new();
        for cap in tag_regex.captures_iter(&parsed.plain_text) {
            let tag = cap[1].to_string();
            if is_valid_note_tag(&tag) && !tags.contains(&tag) {
                tags.push(tag);
            }
        }

        let (body_html, attachment_paths) =
            build_html_with_exact_attachments(&base_dir, &parsed, &att_to_media_uuids, &media_index);

        let acc_lower = account.to_lowercase();
        let account_type = if account_code == 1 || acc_lower.contains("icloud") {
            "iCloud".to_string()
        } else {
            "On My Mac".to_string()
        };

        results.push(ImportedAppleNote {
            title,
            snippet: snippet_opt.unwrap_or_default(),
            folder,
            account_type,
            body_html,
            tags,
            created_at: coredata_to_iso(created_opt.unwrap_or(0.0)),
            updated_at: coredata_to_iso(modified_opt.unwrap_or(0.0)),
            attachments: attachment_paths,
        });
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_varint(mut v: u64, out: &mut Vec<u8>) {
        loop {
            let byte = (v & 0x7F) as u8;
            v >>= 7;
            if v == 0 {
                out.push(byte);
                break;
            } else {
                out.push(byte | 0x80);
            }
        }
    }

    fn encode_ld(field_num: u64, data: &[u8], out: &mut Vec<u8>) {
        encode_varint((field_num << 3) | 2, out);
        encode_varint(data.len() as u64, out);
        out.extend_from_slice(data);
    }

    fn make_attr_run(length_u16: usize, is_mono: bool, attachment: Option<(&str, &str)>, with_fixed32: bool) -> Vec<u8> {
        let mut run = Vec::new();
        if with_fixed32 {
            // field 10 (wire 5 = fixed32) before length
            encode_varint((10 << 3) | 5, &mut run);
            run.extend_from_slice(&[0x00, 0x00, 0x80, 0x3f]);
        }
        // field 1: length
        encode_varint((1 << 3) | 0, &mut run);
        encode_varint(length_u16 as u64, &mut run);

        if is_mono {
            let mut ps = Vec::new();
            encode_varint((1 << 3) | 0, &mut ps);
            encode_varint(4, &mut ps);
            encode_ld(2, &ps, &mut run);
        }

        if let Some((uuid, uti)) = attachment {
            let mut att = Vec::new();
            encode_ld(1, uuid.as_bytes(), &mut att);
            encode_ld(2, uti.as_bytes(), &mut att);
            encode_ld(12, &att, &mut run);
        }
        run
    }

    #[test]
    fn test_interleaved_code_and_images_exact_order() {
        let uuid_tag = "00000000-0000-0000-0000-000000000000";
        let uuid_img1 = "11111111-1111-1111-1111-111111111111";
        let uuid_img2 = "22222222-2222-2222-2222-222222222222";

        // Line 0 (title) has an inline hashtag \u{FFFC} which must NOT shift img1/img2
        let text = "TITLE \u{FFFC}\ncmd1\n\u{FFFC}\ncmd2\n\u{FFFC}\nclosing text";

        let mut note = Vec::new();
        encode_ld(2, text.as_bytes(), &mut note);

        // AttributeRuns matching exact UTF-16 lengths:
        // "TITLE " (6), "\u{FFFC}" (1), "\n" (1)
        encode_ld(5, &make_attr_run(6, false, None, false), &mut note);
        encode_ld(5, &make_attr_run(1, false, Some((uuid_tag, "com.apple.notes.inlinetextattachment.hashtag")), false), &mut note);
        encode_ld(5, &make_attr_run(1, false, None, false), &mut note);
        // "cmd1\n" (5) monostyled, with fixed32 field
        encode_ld(5, &make_attr_run(5, true, None, true), &mut note);
        // "\u{FFFC}" (1) img1, "\n" (1)
        encode_ld(5, &make_attr_run(1, false, Some((uuid_img1, "public.png")), false), &mut note);
        encode_ld(5, &make_attr_run(1, false, None, false), &mut note);
        // "cmd2\n" (5) monostyled
        encode_ld(5, &make_attr_run(5, true, None, false), &mut note);
        // "\u{FFFC}" (1) img2, "\n" (1)
        encode_ld(5, &make_attr_run(1, false, Some((uuid_img2, "public.png")), false), &mut note);
        encode_ld(5, &make_attr_run(1, false, None, false), &mut note);
        // "closing text" (12)
        encode_ld(5, &make_attr_run(12, false, None, false), &mut note);

        let mut doc = Vec::new();
        encode_ld(3, &note, &mut doc);
        let mut root = Vec::new();
        encode_ld(2, &doc, &mut root);

        let parsed = parse_apple_protobuf_raw(&root).expect("should parse");
        assert_eq!(parsed.attachment_runs.len(), 3);

        let tmp_dir = std::env::temp_dir().join("zilog-notes-test-media");
        let _ = fs::create_dir_all(&tmp_dir);
        let img1_path = tmp_dir.join("img1.png");
        let img2_path = tmp_dir.join("img2.png");
        fs::write(&img1_path, b"PNG1").unwrap();
        fs::write(&img2_path, b"PNG2").unwrap();

        let att_to_media = HashMap::new();
        let mut media_index = HashMap::new();
        media_index.insert(uuid_img1.to_string(), vec![img1_path.clone()]);
        media_index.insert(uuid_img2.to_string(), vec![img2_path.clone()]);

        let (html, paths) = build_html_with_exact_attachments(&tmp_dir, &parsed, &att_to_media, &media_index);
        assert_eq!(paths, vec![img1_path, img2_path]);

        let pos_cmd1 = html.find("<pre><code>cmd1</code></pre>").expect("cmd1");
        let pos_img1 = html.find("alt=\"img1.png\"").expect("img1");
        let pos_cmd2 = html.find("<pre><code>cmd2</code></pre>").expect("cmd2");
        let pos_img2 = html.find("alt=\"img2.png\"").expect("img2");
        let pos_close = html.find("<p>closing text</p>").expect("closing");

        assert!(pos_cmd1 < pos_img1);
        assert!(pos_img1 < pos_cmd2);
        assert!(pos_cmd2 < pos_img2);
        assert!(pos_img2 < pos_close);

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}