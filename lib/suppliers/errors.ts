/**
 * Reading supplier failures. Pure (no database), so admin pages can use it too.
 * Raw errors look like: Supplier HTTP 404: {"status":"error","msg":"S\u1ea3n ph\u1ea9m ..."}
 */

/** The supplier's own message, without our prefix or the JSON around it. */
export function supplierMessage(raw: string): string {
  const body = raw.replace(/^Supplier (HTTP \d+|returned non-JSON):\s*/, "").trim();
  if (body.startsWith("{")) {
    try {
      const parsed = JSON.parse(body) as { msg?: unknown; message?: unknown; error?: unknown };
      const msg = parsed.msg ?? parsed.message ?? parsed.error;
      if (typeof msg === "string") return msg.normalize("NFC").trim();
    } catch {
      /* cut off or malformed: show it as it is */
    }
  }
  return body.normalize("NFC");
}

/**
 * The supplier says this product no longer exists. Deliberately needs their
 * words: a bare 404 can also mean a wrong supplier address, and must not hide
 * the store one product at a time.
 */
export function isProductGoneError(raw: string): boolean {
  const msg = supplierMessage(raw);
  return (
    /(product|item|listing)\b.{0,30}(not exist|not found|no longer|been removed|been deleted)/i.test(msg) ||
    /sản phẩm.{0,30}(không tồn tại|không tìm thấy|đã bị xóa|đã bị xoá|ngừng bán)/i.test(msg) ||
    // "Sản phẩm" = product: a 404 about the product itself.
    (/^Supplier HTTP 404:/.test(raw) && /^sản phẩm/i.test(msg))
  );
}

/**
 * The supplier has fewer left than we asked for. AcctShop says this in
 * Vietnamese: "Số lượng còn lại trong hệ thống không đủ" (the quantity left in
 * the system isn't enough). "Số dư không đủ" is a different thing (our balance
 * with them is too low) and must not match here.
 */
export function isOutOfStockError(raw: string): boolean {
  const msg = supplierMessage(raw);
  return (
    /out of stock|sold out|(not enough|insufficient)\s+(stock|quantity|items?|accounts?)|(stock|quantity).{0,30}(not enough|insufficient|exceeds?)/i.test(msg) ||
    // "Số lượng" = quantity, "hết hàng" = out of stock, "kho" = stock room.
    // (kho must be a word of its own: "tài khoản", account, starts with it too.)
    (/số lượng.{0,60}không (còn )?đủ|không đủ số lượng|hết hàng|(?<!\p{L})kho(?!\p{L}).{0,30}(không đủ|đã hết)/iu.test(msg) &&
      !isInsufficientBalanceError(msg))
  );
}

/** Short wording for the admin's order list. */
export function adminSupplierError(raw: string): string {
  if (isProductGoneError(raw)) return "Product no longer available";
  if (isOutOfStockError(raw)) return "Out of stock";
  if (isInsufficientBalanceError(raw)) return "Insufficient balance";
  const msg = supplierMessage(raw);
  if (!msg || msg.startsWith("{") || msg.startsWith("<")) {
    const code = raw.match(/^Supplier HTTP (\d+)/)?.[1];
    return code ? `Supplier error (${code})` : "Unexpected supplier response";
  }
  return msg.length > 100 ? `${msg.slice(0, 100)}…` : msg;
}

/** True when a supplier error message means "no money left with them". */
export function isInsufficientBalanceError(message: string): boolean {
  const msg = supplierMessage(message);
  return (
    /insufficient\s+balance|not\s+enough\s+balance|top\s*up/i.test(msg) ||
    // "Số dư không đủ" is Vietnamese for "balance not enough".
    /số dư.{0,40}không (còn )?đủ/iu.test(msg)
  );
}
