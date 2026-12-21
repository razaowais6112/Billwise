/**
 * Reading spreadsheet files for import. Handles what Excel and Google Sheets produce:
 * a UTF-8 BOM, quoted cells with commas/newlines, CRLF line ends, and ";" or tab separators
 * (Excel uses ";" in some regional settings).
 */

export function parseCsv(text: string): string[][] {
  const source = text.replace(/^﻿/, "");
  const firstLine = source.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = [",", ";", "\t"].reduce((best, candidate) => (firstLine.split(candidate).length > firstLine.split(best).length ? candidate : best), ",");

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === "") {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

type FieldSpec = { field: string; label: string; aliases: string[]; required?: boolean; example: string[] };

export const PRODUCT_FIELDS: FieldSpec[] = [
  { field: "name", label: "Name", aliases: ["name", "item", "item name", "product", "product name", "service", "description of goods"], required: true, example: ["Blue Pen", "Laptop Repair"] },
  { field: "type", label: "Type", aliases: ["type", "item type", "goods/services"], example: ["Product", "Service"] },
  { field: "hsnCode", label: "HSN/SAC", aliases: ["hsn/sac", "hsn", "sac", "hsn code", "sac code", "hsn/sac code"], example: ["9608", "998713"] },
  { field: "unit", label: "Unit", aliases: ["unit", "uom", "uqc", "units"], example: ["pcs", "hr"] },
  { field: "price", label: "Price", aliases: ["price", "rate", "selling price", "sale price", "mrp", "unit price"], example: ["10", "500"] },
  { field: "taxRate", label: "GST %", aliases: ["gst %", "gst", "gst rate", "tax %", "tax", "tax rate", "gst%"], example: ["18", "18"] },
  { field: "category", label: "Category", aliases: ["category", "group", "item group", "product group", "model", "brand", "type of item"], example: ["Mini 4", ""] },
  { field: "description", label: "Description", aliases: ["description", "details", "notes"], example: ["Ball pen, blue ink", ""] },
  { field: "active", label: "Active", aliases: ["active", "status", "enabled"], example: ["Yes", "Yes"] },
  { field: "trackStock", label: "Track Stock", aliases: ["track stock", "track inventory", "maintain stock", "stock tracking"], example: ["Yes", "No"] },
  { field: "stock", label: "Stock", aliases: ["stock", "opening stock", "stock qty", "qty", "quantity", "closing stock", "current stock", "in stock", "qty in hand", "stock in hand"], example: ["120", ""] },
  { field: "lowStockLevel", label: "Low Stock Level", aliases: ["low stock level", "reorder level", "min stock", "minimum stock", "low stock alert", "reorder point"], example: ["20", ""] }
];

export const CUSTOMER_FIELDS: FieldSpec[] = [
  { field: "name", label: "Name", aliases: ["name", "customer", "customer name", "party", "party name", "client", "buyer"], required: true, example: ["Acme Traders", "Ravi Kumar"] },
  { field: "phone", label: "Phone", aliases: ["phone", "mobile", "phone no", "mobile no", "phone number", "mobile number", "contact", "contact no"], example: ["9876543210", "9123456789"] },
  { field: "email", label: "Email", aliases: ["email", "email id", "e-mail", "mail"], example: ["accounts@acme.example", ""] },
  { field: "gstin", label: "GSTIN", aliases: ["gstin", "gst no", "gst number", "gstin/uin", "gst"], example: ["29AAAAA0000A1Z5", ""] },
  { field: "state", label: "State", aliases: ["state", "state code", "state name", "place of supply"], example: ["Karnataka", "27"] },
  { field: "address", label: "Address", aliases: ["address", "billing address", "full address"], example: ["12 MG Road, Bengaluru", "Pune"] },
  { field: "active", label: "Active", aliases: ["active", "status", "enabled"], example: ["Yes", "Yes"] }
];

const normalize = (header: string) => header.toLowerCase().replace(/\s+/g, " ").trim();

export interface MappedRows {
  rows: Array<Record<string, string | number>>;
  recognized: string[];
  ignored: string[];
  missingRequired: string[];
}

/** Turn a parsed sheet into rows keyed by field name. `line` is the spreadsheet row number. */
export function mapRows(table: string[][], fields: FieldSpec[]): MappedRows {
  const [header = [], ...body] = table;
  const columns = header.map((name) => fields.find((spec) => spec.aliases.includes(normalize(name)))?.field);
  const recognized = header.filter((_, i) => columns[i]).map((name) => name.trim());
  const ignored = header.filter((name, i) => !columns[i] && name.trim()).map((name) => name.trim());
  const missingRequired = fields.filter((spec) => spec.required && !columns.includes(spec.field)).map((spec) => spec.label);
  const rows = body
    .map((cells, index) => {
      const row: Record<string, string | number> = { line: index + 2 };
      columns.forEach((field, i) => {
        if (field && row[field] === undefined) row[field] = (cells[i] ?? "").trim();
      });
      return row;
    })
    .filter((row, index) => body[index].some((cell) => cell.trim() !== ""));
  return { rows, recognized, ignored, missingRequired };
}

export function templateRows(fields: FieldSpec[]) {
  return [fields.map((spec) => spec.label), ...[0, 1].map((i) => fields.map((spec) => spec.example[i] ?? ""))];
}
