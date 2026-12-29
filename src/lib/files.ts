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

/** The parcel slip is not a saved paper size, so it is not part of PrintSize. */
type PdfSize = PrintSize | "slip";

const PAGE_WIDTH_MM: Record<PdfSize, number> = { a4: 210, thermal80: 80, thermal58: 58, slip: 100 };
// Width the element is laid out at while capturing, so the PDF looks the same on any screen size.
const CAPTURE_WIDTH_PX: Record<PdfSize, number> = { a4: 794, thermal80: 302, thermal58: 219, slip: 378 };
const SLIP_PAGE_HEIGHT_MM = 150;
/** About 288 dpi, above the 203 dpi of a typical label printer. */
const SLIP_CAPTURE_SCALE = 3;

/** Render an on-screen invoice element into PDF bytes. Images inside must be data: URLs. */
/** Parts of a document that should not be split across PDF pages. */
const CAPTURE_SCALE = 2;
const KEEP_TOGETHER = ".invoice-document > *, .invoice-table tbody tr, .invoice-tax-summary tbody tr";
/** Blank space at the top of the second and later A4 pages. */
const CONTINUATION_TOP_MM = 10;

/**
 * Where each A4 page starts and ends, in pixels of the captured image. A page ends at the last
 * "safe" break (the bottom of a row or section) that fits, so rows and the signature are never cut in half.
 */
export function pageSlices(totalHeight: number, pageHeight: number, breaks: number[], topMargin: number) {
  const sorted = [...new Set(breaks.map(Math.round))].sort((a, b) => a - b);
  const slices: { start: number; end: number }[] = [];
  let start = 0;
  while (start < totalHeight - 1) {
    const room = slices.length ? pageHeight - topMargin : pageHeight;
    let end = Math.min(start + room, totalHeight);
    if (end < totalHeight) {
      const safe = sorted.filter((b) => b > start + room * 0.5 && b <= end);
      if (safe.length) end = safe[safe.length - 1];
    }
    slices.push({ start, end });
    start = end;
  }
  return slices;
}

export async function elementToPdf(element: HTMLElement, size: PdfSize) {
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import("html2canvas"), import("jspdf")]);
  const previous = { width: element.style.width, border: element.style.border, borderRadius: element.style.borderRadius, boxShadow: element.style.boxShadow };
  // Lay out at a fixed width and drop the on-screen card frame, so the PDF is just the document.
  element.style.width = `${CAPTURE_WIDTH_PX[size]}px`;
  element.style.border = "none";
  element.style.borderRadius = "0";
  element.style.boxShadow = "none";
  let canvas: HTMLCanvasElement;
  let breaks: number[] = [];
  // Tailwind's "img { display: block }" upsets the probe html2canvas uses to find text baselines, which
  // draws text too low. Undone for the slip only: invoices keep their output.
  const baselineFix = document.createElement("style");
  baselineFix.textContent =
    "body > div > img { display: inline-block; }" +
    // It still draws text slightly low, which shows inside the black SHIP TO pill: lift it for the capture.
    ".parcel-slip .parcel-slip-to-title { padding-top: calc(0.65mm - 0.07em); padding-bottom: calc(0.65mm + 0.07em); }";
  if (size === "slip") document.head.appendChild(baselineFix);
  try {
    const top = element.getBoundingClientRect().top;
    breaks = [...element.querySelectorAll<HTMLElement>(KEEP_TOGETHER)]
      .filter((el) => getComputedStyle(el).position !== "absolute")
      .map((el) => el.getBoundingClientRect().bottom - top);
    canvas = await html2canvas(element, { scale: size === "slip" ? SLIP_CAPTURE_SCALE : CAPTURE_SCALE, backgroundColor: "#ffffff", logging: false });
  } finally {
    baselineFix.remove();
    Object.assign(element.style, previous);
  }
  const widthMm = PAGE_WIDTH_MM[size];
  if (size === "slip") {
    // A fixed label-sized page; the slightly shorter image sits at the top, unstretched.
    const pdf = new jsPDF({ unit: "mm", format: [widthMm, SLIP_PAGE_HEIGHT_MM], compress: true });
    pdf.addImage(canvas.toDataURL("image/jpeg", 0.92), "JPEG", 0, 0, widthMm, (canvas.height * widthMm) / canvas.width);
    return new Uint8Array(pdf.output("arraybuffer"));
  }
  if (size !== "a4") {
    const heightMm = (canvas.height * widthMm) / canvas.width;
    const pdf = new jsPDF({ unit: "mm", format: [widthMm, heightMm], compress: true });
    pdf.addImage(canvas.toDataURL("image/jpeg", 0.92), "JPEG", 0, 0, widthMm, heightMm);
    return new Uint8Array(pdf.output("arraybuffer"));
  }

  const pxPerMm = canvas.width / widthMm;
  const slices = pageSlices(canvas.height, 297 * pxPerMm, breaks.map((b) => b * CAPTURE_SCALE), CONTINUATION_TOP_MM * pxPerMm);
  const pdf = new jsPDF({ unit: "mm", format: "a4", compress: true });
  slices.forEach(({ start, end }, index) => {
    const page = document.createElement("canvas");
    page.width = canvas.width;
    page.height = end - start;
    const ctx = page.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, page.width, page.height);
    ctx.drawImage(canvas, 0, start, canvas.width, end - start, 0, 0, canvas.width, end - start);
    if (index > 0) pdf.addPage();
    const offsetMm = index > 0 ? CONTINUATION_TOP_MM : 0;
    pdf.addImage(page.toDataURL("image/jpeg", 0.92), "JPEG", 0, offsetMm, widthMm, (end - start) / pxPerMm);
  });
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
