/**
 * The last Indian PIN code written in an address, as 6 digits, or "" if there is none.
 * Digits that run on into more digits (phone numbers) do not count.
 */
export function findPin(address: string) {
  // No lookbehind: older WebKit cannot parse it.
  const pattern = /(^|[^\d])([1-9]\d{2} ?\d{3})(?![ -]?\d)/g;
  let pin = "";
  for (let match = pattern.exec(address); match; match = pattern.exec(address)) pin = match[2].replace(" ", "");
  return pin;
}

/** The address without the PIN (and its "PIN" label), so a slip does not print it twice. */
export function addressWithoutPin(address: string, pin: string) {
  if (!/^\d{6}$/.test(pin)) return address.trim();
  const lines: string[] = [];
  let removed = false;
  for (const line of address.split(/\r?\n/)) {
    const pattern = new RegExp(`${pin.slice(0, 3)} ?${pin.slice(3)}(?![ -]?\\d)`, "g");
    let kept = "";
    let from = 0;
    for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
      // Part of a longer number, not the PIN.
      if (/\d/.test(line.charAt(match.index - 1))) continue;
      kept += line
        .slice(from, match.index)
        .replace(/\bpin(?:[ \t-]*code)?[ \t]*(?:no\b)?[ \t:.=\-–]*$/i, "")
        .replace(/[ \t,\-–]+$/, "");
      from = pattern.lastIndex;
      removed = true;
    }
    let text = kept + line.slice(from);
    if (from > 0 && !kept) text = text.replace(/^[ \t,.\-–]+/, "");
    text = text.trim();
    // Drop blank lines, and lines left holding only punctuation.
    if (text && !/^[\s.,:;()\-–]+$/.test(text)) lines.push(text);
  }
  const result = lines.join("\n");
  // A comma that joined the PIN from the line above would otherwise dangle.
  return removed ? result.replace(/[\s,\-–]+$/, "") : result;
}
