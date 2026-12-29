use crate::{lock_conn, to_err, AppResult, DbState};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};
use tauri::State;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub id: i64,
    pub business_name: Option<String>,
    pub business_phone: Option<String>,
    pub business_email: Option<String>,
    pub business_address: Option<String>,
    pub business_gstin: Option<String>,
    pub business_state: Option<String>,
    pub gst_registration: String,
    pub logo_path: Option<String>,
    pub signature_path: Option<String>,
    pub invoice_prefix: String,
    pub next_invoice_number: i64,
    pub credit_note_prefix: String,
    pub next_credit_note_number: i64,
    pub currency: String,
    pub tax_enabled: bool,
    pub default_tax_rate: f64,
    pub prices_include_tax: bool,
    pub round_off_enabled: bool,
    pub default_due_days: i64,
    pub default_invoice_notes: Option<String>,
    pub invoice_terms: Option<String>,
    pub bank_details: Option<String>,
    pub upi_id: Option<String>,
    pub print_size: String,
    pub watermark_enabled: bool,
    pub watermark_type: String,
    pub auto_backup_enabled: bool,
    pub auto_backup_folder: Option<String>,
    pub auto_backup_keep: i64,
    pub last_backup_at: Option<String>,
    pub business_tagline: Option<String>,
    pub last_invoice_category: Option<String>,
    pub business_owner_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsInput {
    business_name: Option<String>,
    business_phone: Option<String>,
    business_email: Option<String>,
    business_address: Option<String>,
    business_gstin: Option<String>,
    business_state: Option<String>,
    gst_registration: Option<String>,
    invoice_prefix: Option<String>,
    next_invoice_number: Option<i64>,
    credit_note_prefix: Option<String>,
    next_credit_note_number: Option<i64>,
    currency: Option<String>,
    tax_enabled: Option<bool>,
    default_tax_rate: Option<f64>,
    prices_include_tax: Option<bool>,
    round_off_enabled: Option<bool>,
    default_due_days: Option<i64>,
    default_invoice_notes: Option<String>,
    invoice_terms: Option<String>,
    bank_details: Option<String>,
    upi_id: Option<String>,
    print_size: Option<String>,
    watermark_enabled: Option<bool>,
    watermark_type: Option<String>,
    auto_backup_enabled: Option<bool>,
    auto_backup_folder: Option<String>,
    auto_backup_keep: Option<i64>,
    business_tagline: Option<String>,
    business_owner_name: Option<String>,
}

const SETTINGS_COLUMNS: &str = "id, business_name, business_phone, business_email, business_address, business_gstin, business_state, gst_registration, logo_path, signature_path, invoice_prefix, next_invoice_number, credit_note_prefix, next_credit_note_number, currency, tax_enabled, default_tax_rate, prices_include_tax, round_off_enabled, default_due_days, default_invoice_notes, invoice_terms, bank_details, upi_id, print_size, watermark_enabled, watermark_type, auto_backup_enabled, auto_backup_folder, auto_backup_keep, last_backup_at, business_tagline, last_invoice_category, business_owner_name";

pub fn get_settings_from_conn(conn: &Connection) -> AppResult<Settings> {
    conn.query_row(&format!("SELECT {} FROM settings WHERE id = 1", SETTINGS_COLUMNS), [], |row| {
        Ok(Settings {
            id: row.get(0)?,
            business_name: row.get(1)?,
            business_phone: row.get(2)?,
            business_email: row.get(3)?,
            business_address: row.get(4)?,
            business_gstin: row.get(5)?,
            business_state: row.get(6)?,
            gst_registration: row.get(7)?,
            logo_path: row.get(8)?,
            signature_path: row.get(9)?,
            invoice_prefix: row.get(10)?,
            next_invoice_number: row.get(11)?,
            credit_note_prefix: row.get(12)?,
            next_credit_note_number: row.get(13)?,
            currency: row.get(14)?,
            tax_enabled: row.get::<_, i64>(15)? == 1,
            default_tax_rate: row.get(16)?,
            prices_include_tax: row.get::<_, i64>(17)? == 1,
            round_off_enabled: row.get::<_, i64>(18)? == 1,
            default_due_days: row.get(19)?,
            default_invoice_notes: row.get(20)?,
            invoice_terms: row.get(21)?,
            bank_details: row.get(22)?,
            upi_id: row.get(23)?,
            print_size: row.get(24)?,
            watermark_enabled: row.get::<_, i64>(25)? == 1,
            watermark_type: row.get(26)?,
            auto_backup_enabled: row.get::<_, i64>(27)? == 1,
            auto_backup_folder: row.get(28)?,
            auto_backup_keep: row.get(29)?,
            last_backup_at: row.get(30)?,
            business_tagline: row.get(31)?,
            last_invoice_category: row.get(32)?,
            business_owner_name: row.get(33)?,
        })
    })
    .map_err(to_err)
}

