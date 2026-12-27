use std::collections::BTreeSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::models::{AppState, FontsEnrichedEvent, SystemFontInfo};

static TIER2_ENRICH_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontsFingerprint {
    pub hklm_values: u32,
    pub hklm_mtime: String,
    pub hkcu_values: u32,
    pub hkcu_mtime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FontsCacheFile {
    schema_version: u32,
    fingerprint: FontsFingerprint,
    enriched: bool,
    fonts: Vec<SystemFontInfo>,
}

const CACHE_SCHEMA_VERSION: u32 = 1;

pub fn heuristic_has_arabic_persian(family: &str) -> bool {
    let lower = family.to_ascii_lowercase();
    if lower.starts_with("b ") || lower.starts_with("2  ") || lower.starts_with("w_") {
        return true;
    }
    const KEYWORDS: &[&str] = &[
        "arabic",
        "farsi",
        "persian",
        "vazir",
        "borna",
        "iran",
        "yekan",
        "nazanin",
        "shabnam",
        "sahel",
        "mitra",
        "tahoma",
        "badr",
        "roya",
        "koodak",
        "titr",
        "zar",
        "naskh",
        "nastaliq",
        "amiri",
        "cairo",
        "lalezar",
        "samim",
        "estedad",
        "peyda",
        "dana",
        "kalameh",
        "modam",
        "morabba",
        "parastoo",
        "segoe ui",
        "arial",
        "times new roman",
    ];
    KEYWORDS.iter().any(|kw| lower.contains(kw))
}

pub fn weight_to_style_name(weight: u16) -> &'static str {
    match weight {
        0..=149 => "Thin",
        150..=249 => "ExtraLight",
        250..=349 => "Light",
        350..=449 => "Regular",
        450..=549 => "Medium",
        550..=649 => "SemiBold",
        650..=749 => "Bold",
        750..=849 => "ExtraBold",
        _ => "Black",
    }
}

/// Maps legacy GDI/Registry display names like `"Borna Bold"` to exact DirectWrite CSS `(family, weight)` -> `("Borna", 700)`.
#[allow(dead_code)]
pub fn resolve_legacy_font_name(legacy: &str, fonts: &[SystemFontInfo]) -> (String, u16) {
    let trimmed = legacy.trim();
    if trimmed.is_empty() {
        return ("Segoe UI".to_string(), 700);
    }
    // Exact case-insensitive family match first
    if let Some(found) = fonts
        .iter()
        .find(|f| f.family.eq_ignore_ascii_case(trimmed))
    {
        return (found.family.clone(), 400);
    }

    const SUFFIXES: &[(&str, u16)] = &[
        (" ExtraBold", 800),
        (" ExtraLight", 200),
        (" SemiBold", 600),
        (" UltraLight", 200),
        (" UltraBold", 800),
        (" Heavy", 900),
        (" Black", 900),
        (" Bold", 700),
        (" Medium", 500),
        (" Regular", 400),
        (" Light", 300),
        (" Thin", 100),
    ];

    let lower = trimmed.to_ascii_lowercase();
    for &(suffix, weight) in SUFFIXES {
        let low_suf = suffix.to_ascii_lowercase();
        if lower.ends_with(&low_suf) {
            let base = trimmed[..trimmed.len() - suffix.len()].trim();
            if let Some(found) = fonts.iter().find(|f| f.family.eq_ignore_ascii_case(base)) {
                return (found.family.clone(), weight);
            }
        }
    }

    (trimmed.to_string(), 400)
}

