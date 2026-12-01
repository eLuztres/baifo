import { shareAdminListing } from '@/lib/marketplace/admin.actions';

/** Opens the admin's WhatsApp with the person's private link. Returns the error to show, or '' once it opened. */
export async function sendToPerson(listingId: string) {
  // The tab opens on the tap itself, or the browser blocks it as a popup once the link arrives.
  const tab = window.open('', '_blank');
  const result = await shareAdminListing(listingId);
  if (!(result.success && 'url' in result && result.url)) {
    tab?.close();
    return result.message;
  }
  if (tab) tab.location.href = result.url;
  else window.location.assign(result.url);
  return '';
}