#[tauri::command(rename_all = "camelCase")]
pub fn get_settings(state: State<DbState>) -> AppResult<Settings> {
    let conn = lock_conn(&state)?;
    get_settings_from_conn(&conn)
}

#[tauri::command(rename_all = "camelCase")]
pub fn update_settings(state: State<DbState>, input: SettingsInput) -> AppResult<Settings> {
    let conn = lock_conn(&state)?;
    let current = get_settings_from_conn(&conn)?;
    let watermark_type = normalize_watermark_type(input.watermark_type.unwrap_or(current.watermark_type));
    let currency = normalize_currency(input.currency.unwrap_or(current.currency))?;
    let gst_registration = normalize_gst_registration(input.gst_registration.unwrap_or(current.gst_registration))?;
    let business_gstin = input.business_gstin.or(current.business_gstin).map(|v| v.trim().to_uppercase()).filter(|v| !v.is_empty());
    let business_state = input.business_state.or(current.business_state).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    if gst_registration != "unregistered" {
        let gstin = business_gstin.as_deref().unwrap_or("");
        if gstin.len() != 15 {
            return Err("A GST-registered business needs its 15-character GSTIN".to_string());
        }
        if business_state.is_none() {
            return Err("Choose your business state (needed to decide CGST/SGST vs IGST)".to_string());
        }
    }
    let print_size = match input.print_size.unwrap_or(current.print_size).as_str() {
        "thermal80" => "thermal80",
        "thermal58" => "thermal58",
        _ => "a4",
    };
    let default_tax_rate = input.default_tax_rate.unwrap_or(current.default_tax_rate);
    if !(0.0..=100.0).contains(&default_tax_rate) {
        return Err("Default tax rate must be between 0 and 100".to_string());
    }
    let next_invoice_number = input.next_invoice_number.unwrap_or(current.next_invoice_number).max(1);
    let next_credit_note_number = input.next_credit_note_number.unwrap_or(current.next_credit_note_number).max(1);
    let default_due_days = input.default_due_days.unwrap_or(current.default_due_days).clamp(0, 365);
    let auto_backup_keep = input.auto_backup_keep.unwrap_or(current.auto_backup_keep).clamp(1, 365);
    let auto_backup_enabled = input.auto_backup_enabled.unwrap_or(current.auto_backup_enabled);
    let auto_backup_folder = input.auto_backup_folder.or(current.auto_backup_folder).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    if auto_backup_enabled {
        match &auto_backup_folder {
            Some(folder) if Path::new(folder).is_dir() => {}
            _ => return Err("Choose an existing folder for automatic backups".to_string()),
        }
    }

    conn.execute(
        "UPDATE settings SET business_name=?1, business_phone=?2, business_email=?3, business_address=?4, business_gstin=?5, business_state=?6, gst_registration=?7,
            invoice_prefix=?8, next_invoice_number=?9, credit_note_prefix=?10, next_credit_note_number=?11, currency=?12, tax_enabled=?13, default_tax_rate=?14,
            prices_include_tax=?15, round_off_enabled=?16, default_due_days=?17, default_invoice_notes=?18, invoice_terms=?19, bank_details=?20, upi_id=?21,
            print_size=?22, watermark_enabled=?23, watermark_type=?24, auto_backup_enabled=?25, auto_backup_folder=?26, auto_backup_keep=?27, business_tagline=?28, business_owner_name=?29, updated_at=CURRENT_TIMESTAMP
         WHERE id=1",
        params![
            input.business_name.or(current.business_name),
            input.business_phone.or(current.business_phone),
            input.business_email.or(current.business_email),
            input.business_address.or(current.business_address),
            business_gstin,
            business_state,
            gst_registration,
            input.invoice_prefix.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).unwrap_or(current.invoice_prefix),
            next_invoice_number,
            input.credit_note_prefix.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).unwrap_or(current.credit_note_prefix),
            next_credit_note_number,
            currency,
            input.tax_enabled.unwrap_or(current.tax_enabled) as i64,
            default_tax_rate,
            input.prices_include_tax.unwrap_or(current.prices_include_tax) as i64,
            input.round_off_enabled.unwrap_or(current.round_off_enabled) as i64,
            default_due_days,
            input.default_invoice_notes.or(current.default_invoice_notes),
            input.invoice_terms.or(current.invoice_terms),
            input.bank_details.or(current.bank_details),
            input.upi_id.or(current.upi_id).map(|v| v.trim().to_string()),
            print_size,
            input.watermark_enabled.unwrap_or(current.watermark_enabled) as i64,
            watermark_type,
            auto_backup_enabled as i64,
            auto_backup_folder,
            auto_backup_keep,
            input.business_tagline.or(current.business_tagline).map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
            input.business_owner_name.or(current.business_owner_name).map(|v| v.trim().to_string()).filter(|v| !v.is_empty()),
        ],
    )
    .map_err(to_err)?;
    get_settings_from_conn(&conn)
}