#[cfg(windows)]
pub fn registry_fonts_fingerprint() -> Result<FontsFingerprint, String> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::RegKey;

    const SUBKEY: &str = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts";

    let read_root = |root: winreg::HKEY| -> (u32, String) {
        let Ok(key) = RegKey::predef(root).open_subkey_with_flags(SUBKEY, KEY_READ) else {
            return (0, String::new());
        };
        let Ok(info) = key.query_info() else {
            return (0, String::new());
        };
        let st = info.get_last_write_time_system();
        let ts = format!(
            "{:04}{:02}{:02}{:02}{:02}{:02}{:03}",
            st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond, st.wMilliseconds
        );
        (info.values, ts)
    };

    let (hklm_values, hklm_mtime) = read_root(HKEY_LOCAL_MACHINE);
    let (hkcu_values, hkcu_mtime) = read_root(HKEY_CURRENT_USER);
    Ok(FontsFingerprint {
        hklm_values,
        hklm_mtime,
        hkcu_values,
        hkcu_mtime,
    })
}

#[cfg(not(windows))]
pub fn registry_fonts_fingerprint() -> Result<FontsFingerprint, String> {
    Ok(FontsFingerprint {
        hklm_values: 0,
        hklm_mtime: "non-windows".to_string(),
        hkcu_values: 0,
        hkcu_mtime: "non-windows".to_string(),
    })
}

#[cfg(windows)]
unsafe fn read_localized_en_us(
    names: &windows::Win32::Graphics::DirectWrite::IDWriteLocalizedStrings,
) -> Option<String> {
    use windows::core::w;
    use windows::Win32::Foundation::BOOL;

    let mut idx: u32 = 0;
    let mut exists = BOOL(0);
    let _ = names.FindLocaleName(w!("en-us"), &mut idx, &mut exists);
    if !exists.as_bool() {
        idx = 0;
    }
    let len = names.GetStringLength(idx).ok()?;
    let mut buf = vec![0u16; (len + 1) as usize];
    names.GetString(idx, &mut buf).ok()?;
    Some(String::from_utf16_lossy(&buf[..len as usize]))
}

#[cfg(windows)]
fn enumerate_dwrite(full_enrichment: bool, check_for_updates: bool) -> Result<Vec<SystemFontInfo>, String> {
    use windows::Win32::Foundation::BOOL;
    use windows::Win32::Graphics::DirectWrite::{
        DWriteCreateFactory, IDWriteFactory, IDWriteFontCollection, DWRITE_FACTORY_TYPE_SHARED,
    };

    unsafe {
        let factory: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)
            .map_err(|e| format!("DWriteCreateFactory failed: {e}"))?;
        let mut collection: Option<IDWriteFontCollection> = None;
        factory
            .GetSystemFontCollection(&mut collection, BOOL(if check_for_updates { 1 } else { 0 }))
            .map_err(|e| format!("GetSystemFontCollection failed: {e}"))?;
        let collection =
            collection.ok_or_else(|| "DirectWrite returned null font collection".to_string())?;

        let count = collection.GetFontFamilyCount();
        let mut out = Vec::with_capacity(count as usize);

        for i in 0..count {
            let Ok(family) = collection.GetFontFamily(i) else {
                continue;
            };
            let Ok(names) = family.GetFamilyNames() else {
                continue;
            };
            let Some(family_name) = read_localized_en_us(&names) else {
                continue;
            };
            if family_name.trim().is_empty() {
                continue;
            }

            if !full_enrichment {
                // Tier-1 (~24 ms for 3,230 families): skip GetFont() loop entirely!
                out.push(SystemFontInfo {
                    has_arabic_persian: heuristic_has_arabic_persian(&family_name),
                    family: family_name,
                    weights: vec![400, 700],
                    styles: vec!["Regular".to_string(), "Bold".to_string()],
                });
            } else {
                // Tier-2 (background): exact CSS weights + Arabic/Persian cmap check across faces
                let font_count = family.GetFontCount();
                let mut weight_set = BTreeSet::new();
                let mut has_fa = false;
                for j in 0..font_count {
                    if let Ok(font) = family.GetFont(j) {
                        let w = (font.GetWeight().0 as u16).clamp(100, 900);
                        weight_set.insert(w);
                        if !has_fa {
                            let has_alef = font
                                .HasCharacter(0x0627)
                                .map(|b| b.as_bool())
                                .unwrap_or(false);
                            let has_beh_or_peh = font
                                .HasCharacter(0x0628)
                                .map(|b| b.as_bool())
                                .unwrap_or(false)
                                || font
                                    .HasCharacter(0x067E)
                                    .map(|b| b.as_bool())
                                    .unwrap_or(false);
                            if has_alef && has_beh_or_peh {
                                has_fa = true;
                            }
                        }
                    }
                }
                let weights: Vec<u16> = if weight_set.is_empty() {
                    vec![400]
                } else {
                    weight_set.into_iter().collect()
                };
                let styles: Vec<String> = weights
                    .iter()
                    .map(|&w| weight_to_style_name(w).to_string())
                    .collect();
                out.push(SystemFontInfo {
                    family: family_name,
                    has_arabic_persian: has_fa,
                    weights,
                    styles,
                });
            }
        }

        out.sort_by(|a, b| a.family.to_lowercase().cmp(&b.family.to_lowercase()));
        out.dedup_by(|a, b| a.family.eq_ignore_ascii_case(&b.family));
        Ok(out)
    }
}

