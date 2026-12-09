'use client';

import { useEffect, useRef, useState, type ComponentType } from 'react';
import { FileDown, ImageDown, Loader2, Printer } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { handOverFile, isApplePhone } from '@/lib/hand-over-file';
import { PRINT_FRAME, type PrintFrameMessage } from '@/lib/print';
import { cn } from '@/lib/utils';

interface PrintActionsProps {
  /** The print page with the chosen copies, photo and language. */
  sheetHref: string;
}

interface SheetFiles {
  pdf: File;
  png: File;
}

interface PrintAction {
  key: string;
  Icon: ComponentType<{ className?: string }>;
  label: string;
  hint: string;
  ariaLabel?: string;
  isReady: boolean;
  run: () => void;
  isMain?: boolean;
}

// Without its files by then, the frame has failed: the buttons open the print page instead, as before. Once its page has
// loaded, the sheet says it's ready within a second or two; a missing or broken page never does.
const FRAME_TIMEOUT_MS = 30_000;
const LOADED_TIMEOUT_MS = 8_000;

// Android browsers print the whole page, not the frame: there Print opens the print page, as before.
const isAndroid = () => /Android/.test(navigator.userAgent);

/** The print page hidden in a frame: it says when its sheet can print and hands over the sheet as a PDF and a PNG. */
function usePrintFrame() {
  const frame = useRef<HTMLIFrameElement>(null);
  const [isSheetReady, setIsSheetReady] = useState(false);
  const [files, setFiles] = useState<SheetFiles>();
  const [hasFailed, setHasFailed] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);

  useEffect(() => {
    const listen = ({ data, origin, source }: MessageEvent<PrintFrameMessage>) => {
      if (origin !== window.location.origin || source !== frame.current?.contentWindow || data?.kind !== PRINT_FRAME) return;
      if (data.state === 'ready') setIsSheetReady(true);
      else if (data.state === 'files') setFiles({ pdf: data.pdf, png: data.png });
      else setHasFailed(true);
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, []);

  useEffect(() => {
    if (files) return;
    const timer = setTimeout(() => setHasFailed(true), hasLoaded && !isSheetReady ? LOADED_TIMEOUT_MS : FRAME_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [files, hasLoaded, isSheetReady]);

  // Once failed it stays so: files arriving late don't change the buttons under one's finger.
  return { frame, onLoad: () => setHasLoaded(true), isSheetReady, files, hasFailed };
}

/** PDF, PNG or print, straight from the print pop-up: the files are made while the buttons show. */
export default function PrintActions({ sheetHref }: PrintActionsProps) {
  const { t } = useI18n();
  const { frame, onLoad, isSheetReady, files, hasFailed } = usePrintFrame();
  // An iPhone prints through the share menu with the PDF, as its print page does (phone-pdf.ts).
  const isPhone = isApplePhone();
  const pageHref = `${sheetHref}&imprimir=1`;
  const openPage = () => window.location.assign(pageHref);
  const actions: PrintAction[] = [
    { key: 'pdf', Icon: FileDown, label: 'PDF', hint: t('PRINT_DOWNLOAD'), ariaLabel: t('PRINT_DOWNLOAD_PDF'), isReady: !!files, run: () => files && handOverFile(files.pdf) },
    { key: 'png', Icon: ImageDown, label: 'PNG', hint: t('PRINT_DOWNLOAD'), ariaLabel: t('PRINT_DOWNLOAD_PNG'), isReady: !!files, run: () => files && handOverFile(files.png) },
    {
      key: 'print',
      Icon: Printer,
      label: t('PRINT'),
      hint: t('PRINT_NOW_HINT'),
      isReady: isPhone ? !!files : isAndroid() || isSheetReady,
      run: () => (isPhone ? files && handOverFile(files.pdf) : isAndroid() ? openPage() : frame.current?.contentWindow?.print()),
      isMain: true,
    },
  ];

  return (
    <>
      <div className='grid grid-cols-3 gap-2'>
        {actions.map(({ key, Icon, label, hint, ariaLabel, isReady, run, isMain }) => {
          const isWaiting = !isReady && !hasFailed;
          const className = cn(
            'flex min-h-24 min-w-0 flex-col items-center justify-center gap-1 rounded-2xl border-2 px-1 py-2.5 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
            isMain ? 'border-primary bg-primary text-primary-foreground hover:bg-primary/90' : 'border-border bg-muted/40 hover:border-primary hover:bg-primary/10',
            isWaiting && 'cursor-wait opacity-70'
          );
          const content = (
            <>
              {isWaiting ? <Loader2 className={cn('size-8 animate-spin', !isMain && 'text-primary')} /> : <Icon className={cn('size-8', !isMain && 'text-primary')} />}
              <span className='text-base font-bold leading-tight'>{label}</span>
              <span className={cn('w-full hyphens-auto text-xs leading-tight', isMain ? 'text-primary-foreground/80' : 'text-muted-foreground')}>{hint}</span>
            </>
          );
          // The frame failed: the print page as before, where the browser prints or saves the PDF.
          const tap = () => (isReady ? run() : hasFailed && openPage());
          return (
            <button key={key} type='button' onClick={tap} aria-disabled={isWaiting} aria-busy={isWaiting} aria-label={ariaLabel} autoFocus={isMain} className={className}>
              {content}
            </button>
          );
        })}
      </div>
      {/* On screen but unseen: a frame out of sight may get no time to draw. inert keeps it out of reach of taps, keys and screen readers. */}
      <iframe ref={frame} src={`${sheetHref}&marco=1`} onLoad={onLoad} title='' aria-hidden inert tabIndex={-1} className='pointer-events-none absolute inset-0 -z-10 size-full border-0 opacity-0' />
    </>
  );
}
