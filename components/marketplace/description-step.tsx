'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { flushSync } from 'react-dom';
import { useI18n } from '@/components/i18n-provider';
import { aiErrorText } from '@/lib/ai-errors';
import { CalendarPlus, Check, ChevronDown, Globe, Loader2, Mail, MessageCircle, RotateCw, Save, Send, Sparkles, Trash2, X } from 'lucide-react';
import InstagramIcon from '@/components/shared/icons/instagram-icon';
import VoiceInputButton from '@/components/shared/voice-input-button';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useRouter } from 'next/navigation';
import DeleteDialog from '@/components/shared/delete-dialog';
import {
  deleteAdminListing,
  translateListingText,
  describeAdminListing,
  draftAdminListingText,
  enableAdminListing,
  extendAdminListing,
  getAdminListing,
  hideAdminListing,
  markAdminListingSold,
  publishAdminListing,
  restoreAdminListingText,
  retryAdminListing,
  saveAdminListingPictures,
  setAdminListingEnd,
  updateAdminListing,
  type AdminListing,
} from '@/lib/marketplace/admin.actions';
import { adminPreviewSlug } from '@/lib/marketplace/preview-slug';
import { fillText, type AdminTexts } from '@/lib/marketplace/admin-texts';
import { CLEAN_CONTACT, CONTACT_EXTRAS, webLabel, type ContactExtra, type ListingContacts } from '@/lib/marketplace/contact-ways';
import { findPhoneInText } from '@/lib/marketplace/phone-in-text';
import { sellerIdentity } from '@/lib/marketplace/seller';
import type { ListingTexts, TextMode } from '@/lib/marketplace/text-versions';
import { DEFAULT_PRICE_MODES, MAX_LISTING_DESCRIPTION_LENGTH, MAX_LISTING_TITLE_LENGTH, PRICE_MODES, type PriceMode } from '@/lib/constants';
import { cn } from '@/lib/utils';
import { isVideoUrl, pictureOf } from '@/lib/video';
import { PICTURE_MOTIONS, toPictureMotion, type PictureMotion } from '@/lib/picture-motion';
import MovingPictures from '@/components/shared/product/moving-pictures';
import { fromShopDateTime, toShopDateTime } from '@/lib/event-date';
import { isScheduled } from '@/lib/marketplace/schedule';
import type { Locale } from '@/lib/i18n-core';
import { nextEventStart, repeatOf, toRepeat, type RepeatInput } from '@/lib/event-repeat';
import AddressInput from './address-input';
import EventRepeatFields from './event-repeat-fields';
import { sendToPerson } from './send-to-person';
import TagInput from './tag-input';
import type { EditorLanguage, EditorTag, MercadilloOption, PartnerEditor, ScoutOption, TagOption } from './editor-types';
import { PARTNER_PANEL_PATH } from '@/lib/partner-paths';

interface DescriptionStepProps {
  listing: AdminListing;
  /** The shop's other languages, which the text is translated into. */
  languages: EditorLanguage[];
  /** The shop's own language, the first tab of the texts. */
  shopLanguage: EditorLanguage;
  /** The Mercadillos it can join, on "Más". */
  mercadillos: MercadilloOption[];
  /** The señaladores to pick from, on "Más". */
  scouts: ScoutOption[];
  /** The shop's etiquetas to offer under the texts. */
  tagOptions: TagOption[];
  /** How many etiquetas a listing can have (MAX_LISTING_TAGS). */
  maxTags: number;
  /** How many days a listing stays online by default (LISTING_DAYS). */
  listingDays: number;
  /** The AI is making or changing a picture: nothing is saved until it's done. */
  isAiOnPictures: boolean;
  /** Photos or videos still uploading in Fotos: they are saved once there. */
  isUploadingPictures: boolean;
  texts: AdminTexts;
  /** The listing as it is after sending: the AI writes it now. */
  /** isForPerson: "Enviar a la persona", the listing waits for their OK instead of going online. */
  onSent: (listing: AdminListing, isForPerson?: boolean) => void;
  /** "Reenviar": the link went to the person again, so the listing waits for their OK. */
  onResent: (listing: AdminListing) => void;
  /** The step the workspace's bar shows: 0 the pictures (only the finish button here), 1 the description, 2 the contact. */
  step: number;
  /** Opens the step where something is missing. */
  onStep: (step: number) => void;
  /** A partner in its panel: its own contact to start from and no OK to confirm, no selecciones, dates or sending. */
  partner?: PartnerEditor;
}

