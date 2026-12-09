'use client';

import { useState } from 'react';
import Image from 'next/image';
import { ArrowLeft, Printer } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { type Locale, type TranslationKey } from '@/lib/i18n-core';
import { photoName, PRINT_COPIES, type PrintCopies } from '@/lib/print';
import { getShownPicture } from './shown-picture';
import { cn } from '@/lib/utils';
import PhotoLanguageChoice, { CHOICE_TILE, choiceHint, useShopLanguages } from './photo-language-choice';
import PrintActions from './print-actions';

interface PrintButtonProps {
  slug: string;
  label: string;
  /** The listing's printable media (printableMedia), in order: one of them is printed. */
  photos: string[];
  className?: string;
}

const COPY_LABELS: Record<PrintCopies, TranslationKey> = {
  1: 'PRINT_COPIES_1',
  2: 'PRINT_COPIES_2',
  4: 'PRINT_COPIES_4',
};

/** Asks how many copies go on a sheet, then which photo and language (only when there is a choice), then PDF, PNG or print. */
export default function PrintButton({ slug, label, photos, className }: PrintButtonProps) {
  const { t, locale } = useI18n();
  const [copies, setCopies] = useState<PrintCopies | null>(null);
  const [hasChosenPhotoAndLang, setHasChosenPhotoAndLang] = useState(false);
  const [photo, setPhoto] = useState(0);
  const [lang, setLang] = useState<Locale>(locale);
  const languages = useShopLanguages();
  const hasPhotoChoice = photos.length > 1;
  const hasLangChoice = languages.length > 1;
  const hasSecondStep = hasPhotoChoice || hasLangChoice;
  const step = !copies ? 1 : hasSecondStep && !hasChosenPhotoAndLang ? 2 : 3;
  const stepCount = hasSecondStep ? 3 : 2;
  const sheetHref = `/imprimir/${slug}?copias=${copies}${hasPhotoChoice ? `&foto=${encodeURIComponent(photoName(photos[photo]))}` : ''}&lang=${lang}`;
  const hint: TranslationKey = step === 1 ? 'PRINT_CHOOSE_HINT' : step === 2 ? choiceHint(hasPhotoChoice, hasLangChoice) : 'PRINT_CHOOSE_ACTION';
  const chosen = [languages.find((option) => option.id === lang)?.name, hasPhotoChoice && `${t('PRINT_PHOTO')} ${photo + 1}`].filter(Boolean).join(' · ');
  const goBack = () => (step === 3 && hasSecondStep ? setHasChosenPhotoAndLang(false) : setCopies(null));

  // Every opening starts over, in the language the site is shown in.
  const startOver = (isOpen: boolean) => {
    if (!isOpen) return;
    setCopies(null);
    setHasChosenPhotoAndLang(false);
    // The picture on screen, as on Share: the first of all the pictures may be another language's.
    setPhoto(Math.max(0, photos.indexOf(getShownPicture())));
    setLang(locale);
  };

  return (
    <Dialog onOpenChange={startOver}>
      <DialogTrigger asChild>
        <Button variant='ghost' size='icon' aria-label={label} title={label} className={cn('size-10 shrink-0 rounded-full text-muted-foreground hover:text-primary', className)}>
          <Printer className='size-5' />
        </Button>
      </DialogTrigger>
      <DialogContent className='w-[calc(100%-2rem)] max-w-md rounded-3xl p-4 sm:p-6'>
        {step > 1 && (
          <Button variant='ghost' size='icon' onClick={goBack} aria-label={t('PRINT_STEP_BACK')} className='absolute left-3 top-3 size-8 rounded-full sm:left-4 sm:top-4'>
            <ArrowLeft className='size-5' />
          </Button>
        )}
        <DialogHeader>
          <DialogTitle className={cn('px-8 font-display text-2xl', step === 1 && 'sm:pl-0')}>{t('PRINT_CHOOSE_TITLE')}</DialogTitle>
          <DialogDescription className={cn(step > 1 && 'sm:pl-8')}>{t(hint)}</DialogDescription>
        </DialogHeader>
        {step === 1 && (
          <div key='copies' className='grid grid-cols-3 gap-1.5 duration-200 animate-in fade-in sm:gap-3'>
            {PRINT_COPIES.map((count, index) => (
              // Coming back from a later step, focus starts here again.
              <button key={count} type='button' onClick={() => setCopies(count)} autoFocus={index === 0} className={cn(CHOICE_TILE, 'flex flex-col items-center p-1 pb-2 text-center sm:p-1.5 sm:pb-2.5')}>
                <Image src={`/brand/print/per-sheet-${count}.webp`} alt='' width={160} height={160} className='aspect-square w-full rounded-xl bg-muted/70' />
                <span className='mt-2 text-sm font-bold'>{count}</span>
                <span className='flex min-h-[2lh] items-start text-[11px] leading-tight text-muted-foreground text-balance sm:min-h-0 sm:text-xs'>{t(COPY_LABELS[count])}</span>
              </button>
            ))}
          </div>
        )}
        {step === 2 && (
          <div key='photo-and-language' className='flex flex-col gap-4 duration-200 animate-in fade-in slide-in-from-right-6'>
            <PhotoLanguageChoice photos={photos} photo={photo} onPhotoChange={setPhoto} lang={lang} onLangChange={setLang} />
            <Button size='lg' autoFocus onClick={() => setHasChosenPhotoAndLang(true)} className='h-12 w-full rounded-full text-base font-bold'>
              {t('PRINT_NEXT')}
            </Button>
          </div>
        )}
        {step === 3 && copies && (
          <div key='actions' className='flex flex-col gap-3 duration-200 animate-in fade-in slide-in-from-right-6'>
            <div className='flex items-center gap-3 rounded-2xl bg-muted/40 p-2'>
              <Image src={`/brand/print/per-sheet-${copies}.webp`} alt='' width={48} height={48} className='size-12 shrink-0 rounded-lg bg-muted/70' />
              <div className='min-w-0 text-sm'>
                <p className='font-bold'>{t(COPY_LABELS[copies])}</p>
                <p className='truncate text-muted-foreground'>{chosen}</p>
              </div>
            </div>
            <PrintActions key={sheetHref} sheetHref={sheetHref} />
          </div>
        )}
        <div aria-hidden className='flex justify-center gap-1.5'>
          {Array.from({ length: stepCount }, (_, index) => (
            <span key={index} className={cn('h-1 w-5 rounded-full', index < (step === 3 ? stepCount : step) ? 'bg-primary' : 'bg-muted')} />
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