#[cfg(windows)]
pub fn enumerate_dwrite_families_fast(check_for_updates: bool) -> Result<Vec<SystemFontInfo>, String> {
    enumerate_dwrite(false, check_for_updates)
}

#[cfg(windows)]
pub fn enumerate_dwrite_families_full(check_for_updates: bool) -> Result<Vec<SystemFontInfo>, String> {
    enumerate_dwrite(true, check_for_updates)
}

#[cfg(not(windows))]
pub fn enumerate_dwrite_families_fast(_check_for_updates: bool) -> Result<Vec<SystemFontInfo>, String> {
    Ok(default_fallback_fonts())
}

#[cfg(not(windows))]
pub fn enumerate_dwrite_families_full(_check_for_updates: bool) -> Result<Vec<SystemFontInfo>, String> {
    Ok(default_fallback_fonts())
}

#[cfg(not(windows))]
fn default_fallback_fonts() -> Vec<SystemFontInfo> {
    ["Segoe UI", "Tahoma", "Arial", "Impact", "Georgia"]
        .into_iter()
        .map(|f| SystemFontInfo {
            has_arabic_persian: heuristic_has_arabic_persian(f),
            family: f.to_string(),
            weights: vec![400, 700],
            styles: vec!["Regular".to_string(), "Bold".to_string()],
        })
        .collect()
}

fn read_cached_fonts(cache_path: &Path, fp: &FontsFingerprint) -> Option<(Vec<SystemFontInfo>, bool)> {
    let raw = std::fs::read_to_string(cache_path).ok()?;
    let parsed: FontsCacheFile = serde_json::from_str(&raw).ok()?;
    if parsed.schema_version == CACHE_SCHEMA_VERSION
        && parsed.fingerprint == *fp
        && !parsed.fonts.is_empty()
    {
        Some((parsed.fonts, parsed.enriched))
    } else {
        None
    }
}

fn write_cached_fonts(
    cache_path: &Path,
    fp: FontsFingerprint,
    fonts: Vec<SystemFontInfo>,
    enriched: bool,
) {
    let payload = FontsCacheFile {
        schema_version: CACHE_SCHEMA_VERSION,
        fingerprint: fp,
        enriched,
        fonts,
    };
    let _ = crate::paths::atomic_write_json(cache_path, &payload);
}