/** Steps 2 and 3: everything the admin knows about the item in one text, then the person's contact; the AI turns it into the listing. */
export default function DescriptionStep({ listing, languages, shopLanguage, mercadillos, scouts, tagOptions, maxTags, listingDays, isAiOnPictures, isUploadingPictures, texts, onSent, onResent, step, onStep, partner }: DescriptionStepProps) {
  const isOnContact = step === 2;
  const isService = listing.type === 'SERVICE';
  const isEvent = listing.type === 'EVENT';
  // "Ofrezco | Busco" on an Anuncio: the admin says it, the AI doesn't guess it.
  const [isWanted, setIsWanted] = useState(listing.type === 'WANTED');
  // A search's price usually is its top budget, an offer's a set price; one the admin typed stays.
  const chooseWanted = (wanted: boolean) => {
    setIsWanted(wanted);
    if (!price) setPriceMode(wanted ? 'UP_TO' : 'FIXED');
  };
  // An existing listing (online, hidden, sold, waiting …) is edited with the same steps and saved, not published.
  const isEditing = listing.status !== 'COLLECTING' && listing.status !== 'PROCESSING';
  const router = useRouter();
  const savedPhone = isEditing && /^\d+$/.test(listing.seller.waId) ? `+${listing.seller.waId}` : '';
  const [sellerPhone, setSellerPhone] = useState(savedPhone || (!isEditing && partner?.contactPhone ? `+${partner.contactPhone}` : ''));
  // WhatsApp is one way of several: a new listing starts with it, an existing one keeps it only if it has a number.
  const [hasWhatsapp, setHasWhatsapp] = useState(!isEditing || Boolean(sellerPhone));
  const sentPhone = hasWhatsapp ? sellerPhone.trim() : '';
  // "Enviar por WhatsApp" belongs to the contact: only there, with a number, and not while the AI writes.
  const isSendShown = isOnContact && listing.status === 'COLLECTING' && hasWhatsapp && !partner;
  // The name visitors see now: only a changed name is saved on the listing.
  const shownSellerName = isEditing ? (sellerIdentity(listing).name ?? '') : '';
  // A partner's new listing carries its mercadillo's name.
  const [sellerName, setSellerName] = useState(shownSellerName || (!isEditing && partner?.name.slice(0, 30)) || '');
  // Email, web and Instagram besides the WhatsApp: the ones chosen in "Cómo contactar" get a field.
  const [contacts, setContacts] = useState<ListingContacts>({
    email: listing.contactEmail ?? '',
    web: listing.contactWeb ? webLabel(listing.contactWeb) : '',
    instagram: listing.contactInstagram ? `@${listing.contactInstagram}` : '',
  });
  const [chosenContacts, setChosenContacts] = useState<ContactExtra[]>(() => CONTACT_EXTRAS.filter((kind) => contacts[kind]));
  const [checkedContacts, setCheckedContacts] = useState<ContactExtra[]>([]);
  const toggleContact = (kind: ContactExtra) => setChosenContacts((current) => (current.includes(kind) ? current.filter((chosen) => chosen !== kind) : [...current, kind]));
  const isContactWrong = (kind: ContactExtra) => !CLEAN_CONTACT[kind](contacts[kind]);
  // An unchosen way is saved empty, so taking it away removes it from the listing.
  const sentContacts = () => Object.fromEntries(CONTACT_EXTRAS.map((kind) => [kind, chosenContacts.includes(kind) ? contacts[kind] : ''])) as ListingContacts;
  const descriptionInput = useRef<HTMLTextAreaElement>(null);
  // How "Crear descripción" treats the words: improved, corrected (the default) or only translated; always into every language.
  const [textMode, setTextMode] = useState<TextMode>(listing.title ? (listing.textMode as TextMode) : 'corrected');
  const isOriginal = textMode === 'original';
  // The texts in every language, as the admin writes or edits them; a person's own words (WhatsApp) start in the shop's.
  const textLanguages = [shopLanguage, ...languages];
  const [draft, setDraft] = useState<ListingTexts>(() =>
    listing.title
      ? { ...(listing.translations as ListingTexts), [shopLanguage.id]: { title: listing.title, description: listing.description ?? '', short: listing.shortTitle ?? '' } }
      : listing.rawText
        ? { [shopLanguage.id]: { title: listing.originalTitle ?? '', description: listing.rawText } }
        : {}
  );
  // Complete: a title and a description in every shop language, the AI's or the admin's own.
  const isTextsComplete = (made: ListingTexts) => textLanguages.every(({ id }) => Boolean(made[id]?.title.trim() && made[id]?.description.trim()));
  const ownText = draft[shopLanguage.id];
  const hasOwnText = Boolean(ownText?.title.trim() && ownText?.description.trim());
  const [isDrafting, setIsDrafting] = useState(false);
  const [textLanguage, setTextLanguage] = useState(shopLanguage.id);
  const shownText = draft[textLanguage] ?? { title: '', description: '' };
  const setShownText = (name: 'title' | 'description') => (value: string) =>
    setDraft((current) => ({ ...current, [textLanguage]: { ...(current[textLanguage] ?? { title: '', description: '' }), [name]: value } }));
  // Spoken words land after what is there, where they can still be corrected; past the limit they're cut, like typing.
  const addSpokenText = (name: 'title' | 'description') => (text: string) =>
    setDraft((current) => {
      const shown = current[textLanguage] ?? { title: '', description: '' };
      if (shown[name].length >= TEXT_LIMITS[name]) return current;
      const added = shown[name].trim() ? `${shown[name].trimEnd()} ${text}` : text;
      return { ...current, [textLanguage]: { ...shown, [name]: added.slice(0, TEXT_LIMITS[name]) } };
    });
  // The words the listing is made from: the selected tab's, the base for every other language.
  const notes = shownText.description;
  // Optional: a kind of price and its amount; an event only has its entry.
  const [priceMode, setPriceMode] = useState<PriceMode>(listing.priceMode ?? DEFAULT_PRICE_MODES[listing.type]);
  const [price, setPrice] = useState(listing.price ?? '');
  // An event's date ("2026-11-29T19:00" on the island's clock) and place; "Crear descripción" fills empty ones from the words.
  // A repeating event's field holds its first date, where the rule starts; the listing shows the next one.
  const savedRepeat = repeatOf(listing);
  const [startsAt, setStartsAt] = useState(() => {
    const shown = savedRepeat ? listing.repeatStart : listing.startsAt;
    return shown ? toShopDateTime(shown) : '';
  });
  const [isRepeating, setIsRepeating] = useState(Boolean(savedRepeat));
  // Kept while "Se repite" is unticked, so ticking it again brings the same choices back.
  const [repeat, setRepeat] = useState<RepeatInput>(() =>
    savedRepeat
      ? { frequency: savedRepeat.frequency, weekdays: savedRepeat.weekdays, monthlyBy: savedRepeat.monthlyBy, until: savedRepeat.until ?? '', changes: savedRepeat.changes }
      : { frequency: 'weekly', weekdays: [], monthlyBy: 'weekday', until: '', changes: {} }
  );
  const sentRepeat = isEvent && isRepeating ? repeat : null;
  // Unticked, the field keeps the next date instead of the first, which may be long past.
  const toggleRepeat = (isOn: boolean) => {
    const first = !isOn && startsAt ? fromShopDateTime(startsAt) : null;
    const next = first && nextEventStart(toRepeat(first, repeat));
    if (next) setStartsAt(toShopDateTime(next));
    setIsRepeating(isOn);
  };
  const [address, setAddress] = useState(listing.address ?? '');
  // "Más": Online goes live on Publicar, Oculto keeps it ready; an Anuncio shows until the end of "Online hasta".
  const [isHidden, setIsHidden] = useState(false);
  // Only an online listing keeps its end; one coming back (e.g. expired today) gets a whole new period.
  const savedOnlineUntil = isEditing && listing.status === 'LIVE' && listing.expiresAt ? toShopDateTime(new Date(listing.expiresAt)).slice(0, 10) : null;
  // A repeating event: a normal period (the one it has, when it repeated already), or until its last day if sooner.
  const periodEnd = (savedRepeat && savedOnlineUntil) || toShopDateTime(new Date(Date.now() + listingDays * 86_400_000)).slice(0, 10);
  const repeatingOnlineUntil = repeat.until && repeat.until < periodEnd ? repeat.until : periodEnd;
  const [onlineUntil, setOnlineUntil] = useState(() => savedOnlineUntil ?? toShopDateTime(new Date(Date.now() + listingDays * 86_400_000)).slice(0, 10));
  // Editing: the state it should end in, from the ones that fit where it is now.
  const [targetStatus, setTargetStatus] = useState(listing.status);
  // "Online desde": a later day keeps a listing that isn't online yet waiting for the nightly run; today: online at once.
  const today = toShopDateTime(new Date()).slice(0, 10);
  const [publishOn, setPublishOn] = useState(() => (isScheduled(listing) ? toShopDateTime(new Date(listing.publishAt!)).slice(0, 10) : today));
  const canSchedule = isEditing ? listing.status === 'IN_REVIEW' && targetStatus === 'IN_REVIEW' : !isHidden;
  const isLater = publishOn > today;
  const [mercadilloIds, setMercadilloIds] = useState(listing.mercadilloIds);
  // A "Solo aquí" selección (e.g. the day's phrase) takes one a day: choosing it fills in its next free day, if none is set.
  const toggleMercadillo = (id: string) => {
    const nextFreeDay = mercadillos.find((mercadillo) => mercadillo.id === id)?.nextFreeDay;
    if (!mercadilloIds.includes(id) && nextFreeDay && canSchedule && !isLater) setPublishOn(nextFreeDay);
    setMercadilloIds((current) => (current.includes(id) ? current.filter((chosen) => chosen !== id) : [...current, id]));
  };
  const [scoutId, setScoutId] = useState(listing.scoutId ?? '');
  const [pictureMotion, setPictureMotion] = useState<PictureMotion>(toPictureMotion(listing.pictureMotion));
  const motionPictures = (listing.images.length > 0 ? listing.images : listing.rawImages).filter((image) => !isVideoUrl(image));
  const [tags, setTags] = useState<EditorTag[]>(() => listing.tags);
  // In a "Solo aquí" selección, chosen or through an etiqueta: it never ends, and may be the shop's own, with no person to reach.
  const isApartChosen = mercadillos.some(
    (mercadillo) => mercadillo.isApart && (mercadilloIds.includes(mercadillo.id) || tags.some((tag) => tag.id && mercadillo.tagIds?.includes(tag.id)))
  );
  const statusChoices: AdminListing['status'][] = listing.status === 'LIVE' ? ['LIVE', 'HIDDEN', 'SOLD'] : [listing.status, 'LIVE'];
  const statusName = (status: AdminListing['status']) =>
    status === 'SOLD' && listing.type !== 'PRODUCT'
      ? texts[`status_SOLD_${listing.type}`]
      : status === 'IN_REVIEW' && canSchedule && isLater
        ? texts.status_SCHEDULED
        : texts[`status_${status}`];
  const willBeLive = isEditing ? targetStatus === 'LIVE' : !isHidden;
  const { t, locale } = useI18n();
  const [error, setError] = useState('');
  const errorBox = useRef<HTMLDivElement>(null);
  // The message sits by the button, which can be below the screen after the step changed.
  useEffect(() => {
    if (error) errorBox.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [error]);
  const [isPending, startTransition] = useTransition();
  // "Reenviar", in the admin's editor only: a listing sent before, or whose link ran out, goes to the saved number again.
  // Not a paid one that ended: its link stays open to renew.
  const canResend = isEditing && !partner && Boolean(savedPhone) && (listing.status === 'AWAITING_PAYMENT' || (listing.status === 'EXPIRED' && !listing.paidAt));
  const [isResent, setIsResent] = useState(false);
  const resend = () =>
    startTransition(async () => {
      const message = await sendToPerson(listing.id);
      if (message) return setError(message);
      setError('');
      setIsResent(true);
      // Caducado comes back as "Enviado a la persona": Guardar then starts from there.
      setTargetStatus('AWAITING_PAYMENT');
      onResent({ ...listing, status: 'AWAITING_PAYMENT' });
    });
  // Sent: the AI writes the text, and the pictures may still be on their way. The editor comes once both are there.
  const isWriting = listing.status === 'PROCESSING' && !listing.lastError;
  // The AI at work in the editor (texts, etiquetas, pictures): saving now would keep half its work.
  const [isTranslatingTags, setIsTranslatingTags] = useState(false);
  const [isTranscribingTitle, setIsTranscribingTitle] = useState(false);
  const [isTranscribingDescription, setIsTranscribingDescription] = useState(false);
  const isAiWorking = isDrafting || isTranslatingTags || isTranscribingTitle || isTranscribingDescription || isAiOnPictures;
  // The listing as editing began (a new one only once written): pictures are saved as they change, and "Cancelar" puts
  // them back; so is the text of "Crear descripción", put back too.
  const [opened, setOpened] = useState(isEditing ? listing : null);
  useEffect(() => {
    if (isEditing && !opened) setOpened(listing);
  }, [isEditing, opened, listing]);
  const [hasDraftedText, setHasDraftedText] = useState(false);
  // A video without a still doesn't count as a picture.
  const hasNoPhoto = listing.images.length === 0 && !listing.rawImages.some(pictureOf);
  // The person's OK to show their number, confirmed by the admin who creates the listing with them.
  // A partner gives its own number: no one else's OK to confirm.
  const [hasConsent, setHasConsent] = useState(Boolean(partner) || (isEditing && Boolean(listing.consentAt)));
  // A "missing" message is old news as soon as something is filled in.
  useEffect(() => setError(''), [notes, sellerPhone, hasConsent, startsAt, contacts, chosenContacts]);
  const hasText = Boolean(listing.title);
  const placeholder = isService
      ? texts.tellServicePlaceholder
      : isEvent
        ? texts.tellEventPlaceholder
        : isWanted
          ? texts.tellWantedPlaceholder
          : texts.tellPlaceholder;

  // A number already written in the description is most likely the contact; the admin can still change it.
  useEffect(() => {
    if (isOnContact) setSellerPhone((current) => current.trim() || findPhoneInText(notes));
    // Only when the contact opens: typing in the description must not overwrite the number.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnContact]);

  const send = (isForPerson = false) =>
    startTransition(async () => {
      setError('');
      // Buyers always write to the person's own WhatsApp ("through the Corral" is parked, #131).
      // Everything missing in one message, and the first step it is on opens.
      // An existing listing has its texts already; the shop's own listings may stay without a WhatsApp (and so need no OK).
      const isHouseListing = isEditing && !/^\d+$/.test(listing.seller.waId);
      const hasPhone = Boolean(sentPhone);
      const isHouseOwn = isApartChosen && !hasPhone && chosenContacts.length === 0;
      // Texts: every language set, or the AI fills what's missing from the shop language or from the selected tab.
      const hasSomeText = hasOwnText || Boolean(notes.trim());
      const tellMissing = (missing: ({ step: number; text: string } | false)[]) => {
        const shown = missing.filter((item) => item !== false);
        if (shown.length === 0) return false;
        onStep(shown[0].step);
        const items = new Intl.ListFormat(locale).format(shown.map((item) => item.text));
        setError(fillText(isEditing ? texts.missingToSave : texts.missingToPublish, { items }));
        return true;
      };
      setCheckedContacts([...CONTACT_EXTRAS]);
      if (
        tellMissing([
          hasNoPhoto && { step: 0, text: texts.missingPicture },
          !isTextsComplete(draft) && !hasSomeText && { step: 1, text: texts.missingText },
          hasWhatsapp && !hasPhone && !isHouseListing && !isHouseOwn && { step: 2, text: texts.missingPhone },
          !hasWhatsapp && chosenContacts.length === 0 && !isHouseListing && !isHouseOwn && { step: 2, text: texts.missingContactWay },
          chosenContacts.some(isContactWrong) && { step: 2, text: texts.missingContacts },
          !hasConsent && willBeLive && (hasPhone || !isHouseListing) && !isHouseOwn && { step: 2, text: texts.missingConsent },
        ])
      )
        return;
      const filled = await fillMissingTexts();
      if (!filled) return;
      if (
        tellMissing([
          isEvent && !filled.startsAt && { step: 1, text: texts.missingDate },
        ])
      )
        return;
      if (isEditing) return saveChanges(filled);
      const result = await describeAdminListing(listing.id, {
        notes,
        sellerPhone: sentPhone,
        sellerName,
        contacts: sentContacts(),
        textMode,
        hasConsent,
        ...(!isEvent && { isWanted }),
        texts: filled.texts,
        priceMode: isEvent ? 'FIXED' : priceMode,
        price: filled.price,
        ...(isEvent && { startsAt: filled.startsAt, address, repeat: sentRepeat }),
        // Sent to the person, it stays ready, not shown, until they give their OK on their page.
        isHidden: isHidden || isForPerson,
        ...(!isEvent && !isApartChosen && { onlineUntil }),
        publishOn,
        mercadilloIds,
        scoutId,
        tags,
        pictureMotion,
      });
      if (!result.success) return setError(result.message);
      onSent({ ...listing, status: 'PROCESSING', rawText: notes, textMode, lastError: null }, isForPerson);
    });

  // An existing listing: its texts, price and contact, then the state and the end chosen in "Más"; then its page.
  const saveChanges = async (filled: FilledTexts) => {
    const { [shopLanguage.id]: own, ...others } = filled.texts;
    const saved = await updateAdminListing(listing.id, {
      ...(!isEvent && { type: isWanted ? 'WANTED' : listing.type === 'WANTED' ? 'PRODUCT' : listing.type }),
      title: own?.title ?? '',
      shortTitle: own?.short ?? '',
      description: own?.description ?? '',
      translations: Object.fromEntries(
        Object.entries(others as ListingTexts).map(([id, text]) => [id, { title: text?.title ?? '', description: text?.description ?? '', short: text?.short }])
      ),
      priceMode: isEvent ? 'FIXED' : priceMode,
      price: isEvent ? filled.price || '0' : filled.price,
      images: listing.images.length > 0 ? listing.images : listing.rawImages,
      startsAt: isEvent ? filled.startsAt : '',
      repeat: sentRepeat,
      address: isEvent ? address : '',
      textMode,
      mercadilloIds,
      scoutId,
      tags,
      pictureMotion,
      sellerPhone: sentPhone,
      ...(sellerName.trim() !== shownSellerName && { sellerName }),
      contacts: sentContacts(),
      hasConsent: hasConsent && !listing.consentAt,
      ...(listing.status === 'IN_REVIEW' && targetStatus === 'IN_REVIEW' && { publishOn }),
    });
    if (!saved.success) return setError(saved.message);
    const from = listing.status;
    const change =
      targetStatus === from
        ? null
        : targetStatus === 'HIDDEN'
          ? hideAdminListing
          : targetStatus === 'SOLD'
            ? markAdminListingSold
            : from === 'IN_REVIEW' || from === 'AWAITING_PAYMENT'
              ? (id: string) => publishAdminListing(id, 'normal')
              : enableAdminListing;
    const changed = change && (await change(listing.id));
    if (changed && !changed.success) return setError(changed.message);
    if (targetStatus === 'LIVE' && !isEvent && !isApartChosen && onlineUntil !== savedOnlineUntil) await setAdminListingEnd(listing.id, onlineUntil);
    router.push(listingPage(await getAdminListing(listing.id)));
  };

  // Where the listing shows as visitors see it: its page once online, else the admin's preview.
  const listingPage = (shown: AdminListing | null) =>
    partner ? PARTNER_PANEL_PATH : shown?.status === 'LIVE' && shown.product?.slug ? `/product/${shown.product.slug}` : `/product/${adminPreviewSlug(listing.id)}`;

  // "Cancelar": nothing typed is kept, what was saved on the way goes back, and the listing shows as it was.
  const cancelChanges = () =>
    startTransition(async () => {
      if (!opened) return;
      const picturesOf = ({ images, rawImages, aiImages }: AdminListing) => ({ images, rawImages, aiImages });
      if (JSON.stringify(picturesOf(listing)) !== JSON.stringify(picturesOf(opened))) {
        const restored = await saveAdminListingPictures(listing.id, picturesOf(opened));
        if (!restored.success) return setError(restored.message);
      }
      if (hasDraftedText) {
        const { rawText, textMode, originalTitle, type, title, shortTitle, description, translations, textVersions, price, priceMode, startsAt, address, placeId } = opened;
        const restored = await restoreAdminListingText(listing.id, { rawText, textMode, originalTitle, type, title, shortTitle, description, translations, textVersions, price, priceMode, startsAt, address, placeId });
        if (!restored.success) return setError(restored.message);
      }
      router.push(listingPage(listing));
    });

  // "Prolongar 1 mes": an online listing's end moves a month on, saved at once.
  const extendMonth = () =>
    startTransition(async () => {
      const result = await extendAdminListing(listing.id);
      if (!result.success) return setError(result.message);
      const next = await getAdminListing(listing.id);
      if (next?.expiresAt) setOnlineUntil(toShopDateTime(new Date(next.expiresAt)).slice(0, 10));
    });

  // No save first: the listing is gone anyway; the dialog shows how it went.
  const deleteAndLeave = async (id: string) => {
    const result = await deleteAdminListing(id);
    if (result.success) router.push(partner ? PARTNER_PANEL_PATH : '/admin/listings');
    return result;
  };

  // The AI writes the texts now from the selected tab, into every language; a price or etiqueta it read fills an empty one.
  const createDescription = async (): Promise<FilledTexts | null> => {
    if (!notes.trim()) {
      descriptionInput.current?.focus();
      setError(fillText(texts.missingToPublish, { items: texts.missingText }));
      return null;
    }
    setError('');
    // Shown at once: inside Publicar's transition React would hold it until the whole save is done.
    flushSync(() => setIsDrafting(true));
    setHasDraftedText(true);
    const result = await draftAdminListingText(listing.id, {
      notes,
      title: shownText.title,
      language: textLanguage,
      textMode,
      ...(!isEvent && { isWanted }),
      priceMode,
      price,
      ...(isEvent && { startsAt, address }),
      // Also when the call fails, or saving would stay off.
    }).finally(() => setIsDrafting(false));
    if (!('texts' in result && result.texts)) {
      setError(result.message);
      return null;
    }
    setDraft(result.texts);
    // One existing etiqueta at most, and only one the admin hasn't set: the rest are theirs.
    const picked = tagOptions.find((option) => option.id === result.tag);
    if (picked) setTags((current) => (current.some((tag) => tag.id === picked.id) || current.length >= maxTags ? current : [...current, picked]));
    // What the AI read only fills what the admin left empty.
    const filledPrice = price || (result.price && result.priceMode ? result.price : '');
    if (!price && result.price && result.priceMode) {
      setPrice(result.price);
      setPriceMode(result.priceMode);
    }
    if (!startsAt && result.startsAt) setStartsAt(result.startsAt);
    if (!address && result.address) setAddress(result.address);
    return { texts: result.texts, startsAt: startsAt || result.startsAt || '', price: filledPrice };
  };

  // Publicar / Guardar: every language as it is when complete; else the AI translates the missing ones from the shop
  // language, or writes them all from the selected tab when the shop language has no text yet.
  const fillMissingTexts = async (): Promise<FilledTexts | null> => {
    const current = { texts: draft, startsAt, price };
    if (isTextsComplete(draft)) return current;
    if (!hasOwnText) return createDescription();
    flushSync(() => setIsDrafting(true));
    const result = await translateListingText(listing.id, { title: ownText!.title, description: ownText!.description, short: ownText!.short }).finally(() =>
      setIsDrafting(false)
    );
    if (!('translations' in result && result.translations)) {
      setError(result.message);
      return null;
    }
    const translated = result.translations as ListingTexts;
    const isSet = (locale: Locale) => Boolean(draft[locale]?.title.trim() && draft[locale]?.description.trim());
    const texts = { ...draft, ...Object.fromEntries(languages.filter(({ id }) => !isSet(id) && translated[id]).map(({ id }) => [id, translated[id]])) };
    setDraft(texts);
    return { ...current, texts };
  };

  const retry = () =>
    startTransition(async () => {
      await retryAdminListing(listing.id);
      onSent({ ...listing, lastError: null });
    });

  return (
    <>
      <div className='mx-auto flex w-full max-w-xl flex-col gap-4'>
        {/* What the AI is doing, part by part; nothing here blocks the form. */}
        {isWriting && (
          <ul aria-live='polite' className='flex flex-wrap gap-2 text-sm'>
            <WorkState isDone={hasText} label={hasText ? texts.textReady : isOriginal ? texts.translatingNow : texts.writing} />
          </ul>
        )}

        {step === 1 && !isEvent && (
          <div role='radiogroup' aria-label={texts.typeLabel} className='grid grid-cols-2 gap-1 rounded-full border border-border bg-card p-1'>
            {[false, true].map((wanted) => (
              <button
                key={String(wanted)}
                type='button'
                role='radio'
                aria-checked={isWanted === wanted}
                disabled={isWriting}
                onClick={() => chooseWanted(wanted)}
                className={cn(
                  'min-h-11 rounded-full px-3 py-2 text-sm font-medium transition-colors',
                  isWanted === wanted ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {wanted ? texts.wantedLabel : texts.offerLabel}
              </button>
            ))}
          </div>
        )}

        {/* The only place for the text: one tab per language; the selected tab is the base "Crear descripción" works from. */}
        <fieldset hidden={step !== 1} disabled={isDrafting || isTranslatingTags || isWriting} className='space-y-3 rounded-3xl border border-border bg-card p-4 transition-opacity disabled:opacity-50 sm:p-5'>
          <div role='tablist' aria-label={texts.languagesLabel} className='flex flex-wrap gap-1'>
            {textLanguages.map(({ id, label }) => (
              <button
                key={id}
                type='button'
                role='tab'
                aria-selected={id === textLanguage}
                onClick={() => setTextLanguage(id)}
                className={cn(
                  'rounded-full px-3 py-1.5 text-xs font-semibold transition-colors',
                  id === textLanguage ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <div className='space-y-1'>
            <div className='flex items-end justify-between gap-2'>
              <Label htmlFor='draft-title' className='px-1 pb-1 text-xs text-muted-foreground'>
                {texts.titleLabel}
              </Label>
              {/* Invisible once full: no paid transcription for words that can't be added. Kept in place so the field doesn't jump. */}
              {!isWriting && (
                <VoiceInputButton
                  language={textLanguage}
                  onText={addSpokenText('title')}
                  onTranscribing={setIsTranscribingTitle}
                  className={cn('h-9', shownText.title.length >= MAX_LISTING_TITLE_LENGTH && 'invisible')}
                />
              )}
            </div>
            <Input
              id='draft-title'
              value={shownText.title}
              maxLength={MAX_LISTING_TITLE_LENGTH}
              aria-describedby='draft-title-count'
              onChange={(event) => setShownText('title')(event.target.value)}
              className='h-12 rounded-2xl bg-background text-base md:text-base'
            />
            <CharacterCount id='draft-title-count' length={shownText.title.length} max={MAX_LISTING_TITLE_LENGTH} />
          </div>
          <div className='space-y-1'>
            <div className='flex items-end justify-between gap-2'>
              <Label htmlFor='draft-description' className='px-1 pb-1 text-xs text-muted-foreground'>
                {texts.descriptionLabel}
              </Label>
              {!isWriting && (
                <VoiceInputButton
                  language={textLanguage}
                  onText={addSpokenText('description')}
                  onTranscribing={setIsTranscribingDescription}
                  className={cn('h-9', shownText.description.length >= MAX_LISTING_DESCRIPTION_LENGTH && 'invisible')}
                />
              )}
            </div>
            <Textarea
              ref={descriptionInput}
              id='draft-description'
              rows={4}
              value={shownText.description}
              maxLength={MAX_LISTING_DESCRIPTION_LENGTH}
              aria-describedby='draft-description-count'
              onChange={(event) => setShownText('description')(event.target.value)}
              placeholder={placeholder}
              className='field-sizing-content max-h-[40svh] min-h-28 resize-none rounded-2xl bg-background text-base md:text-base'
            />
            <CharacterCount id='draft-description-count' length={shownText.description.length} max={MAX_LISTING_DESCRIPTION_LENGTH} />
          </div>
          {/* In the selected tab's language: chosen or made in it, and translated from it. */}
          <div className='space-y-1'>
            <div className='flex items-baseline justify-between gap-2 px-1 text-xs text-muted-foreground'>
              <Label htmlFor='listing-tags' className='text-xs text-muted-foreground'>
                {texts.tagsLabel}
              </Label>
              <span aria-live='polite'>
                {tags.length}/{maxTags}
              </span>
            </div>
            <TagInput
              id='listing-tags'
              value={tags}
              onChange={setTags}
              options={tagOptions}
              language={textLanguage}
              languages={textLanguages.map(({ id }) => id)}
              max={maxTags}
              isDisabled={isWriting}
              texts={texts}
              onError={setError}
              onTranslating={setIsTranslatingTags}
            />
          </div>
          <div className='grid grid-cols-[minmax(0,1fr)_auto] gap-2'>
            <select aria-label={texts.textModeQuestion} value={textMode} onChange={(event) => setTextMode(event.target.value as TextMode)} className={cn(SELECT_CLASS, 'bg-background')}>
              {(['ai', 'corrected', 'original'] as const).map((mode) => (
                <option key={mode} value={mode}>
                  {texts[`textModeChoice_${mode}`]}
                </option>
              ))}
            </select>
            <Button className='h-12 rounded-full px-4' onClick={createDescription}>
              {isDrafting ? <Loader2 className='animate-spin' /> : <Sparkles />}
              {/* Phones: the word alone, so the choice next to it stays readable. */}
              <span className='min-[400px]:hidden'>{texts.createShort}</span>
              <span className='max-[399px]:hidden'>{texts.createDescription}</span>
            </Button>
          </div>
        </fieldset>

        {step === 1 && (
          <div className='grid grid-cols-2 gap-2'>
            {!isEvent && (
              <div className='space-y-1'>
                <Label htmlFor='price-mode' className='px-1 text-xs text-muted-foreground'>
                  {texts.priceShort}
                </Label>
                <select id='price-mode' value={priceMode} disabled={isWriting} onChange={(event) => setPriceMode(event.target.value as PriceMode)} className={SELECT_CLASS}>
                  {PRICE_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {texts[`priceMode_${mode}`]}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {(isEvent || priceMode !== 'NONE') && (
              <div className={cn('space-y-1', isEvent && 'col-span-2')}>
                <Label htmlFor='price' className='px-1 text-xs text-muted-foreground'>
                  {isEvent ? texts.eventPrice : texts.priceAmount}
                </Label>
                <div className='relative'>
                  <Input
                    id='price'
                    inputMode='decimal'
                    value={price}
                    readOnly={isWriting}
                    onChange={(event) => setPrice(event.target.value)}
                    className='h-12 rounded-2xl bg-card pr-8 text-lg font-semibold text-primary md:text-lg'
                  />
                  <span className='absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground'>€</span>
                </div>
              </div>
            )}
          </div>
        )}

        {step === 1 && isEvent && (
          <div className='grid gap-2 sm:grid-cols-2'>
            {/* The native date and time picker needs the whole width on a phone. */}
            <div className='space-y-1'>
              <Label htmlFor='starts-at' className='px-1 text-xs text-muted-foreground'>
                {isRepeating ? texts.repeatFirstDate : texts.eventStartsLabel}
              </Label>
              <Input id='starts-at' type='datetime-local' value={startsAt} readOnly={isWriting} onChange={(event) => setStartsAt(event.target.value)} className='h-12 rounded-2xl bg-card text-base md:text-base' />
            </div>
            <div className='space-y-1'>
              <Label htmlFor='address' className='px-1 text-xs text-muted-foreground'>
                {texts.addressLabel}
              </Label>
              <AddressInput
                id='address'
                value={address}
                onChange={setAddress}
                placeId={listing.placeId ?? ''}
                placeholder={texts.addressPlaceholder}
                className='h-12 rounded-2xl bg-card text-base md:text-base'
              />
            </div>
            <EventRepeatFields
              start={startsAt}
              isOn={isRepeating}
              onToggle={toggleRepeat}
              value={repeat}
              onChange={setRepeat}
              onStartChange={setStartsAt}
              texts={texts}
              disabled={isWriting}
            />
          </div>
        )}

        {isOnContact && (
          <div className='space-y-4 rounded-3xl border border-border bg-card p-4 sm:p-5'>
            <ContactWaysPicker
              texts={texts}
              chosen={chosenContacts}
              hasWhatsapp={hasWhatsapp}
              isDisabled={isWriting}
              onToggle={toggleContact}
              onToggleWhatsapp={() => setHasWhatsapp((current) => !current)}
            />
            {hasWhatsapp && (
              <div className='space-y-2'>
                <Label htmlFor='seller' className='flex items-center gap-2'>
                  <MessageCircle className='size-4 text-muted-foreground' /> {texts.servicePhoneLabel}
                </Label>
                <div className='flex gap-2'>
                  <Input
                    id='seller'
                    type='tel'
                    value={sellerPhone}
                    readOnly={isWriting}
                    onChange={(event) => setSellerPhone(event.target.value)}
                    placeholder={texts.sellerPlaceholder}
                    className='h-12 min-w-0 flex-1 rounded-2xl bg-background'
                  />
                  {/* Goes to the saved number: a changed one is saved with Guardar first. */}
                  {canResend && (
                    <Button
                      variant='outline'
                      className={cn('h-12 shrink-0 rounded-full px-3', isResent && 'border-primary text-primary')}
                      disabled={isPending || isWriting || sellerPhone.trim() !== savedPhone}
                      onClick={resend}
                    >
                      {/* Only the icon on the narrowest phones, so a long number keeps its room. */}
                      {isResent ? <Check /> : <MessageCircle />} <span className='max-[359px]:sr-only'>{isResent ? texts.resentButton : texts.resendButton}</span>
                    </Button>
                  )}
                </div>
                {/* Wanted ads and events have no seller: the number is the person behind them. */}
                {isResent ? (
                  <p className='text-xs text-primary'>{texts.resendLinkHint}</p>
                ) : (
                  <p className='text-xs text-muted-foreground'>{isService || isWanted ? texts.servicePhoneHint : listing.type === 'EVENT' ? texts.eventPhoneHint : texts.sellerHint}</p>
                )}
                {isWanted && <p className='text-xs text-muted-foreground'>{texts.wantedContactNote}</p>}
              </div>
            )}
            {CONTACT_EXTRAS.filter((kind) => chosenContacts.includes(kind)).map((kind) => (
              <ContactField
                key={kind}
                kind={kind}
                texts={texts}
                value={contacts[kind]}
                isWrong={checkedContacts.includes(kind) && isContactWrong(kind)}
                isDisabled={isWriting}
                onChange={(value) => setContacts((current) => ({ ...current, [kind]: value }))}
                onBlur={() => setCheckedContacts((current) => [...current, kind])}
                onRemove={() => toggleContact(kind)}
              />
            ))}
            <div className='space-y-2'>
              <Label htmlFor='seller-name'>{texts.sellerNameLabel}</Label>
              <Input
                id='seller-name'
                value={sellerName}
                readOnly={isWriting}
                maxLength={30}
                onChange={(event) => setSellerName(event.target.value)}
                placeholder={texts.sellerNamePlaceholder}
                className='h-12 rounded-2xl bg-background'
              />
              <p className='text-xs text-muted-foreground'>{texts.sellerNameHint}</p>
            </div>
            {!partner && (
              <Label className='flex items-start gap-3 rounded-2xl border border-border bg-background p-3 text-sm font-normal leading-5'>
                <Checkbox checked={hasConsent} disabled={isWriting} onCheckedChange={(value) => setHasConsent(value === true)} className='mt-0.5' />
                {texts.consentConfirm}
              </Label>
            )}
          </div>
        )}

        {step === 3 && (
          <div className='space-y-4 rounded-3xl border border-border bg-card p-4 sm:p-5'>
            <div className='space-y-1'>
              <Label htmlFor='listing-state' className='px-1 text-xs text-muted-foreground'>
                {texts.statusLabel}
              </Label>
              {isEditing ? (
                <select id='listing-state' value={targetStatus} onChange={(event) => setTargetStatus(event.target.value as AdminListing['status'])} className={SELECT_CLASS}>
                  {statusChoices.map((status) => (
                    <option key={status} value={status}>
                      {statusName(status)}
                    </option>
                  ))}
                </select>
              ) : (
                <select id='listing-state' value={isHidden ? 'HIDDEN' : 'LIVE'} disabled={isWriting} onChange={(event) => setIsHidden(event.target.value === 'HIDDEN')} className={SELECT_CLASS}>
                  <option value='LIVE'>{texts.status_LIVE}</option>
                  <option value='HIDDEN'>{texts.status_HIDDEN}</option>
                </select>
              )}
            </div>
            {/* From and until on one line: two short dates fit even a 320px phone. A partner's listing has neither. */}
            {!partner && (
            <div className='flex gap-2'>
            {canSchedule && (
              <div className='min-w-0 flex-1 space-y-1'>
                <Label htmlFor='online-from' className='px-1 text-xs text-muted-foreground'>
                  {texts.onlineFromLabel}
                </Label>
                <Input id='online-from' type='date' min={today} value={publishOn} readOnly={isWriting} onChange={(event) => setPublishOn(event.target.value || today)} className='h-12 rounded-2xl bg-background text-base md:text-base' />
              </div>
            )}
            <div className='min-w-0 flex-1 space-y-1'>
              <Label htmlFor='online-until' className='px-1 text-xs text-muted-foreground'>
                {texts.onlineUntilLabel}
              </Label>
              {/* An event stays until its day is over: the date set in Descripción, shown here but changed only there. */}
              {isApartChosen && !isEvent ? (
                <p id='online-until' className='flex h-12 items-center rounded-2xl border border-input bg-muted px-3 text-sm text-muted-foreground'>
                  {texts.apartNoEnd}
                </p>
              ) : isEvent ? (
                <>
                  <Input id='online-until' type='date' value={isRepeating ? repeatingOnlineUntil : startsAt.slice(0, 10)} disabled className='h-12 rounded-2xl bg-background text-base md:text-base' />
                  <p className='px-1 text-xs text-muted-foreground'>{isRepeating ? texts.repeatOnlineUntil : texts.eventDateFromDescription}</p>
                </>
              ) : (
                <Input id='online-until' type='date' value={onlineUntil} readOnly={isWriting} onChange={(event) => setOnlineUntil(event.target.value)} className='h-12 rounded-2xl bg-background text-base md:text-base' />
              )}
              {isEditing && listing.status === 'LIVE' && !isEvent && !isApartChosen && (
                <Button variant='outline' className='mt-2 w-full rounded-full' disabled={isPending} onClick={extendMonth}>
                  <CalendarPlus /> {texts.extendMonth}
                </Button>
              )}
            </div>
            </div>
            )}
            {mercadillos.length > 0 && (
              <div className='space-y-1'>
                <p className='px-1 text-xs text-muted-foreground'>{texts.mercadilloLabel}</p>
                {/* Any number of them; the Mercadillo's own editor changes the same links. */}
                <div className='flex flex-wrap gap-2'>
                  {mercadillos.map((mercadillo) => {
                    const isChosen = mercadilloIds.includes(mercadillo.id);
                    return (
                      <button
                        key={mercadillo.id}
                        type='button'
                        aria-pressed={isChosen}
                        disabled={isWriting}
                        onClick={() => toggleMercadillo(mercadillo.id)}
                        className={cn(
                          'inline-flex h-10 max-w-full items-center gap-1.5 rounded-full border px-3 text-sm transition disabled:opacity-50',
                          isChosen ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card hover:border-primary/50'
                        )}
                      >
                        {isChosen && <Check className='size-4 shrink-0' aria-hidden />}
                        <span className='truncate'>{mercadillo.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {scouts.length > 0 && (
              <div className='space-y-1'>
                <Label htmlFor='listing-scout' className='px-1 text-xs text-muted-foreground'>
                  {texts.scoutLabel}
                </Label>
                <select id='listing-scout' value={scoutId} disabled={isWriting} onChange={(event) => setScoutId(event.target.value)} className={SELECT_CLASS}>
                  <option value=''>{texts.scoutNone}</option>
                  {scouts.map((scout) => (
                    <option key={scout.id} value={scout.id}>
                      {scout.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className='space-y-1'>
              <Label htmlFor='listing-motion' className='px-1 text-xs text-muted-foreground'>
                {texts.pictureMotionLabel}
              </Label>
              <div className='flex items-center gap-3'>
                <select
                  id='listing-motion'
                  value={pictureMotion}
                  disabled={isWriting}
                  onChange={(event) => setPictureMotion(event.target.value as PictureMotion)}
                  className={cn(SELECT_CLASS, 'min-w-0 flex-1')}
                >
                  {PICTURE_MOTIONS.map((motion) => (
                    <option key={motion} value={motion}>
                      {texts[`pictureMotion_${motion}`]}
                    </option>
                  ))}
                </select>
                {/* As it will look; a new choice shows from the next change on. */}
                {motionPictures.length > 0 && (
                  <div className='aspect-[3/4] w-16 shrink-0 overflow-hidden rounded-xl bg-muted'>
                    <MovingPictures images={motionPictures} alt='' motion={pictureMotion} sizes='4rem' turnMs={1800} />
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {step === 3 && isEditing && (
          <DeleteDialog
            id={listing.id}
            action={deleteAndLeave}
            description={texts.deleteHint}
            trigger={
              <Button variant='outline' className='w-full rounded-full border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive'>
                <Trash2 /> {texts.deleteListing}
              </Button>
            }
          />
        )}

        {(error || listing.lastError) && (
          <div ref={errorBox} role='alert' className='flex items-center justify-between gap-3 rounded-2xl border border-destructive/40 p-3 text-sm text-destructive'>
            <span>{error || aiErrorText(t, listing.lastError) || texts.errorGeneric}</span>
            {listing.lastError && (
              <Button variant='outline' size='sm' className='shrink-0 rounded-full' disabled={isPending} onClick={retry}>
                <RotateCw /> {texts.retry}
              </Button>
            )}
          </div>
        )}

        {/* The end of the setup on every step, so it can be finished from wherever the admin is. Not sticky: on phones a
            floating button jumped over the field with the keyboard open. */}
        {/* Editing: Cancelar and Guardar half and half, so both fit one line on the narrowest phone. */}
        <div className={cn('grid gap-3', isEditing ? 'grid-cols-2' : 'sm:grid-cols-2')}>
          {/* Only on Contacto, next to the number it goes to: the person sees their listing first and gives their OK on
              their private page, instead of it going online. */}
          {isSendShown && (
            <Button size='lg' variant='outline' className='w-full rounded-full' disabled={isPending || isAiWorking} onClick={() => send(true)}>
              <MessageCircle /> {texts.sendWhatsApp}
            </Button>
          )}
          {/* What the AI is still making, or a photo still uploading, would be saved after leaving, over what was put back. */}
          {isEditing && (
            <Button
              size='lg'
              variant='outline'
              className='w-full min-w-0 rounded-full border-destructive/40 px-3 text-destructive hover:border-destructive/60 hover:bg-destructive/10 hover:text-destructive'
              disabled={isPending || isAiWorking || isUploadingPictures}
              onClick={cancelChanges}
            >
              <X /> {texts.cancelChanges}
            </Button>
          )}
          <Button size='lg' className={cn('w-full rounded-full shadow-xl shadow-primary/20', isEditing ? 'min-w-0 px-3' : cn('max-sm:px-4', !isSendShown && 'sm:col-span-2'))} disabled={isPending || isWriting || isAiWorking} onClick={() => send()}>
              {isPending || isWriting || isAiWorking ? <Loader2 className='animate-spin' /> : isEditing ? <Save /> : <Send />}{' '}
            {/* While the AI works, the parts above say what it is doing; the button doesn't repeat them. */}
            {/* A long "La IA trabaja" in another language is cut, not spilled, in half a phone's row. */}
            <span className='truncate'>{isWriting || isAiWorking ? texts.status_PROCESSING : isEditing ? texts.saveChanges : isHidden ? texts.saveHidden : texts.publishButton}</span>
          </Button>
        </div>
      </div>
    </>
  );
}

interface WorkStateProps {
  isDone: boolean;
  label: string;
}

const CONTACT_ICONS = { whatsapp: MessageCircle, email: Mail, web: Globe, instagram: InstagramIcon };

const contactTexts = (texts: AdminTexts, kind: ContactExtra) =>
  ({
    email: { label: texts.contactEmailLabel, placeholder: texts.contactEmailPlaceholder, invalid: texts.contactEmailInvalid, type: 'email' },
    web: { label: texts.contactWebLabel, placeholder: texts.contactWebPlaceholder, invalid: texts.contactWebInvalid, type: 'url' },
    instagram: { label: texts.contactInstagramLabel, placeholder: texts.contactInstagramPlaceholder, invalid: texts.contactInstagramInvalid, type: 'text' },
  })[kind];

interface ContactWaysPickerProps {
  texts: AdminTexts;
  chosen: ContactExtra[];
  hasWhatsapp: boolean;
  isDisabled: boolean;
  onToggle: (kind: ContactExtra) => void;
  onToggleWhatsapp: () => void;
}

/** "Cómo contactar a la persona": any of WhatsApp, email, web and Instagram; nobody has to give their WhatsApp. */
function ContactWaysPicker({ texts, chosen, hasWhatsapp, isDisabled, onToggle, onToggleWhatsapp }: ContactWaysPickerProps) {
  const ways = [...(hasWhatsapp ? ['whatsapp' as const] : []), ...CONTACT_EXTRAS.filter((kind) => chosen.includes(kind))];
  const labelOf = (kind: (typeof ways)[number]) => (kind === 'whatsapp' ? 'WhatsApp' : contactTexts(texts, kind).label);
  return (
    <div className='space-y-2'>
      <Label>{texts.contactWaysLabel}</Label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={isDisabled}>
          <button type='button' className='flex h-12 w-full items-center gap-2 rounded-2xl border border-input bg-background px-3 text-left text-sm'>
            <span className='flex min-w-0 flex-1 items-center gap-2'>
              {ways.length === 0 && <span className='text-muted-foreground first-letter:uppercase'>{texts.missingContactWay}</span>}
              {ways.map((kind) => {
                const Icon = CONTACT_ICONS[kind];
                return (
                  <span key={kind} className='inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-1 text-xs'>
                    <Icon className='size-3.5' />
                    {/* Several names don't fit a phone: then only the icons. */}
                    <span className={cn(ways.length > 2 && 'max-sm:sr-only')}>{labelOf(kind)}</span>
                  </span>
                );
              })}
            </span>
            <ChevronDown className='size-4 shrink-0 text-muted-foreground' />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align='start' className='w-[var(--radix-dropdown-menu-trigger-width)]'>
          <DropdownMenuCheckboxItem checked={hasWhatsapp} onCheckedChange={onToggleWhatsapp} onSelect={(event) => event.preventDefault()} className='gap-2'>
            <MessageCircle className='size-4' /> WhatsApp
          </DropdownMenuCheckboxItem>
          {CONTACT_EXTRAS.map((kind) => {
            const Icon = CONTACT_ICONS[kind];
            return (
              <DropdownMenuCheckboxItem key={kind} checked={chosen.includes(kind)} onCheckedChange={() => onToggle(kind)} onSelect={(event) => event.preventDefault()} className='gap-2'>
                <Icon className='size-4' /> {contactTexts(texts, kind).label}
              </DropdownMenuCheckboxItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

interface ContactFieldProps {
  kind: ContactExtra;
  texts: AdminTexts;
  value: string;
  isWrong: boolean;
  isDisabled: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
  onRemove: () => void;
}

function ContactField({ kind, texts, value, isWrong, isDisabled, onChange, onBlur, onRemove }: ContactFieldProps) {
  const { label, placeholder, invalid, type } = contactTexts(texts, kind);
  const Icon = CONTACT_ICONS[kind];
  return (
    <div className='space-y-2'>
      <Label htmlFor={`contact-${kind}`} className='flex items-center gap-2'>
        <Icon className='size-4 text-muted-foreground' /> {label}
      </Label>
      <div className='flex items-center gap-2'>
        <Input
          id={`contact-${kind}`}
          type={type}
          value={value}
          readOnly={isDisabled}
          placeholder={placeholder}
          aria-invalid={isWrong}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          className={cn('h-12 rounded-2xl bg-background', isWrong && 'border-destructive')}
        />
        <Button type='button' variant='ghost' size='icon' disabled={isDisabled} onClick={onRemove} className='shrink-0 rounded-full' aria-label={fillText(texts.contactRemove, { name: label })}>
          <X />
        </Button>
      </div>
      {isWrong && <p className='text-xs text-destructive'>{invalid}</p>}
    </div>
  );
}

// Native selects: on a phone they open the system's own picker.
const SELECT_CLASS = 'h-12 w-full rounded-2xl border border-border bg-card px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** The texts in every language and what goes with them, after the AI filled what was missing. */
interface FilledTexts {
  texts: ListingTexts;
  startsAt: string;
  price: string;
}

const TEXT_LIMITS = { title: MAX_LISTING_TITLE_LENGTH, description: MAX_LISTING_DESCRIPTION_LENGTH };

interface CharacterCountProps {
  id: string;
  length: number;
  max: number;
}

/** "234/1000" under a field, red once the limit is reached. A text saved longer before shows over it, uncut. */
function CharacterCount({ id, length, max }: CharacterCountProps) {
  return (
    <p id={id} className={cn('px-1 text-right text-xs tabular-nums', length >= max ? 'font-medium text-destructive' : 'text-muted-foreground')}>
      {length}/{max}
    </p>
  );
}

/** One part of the AI's work (pictures or text): busy, or done. */
function WorkState({ isDone, label }: WorkStateProps) {
  return (
    <li className='inline-flex min-w-0 items-center gap-2 rounded-full bg-muted px-3 py-1.5'>
      {isDone ? <Check className='size-4 shrink-0 text-primary' aria-hidden /> : <Loader2 className='size-4 shrink-0 animate-spin text-primary' aria-hidden />}
      {label}
    </li>
  );
}
