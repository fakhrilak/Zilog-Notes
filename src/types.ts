export interface NoteItem {
  id: string;
  title: string;
  snippet: string;
  folder: string;
  account_type?: "iCloud" | "On My Mac" | "WebDAV" | "Local";
  tags: string[];
  content_html: string;
  updated_at: string;
  webdav_path: string;
  pending_webdav_sync?: boolean;
}

export interface ImportedAppleNote {
  title: string;
  snippet: string;
  folder: string;
  account_type: string;
  body_html: string;
  tags: string[];
  created_at: string;
  updated_at: string;
  attachments: string[];
}

export interface CredentialAlias {
  id: string;
  alias: string; // e.g. "{{INTERNAL_IP_1}}" atau "$DB_PASS"
  secret: string; // nilai asli, e.g. "10.254.201.21"
}

export interface ReaderAppearance {
  font_size: number;        // px, default 15
  line_height: number;      // multiplier, default 1.75
  paragraph_spacing: number;// px, default 14
  text_color: string;       // hex, default "#e4e4e7"
  markdown_color: string;   // hex, default "#38bdf8"
}

export interface WebDavSettings {
  base_url: string;
  public_url?: string;
  username: string;
  password: string;
  root_folder: string;
  allow_insecure: boolean;
  save_local: boolean;
  save_webdav: boolean;
  apple_notes_migrated: boolean;
  credential_aliases: CredentialAlias[];
  appearance: ReaderAppearance;
}