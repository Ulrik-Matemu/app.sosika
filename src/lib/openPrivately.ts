/**
 * Opens a link whose address holds personal data (a phone number or order id in
 * a WhatsApp message). Use it from a button, not an <a href>: Google Analytics
 * can record the full address of any outbound link that is clicked.
 */
export function openPrivately(url: string): void {
  if (url.startsWith("tel:")) {
    window.location.href = url;
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}
