import { documentDir, join } from "@tauri-apps/api/path";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import type { PrintSize } from "../types";
import { api } from "./tauri";

// ---------- Pickers ----------

export async function pickFolder(title: string) {
  const result = await open({ directory: true, multiple: false, title });
  return typeof result === "string" ? result : null;
}

export async function pickBackupFile() {
  const result = await open({ multiple: false, title: "Choose a Billwise backup", filters: [{ name: "Billwise backup", extensions: ["db"] }] });
  return typeof result === "string" ? result : null;
}

async function pickSavePath(fileName: string, filterName: string, extension: string) {
  let defaultPath = fileName;
  try {
    defaultPath = await join(await documentDir(), fileName);
  } catch {
    // Fall back to the dialog's own default folder.
  }
  return save({ defaultPath, filters: [{ name: filterName, extensions: [extension] }] });
}

/** Ask where to save, then write. Returns the saved path, or null if the user cancelled. */
export async function saveBytes(fileName: string, bytes: Uint8Array, filterName: string, extension: string) {
  const path = await pickSavePath(fileName, filterName, extension);
  if (!path) return null;
  await api.writeFile(path, bytes);
  return path;
}

export async function saveCsvFromRows(fileName: string, rows: Array<Array<string | number | undefined>>) {
  const escape = (value: string | number | undefined) => {
    const text = value === undefined || value === null ? "" : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  // Leading BOM so Excel reads UTF-8 (₹, non-English names) correctly.
  const csv = "﻿" + rows.map((row) => row.map(escape).join(",")).join("\r\n") + "\r\n";
  return saveBytes(fileName, new TextEncoder().encode(csv), "CSV", "csv");
}

export async function exportTableCsv(kind: Parameters<typeof api.exportCsv>[0], fileName: string) {
  const path = await pickSavePath(fileName, "CSV", "csv");
  if (!path) return null;
  const count = await api.exportCsv(kind, path);
  return { path, count };
}

// ---------- PDF ----------

const PAGE_WIDTH_MM: Record<PrintSize, number> = { a4: 210, thermal80: 80, thermal58: 58 };
// Width the element is laid out at while capturing, so the PDF looks the same on any screen size.
const CAPTURE_WIDTH_PX: Record<PrintSize, number> = { a4: 794, thermal80: 302, thermal58: 219 };

/** Render an on-screen invoice element into PDF bytes. Images inside must be data: URLs. */
export async function elementToPdf(element: HTMLElement, size: PrintSize) {
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import("html2canvas"), import("jspdf")]);
  const previousWidth = element.style.width;
  element.style.width = `${CAPTURE_WIDTH_PX[size]}px`;
  let canvas: HTMLCanvasElement;
  try {
    canvas = await html2canvas(element, { scale: 2, backgroundColor: "#ffffff", logging: false });
  } finally {
    element.style.width = previousWidth;
  }
  const widthMm = PAGE_WIDTH_MM[size];
  const imageHeightMm = (canvas.height * widthMm) / canvas.width;
  const pageHeightMm = size === "a4" ? 297 : imageHeightMm;
  const pdf = new jsPDF({ unit: "mm", format: size === "a4" ? "a4" : [widthMm, imageHeightMm], compress: true });
  const image = canvas.toDataURL("image/jpeg", 0.92);
  for (let offset = 0, page = 0; offset < imageHeightMm - 0.5; offset += pageHeightMm, page += 1) {
    if (page > 0) pdf.addPage();
    pdf.addImage(image, "JPEG", 0, -offset, widthMm, imageHeightMm);
  }
  return new Uint8Array(pdf.output("arraybuffer"));
}

/** Load a local asset (logo, signature) as a data: URL so it can be drawn into a PDF. */
export async function assetToDataUrl(url: string) {
  if (!url) return "";
  try {
    const blob = await (await fetch(url)).blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return url;
  }
}

// ---------- Sharing ----------

/** Digits-only number for wa.me. A 10-digit Indian mobile gets the 91 country code. */
export function whatsappNumber(phone?: string, currency = "INR") {
  let digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 10 && currency === "INR") digits = `91${digits}`;
  return digits;
}

export function whatsappUrl(phone: string | undefined, text: string, currency = "INR") {
  const number = whatsappNumber(phone, currency);
  return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
}

export function mailtoUrl(email: string | undefined, subject: string, body: string) {
  return `mailto:${encodeURIComponent(email ?? "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export async function openExternal(url: string) {
  await openUrl(url);
}

export async function showInFolder(path: string) {
  try {
    await revealItemInDir(path);
  } catch {
    // Not fatal: the path is also shown to the user.
  }
}
