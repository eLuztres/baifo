// Moved here from the print page's phone-pdf.ts: the print pop-up hands over its files too.

/** iPhones and iPads; an iPad says it is a Mac, only one with a touch screen. */
export const isApplePhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** On an iPhone the share menu (Save to Files, Save Image, Print, WhatsApp) with the file; elsewhere a download. */
export async function handOverFile(file: File) {
  if (isApplePhone() && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