pub async fn list_system_fonts(
    app: AppHandle,
    state: &AppState,
    force_refresh: bool,
) -> Result<Vec<SystemFontInfo>, String> {
    // 1. In-memory cache hit
    if !force_refresh {
        if let Ok(guard) = state.fonts_cache.read() {
            if let Some(ref cached) = *guard {
                if !cached.is_empty() {
                    return Ok(cached.clone());
                }
            }
        }
    }

    let cache_path = state.paths.fonts_cache_file();
    let fp = tokio::task::spawn_blocking(registry_fonts_fingerprint)
        .await
        .map_err(|e| format!("Font fingerprint task failed: {e}"))??;

    // 2. Disk cache hit (<3 ms total!)
    if !force_refresh {
        let cp = cache_path.clone();
        let fp_chk = fp.clone();
        if let Ok(Some((fonts, enriched))) =
            tokio::task::spawn_blocking(move || read_cached_fonts(&cp, &fp_chk)).await
        {
            if let Ok(mut guard) = state.fonts_cache.write() {
                *guard = Some(fonts.clone());
            }
            if !enriched {
                spawn_tier2_enrichment(app, cache_path, fp, false);
            }
            return Ok(fonts);
        }
    }

    // 3. Cold Tier-1 (~24 ms): immediate family names without opening TTF files (#14: pass check_for_updates on force_refresh)
    let fast_fonts =
        tokio::task::spawn_blocking(move || enumerate_dwrite_families_fast(force_refresh))
            .await
            .map_err(|e| format!("Font enumeration task failed: {e}"))??;

    if let Ok(mut guard) = state.fonts_cache.write() {
        *guard = Some(fast_fonts.clone());
    }

    // 4. Spawn Tier-2 background enrichment (~1.6s once, then persisted to cache/fonts-cache.json)
    spawn_tier2_enrichment(app, cache_path, fp, force_refresh);

    Ok(fast_fonts)
}

fn spawn_tier2_enrichment(
    app: AppHandle,
    cache_path: std::path::PathBuf,
    fp: FontsFingerprint,
    check_for_updates: bool,
) {
    if TIER2_ENRICH_IN_FLIGHT
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    tokio::spawn(async move {
        struct InFlightReset;
        impl Drop for InFlightReset {
            fn drop(&mut self) {
                TIER2_ENRICH_IN_FLIGHT.store(false, Ordering::SeqCst);
            }
        }
        let _guard = InFlightReset;

        let Ok(Ok(enriched)) =
            tokio::task::spawn_blocking(move || enumerate_dwrite_families_full(check_for_updates))
                .await
        else {
            return;
        };
        if enriched.is_empty() {
            return;
        }
        let cp = cache_path.clone();
        let fp_save = fp.clone();
        let to_save = enriched.clone();
        let _ = tokio::task::spawn_blocking(move || {
            write_cached_fonts(&cp, fp_save, to_save, true);
        })
        .await;

        if let Some(st) = app.try_state::<AppState>() {
            if let Ok(mut guard) = st.fonts_cache.write() {
                *guard = Some(enriched.clone());
            }
        }
        let _ = app.emit("fonts-enriched", FontsEnrichedEvent { fonts: enriched });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_legacy_font_name_borna_bold() {
        let fonts = vec![
            SystemFontInfo {
                family: "Borna".to_string(),
                has_arabic_persian: true,
                weights: vec![100, 300, 400, 500, 700, 800, 900],
                styles: vec!["Regular".to_string(), "Bold".to_string()],
            },
            SystemFontInfo {
                family: "Vazirmatn".to_string(),
                has_arabic_persian: true,
                weights: vec![400, 700, 900],
                styles: vec!["Regular".to_string(), "Bold".to_string()],
            },
        ];

        assert_eq!(
            resolve_legacy_font_name("Borna Bold", &fonts),
            ("Borna".to_string(), 700)
        );
        assert_eq!(
            resolve_legacy_font_name("Vazirmatn Black", &fonts),
            ("Vazirmatn".to_string(), 900)
        );
        assert_eq!(
            resolve_legacy_font_name("Borna", &fonts),
            ("Borna".to_string(), 400)
        );
    }

    #[test]
    fn test_heuristic_persian_detection() {
        assert!(heuristic_has_arabic_persian("Borna"));
        assert!(heuristic_has_arabic_persian("B Nazanin"));
        assert!(heuristic_has_arabic_persian("Vazirmatn"));
        assert!(heuristic_has_arabic_persian("IRANSansWeb"));
        assert!(!heuristic_has_arabic_persian("Impact"));
    }
}