/// Remembers the category picked on the invoice form. Empty clears it (show all products).
#[tauri::command(rename_all = "camelCase")]
pub fn set_invoice_category(state: State<DbState>, category: Option<String>) -> AppResult<()> {
    let conn = lock_conn(&state)?;
    let category = category.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    conn.execute("UPDATE settings SET last_invoice_category=?1 WHERE id=1", [category]).map_err(to_err)?;
    Ok(())
}

pub fn normalize_currency(value: String) -> AppResult<String> {
    let code = value.trim().to_uppercase();
    if code.len() == 3 && code.chars().all(|c| c.is_ascii_alphabetic()) {
        Ok(code)
    } else {
        Err("Currency must be a 3-letter ISO code, for example INR or USD".to_string())
    }
}

pub fn normalize_gst_registration(value: String) -> AppResult<String> {
    match value.as_str() {
        "unregistered" | "composition" | "regular" => Ok(value),
        _ => Err("GST registration must be unregistered, composition or regular".to_string()),
    }
}

fn normalize_watermark_type(value: String) -> String {
    if value == "business_logo" {
        value
    } else {
        "business_name".to_string()
    }
}

fn asset_stem(kind: &str) -> AppResult<&'static str> {
    match kind {
        "logo" => Ok("business-logo"),
        "signature" => Ok("business-signature"),
        _ => Err("Unknown asset type".to_string()),
    }
}

#[tauri::command(rename_all = "camelCase")]
pub fn save_business_asset(state: State<DbState>, kind: String, file_name: String, bytes: Vec<u8>) -> AppResult<Settings> {
    let stem = asset_stem(&kind)?;
    if bytes.is_empty() {
        return Err("Image file is empty".to_string());
    }
    let extension = Path::new(&file_name)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .ok_or("Image file must have an image extension")?;
    if !matches!(extension.as_str(), "png" | "jpg" | "jpeg" | "webp" | "svg") {
        return Err("Image must be a PNG, JPG, JPEG, WebP, or SVG file".to_string());
    }

    let assets_dir = state.app_data_dir.join("assets");
    fs::create_dir_all(&assets_dir).map_err(to_err)?;
    remove_asset_files(&assets_dir, stem)?;
    let path = assets_dir.join(format!("{}.{}", stem, extension));
    fs::write(&path, bytes).map_err(to_err)?;

    let column = if kind == "logo" { "logo_path" } else { "signature_path" };
    let conn = lock_conn(&state)?;
    conn.execute(
        &format!("UPDATE settings SET {}=?1, updated_at=CURRENT_TIMESTAMP WHERE id=1", column),
        [path.to_string_lossy().to_string()],
    )
    .map_err(to_err)?;
    get_settings_from_conn(&conn)
}

#[tauri::command(rename_all = "camelCase")]
pub fn remove_business_asset(state: State<DbState>, kind: String) -> AppResult<Settings> {
    let stem = asset_stem(&kind)?;
    remove_asset_files(&state.app_data_dir.join("assets"), stem)?;
    let sql = if kind == "logo" {
        "UPDATE settings SET logo_path=NULL, watermark_type='business_name', updated_at=CURRENT_TIMESTAMP WHERE id=1"
    } else {
        "UPDATE settings SET signature_path=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=1"
    };
    let conn = lock_conn(&state)?;
    conn.execute(sql, []).map_err(to_err)?;
    get_settings_from_conn(&conn)
}

fn remove_asset_files(assets_dir: &Path, stem: &str) -> AppResult<()> {
    if !assets_dir.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(assets_dir).map_err(to_err)? {
        let path = entry.map_err(to_err)?.path();
        let matches = path.file_stem().and_then(|value| value.to_str()).map(|value| value == stem).unwrap_or(false);
        if matches && path.is_file() {
            fs::remove_file(path).map_err(to_err)?;
        }
    }
    Ok(())
}
