import { jpegPdf, type PdfPage } from '@/lib/jpeg-pdf';
import styles from './print-sheet.module.css';

// An iPhone's print has no "Save as PDF" one finds: there, "Descargar PDF" makes the file itself, as pictures of the
// sheets (#635). Android and computers print as before. The print pop-up's PDF and PNG are made the same way.

// A4 in points, the sheet upright or lying down.
const A4_SHORT = 595.28;
const A4_LONG = 841.89;
// About 290 dpi: sharp on paper, and within the 16.7 million pixels an iPhone allows a picture.
const SCALE = 3;
const JPEG_QUALITY = 0.92;

async function drawSheet(sheet: HTMLElement) {
  // Loaded only when a file is made.
  const { domToCanvas } = await import('modern-screenshot');
  // Its real size, not the phone's scaled-down view (useSheetZoom).
  return domToCanvas(sheet, {
    scale: SCALE,
    width: sheet.offsetWidth,
    height: sheet.offsetHeight,
    style: { transform: 'none', margin: '0', boxShadow: 'none' },
    // The library drops a transform-origin that matches a bare element's: the copies on a half or quarter sheet need theirs.
    onCloneEachNode: (node) => {
      if (node instanceof HTMLElement && node.classList.contains(styles.cell)) node.style.transformOrigin = 'top left';
    },
  });
}

const canvasBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality));

/** The sheet as a JPEG for the PDF and, with `withPng`, as a PNG picture. */
async function sheetPictures(sheet: HTMLElement, withPng: boolean) {
  const canvas = await drawSheet(sheet);
  const { width, height } = canvas;
  try {
    const jpeg = await canvasBlob(canvas, 'image/jpeg', JPEG_QUALITY);
    const png = withPng ? await canvasBlob(canvas, 'image/png') : null;
    if (!jpeg || (withPng && !png)) throw new Error('The sheet could not be drawn');
    return { jpeg, png, width, height };
  } finally {
    // Freed now, not whenever Safari gets to it: a long selección's pictures would pass its memory limit for pictures.
    canvas.width = canvas.height = 0;
  }
}

interface SheetFiles {
  pdf: File;
  png?: File;
}

/** The sheets as a PDF file and, with `withPng`, the first one as a picture; named after the page as the browser's own "Save as PDF" does. */
export async function sheetFiles(sheets: HTMLElement[], withPng = false): Promise<SheetFiles> {
  const pages: PdfPage[] = [];
  let png: Blob | null = null;
  // One at a time: a phone holds one big picture in memory at once.
  for (const [index, sheet] of sheets.entries()) {
    const pictures = await sheetPictures(sheet, withPng && index === 0);
    png ??= pictures.png;
    const isLyingDown = sheet.offsetWidth > sheet.offsetHeight;
    pages.push({
      jpeg: new Uint8Array(await pictures.jpeg.arrayBuffer()),
      width: pictures.width,
      height: pictures.height,
      pageWidth: isLyingDown ? A4_LONG : A4_SHORT,
      pageHeight: isLyingDown ? A4_SHORT : A4_LONG,
    });
  }
  const name = document.title.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'baifo';
  return {
    pdf: new File([jpegPdf(pages)], `${name}.pdf`, { type: 'application/pdf' }),
    png: png ? new File([png], `${name}.png`, { type: 'image/png' }) : undefined,
  };
}

/** The sheets as a PDF file. */
export const sheetsPdf = async (sheets: HTMLElement[]) => (await sheetFiles(sheets)).pdf;
