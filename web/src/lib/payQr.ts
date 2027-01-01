// Bank payment QR payloads that local banking apps scan: Pix "copia e cola" (Brazil, EMV
// BR Code) and the SEPA EPC QR (Europe, "GiroCode"). Pure string building, no network.

const tlv = (id: string, v: string) => id + String(v.length).padStart(2, "0") + v;

function crc16(s: string): string {
  let crc = 0xffff;
  for (const ch of new TextEncoder().encode(s)) {
    crc ^= ch << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

const ascii = (s: string, n: number) => s.normalize("NFD").replace(/[^\x20-\x7e]/g, "").toUpperCase().slice(0, n);

/** Static Pix payload with a fixed amount. `key` is the Pix key (email, phone, CPF or random). */
export function pixPayload(key: string, amount: string, txid: string, name = "TITIAN SELLER", city = "SAO PAULO"): string {
  const body =
    tlv("00", "01") +
    tlv("26", tlv("00", "br.gov.bcb.pix") + tlv("01", key)) +
    tlv("52", "0000") +
    tlv("53", "986") +
    tlv("54", amount) +
    tlv("58", "BR") +
    tlv("59", ascii(name, 25)) +
    tlv("60", ascii(city, 15)) +
    tlv("62", tlv("05", txid.replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "***")) +
    "6304";
  return body + crc16(body);
}

/** EPC069-12 SEPA credit transfer QR. `iban` may contain dashes or spaces. */
export function epcPayload(iban: string, amountEur: string, reference: string, name = "Titian seller"): string {
  return ["BCD", "002", "1", "SCT", "", name.slice(0, 70), iban.replace(/[\s-]/g, "").toUpperCase(), `EUR${amountEur}`, "", "", reference.slice(0, 140)].join("\n");
}

/** The QR payload for a payee on a rail, or null if the rail has no standard QR. */
export function payQr(currency: string, payee: string, amount: string, order: number): { kind: string; payload: string } | null {
  if (currency === "BRL" && payee.startsWith("pix:")) return { kind: "Pix copia e cola", payload: pixPayload(payee.slice(4), amount, `TITIAN${order}`) };
  if (currency === "EUR" && /^[A-Z]{2}\d{2}[\dA-Z -]{10,}$/i.test(payee)) return { kind: "SEPA QR (EPC)", payload: epcPayload(payee, amount, `Titian order ${order}`) };
  return null;
}

/** Reads an EMV payment QR (PIX, QRIS, VietQR, QR Ph, PromptPay); null if its checksum does not match. */
export function readQr(text: string): { country: string; name: string; amount: string } | null {
  const s = text.trim();
  if (!/^0002.*6304[0-9A-F]{4}$/is.test(s) || crc16(s.slice(0, -4)) !== s.slice(-4).toUpperCase()) return null;
  const f: Record<string, string> = {};
  for (let k = 0; k + 4 <= s.length;) {
    const n = Number(s.slice(k + 2, k + 4));
    if (!Number.isInteger(n)) return null;
    f[s.slice(k, k + 2)] = s.slice(k + 4, k + 4 + n);
    k += 4 + n;
  }
  return { country: f["58"] ?? "", name: f["59"] ?? "", amount: f["54"] ?? "" };
}

/** Gaian's sandbox prices any text, so a typing mistake would be paid: every route that takes a QR code asks readQr first. */
export const NOT_A_QR = "That is not a complete payment QR code: its checksum does not match. Copy the whole text.";

/** "Pay my QR" links: the request sits in the #fragment, which a browser does not send to the server. */
export type Ask = { country: string; qr: string; amount: string };
export const askLink = (origin: string, a: Ask) => `${origin}/buy#${new URLSearchParams({ pay: a.country, ...(a.qr ? { qr: a.qr } : {}), ...(a.amount ? { amount: a.amount } : {}) })}`;
export function askOf(hash: string): Ask | null {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const country = p.get("pay") ?? "", qr = p.get("qr") ?? "", amount = p.get("amount") ?? "";
  // anyone can write a link: only a known country, a code whose checksum holds, and a plain number get through
  if (!["BR", "VN", "ID", "PH", "TH"].includes(country) || (qr && !readQr(qr)) || (amount && !/^\d{1,9}(\.\d{1,2})?$/.test(amount))) return null;
  return { country, qr, amount };
}

// ponytail: known-answer check against the CRC-16/CCITT-FALSE test vector
if (crc16("123456789") !== "29B1") throw new Error("payQr crc16 broken");
