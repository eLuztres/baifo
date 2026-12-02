import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ArrowLeft, Printer } from 'lucide-react';
import productStyles from '@/app/(root)/product/[slug]/product-view.module.css';
import ProductMedia from '@/components/ProductMedia';
import FilterDropdown from '@/components/admin/filter-dropdown';
import ExploreSearch, { type SearchChoice, type SearchListing } from '@/components/shared/explore-search';
import { Button } from '@/components/ui/button';
import { getInStockRings, getSellerNames, inPlaces } from '@/components/shared/home/in-stock-rings';
import ContactSection from '@/components/shared/home/contact-section';
import { SECTION_IDS } from '@/components/shared/home/one-page';
import WorkshopSection from '@/components/shared/home/workshop-section';
import AiPictureMark from '@/components/shared/product/ai-picture-mark';
import MovingPictures from '@/components/shared/product/moving-pictures';
import { toPictureMotion } from '@/lib/picture-motion';
import { isVideoUrl } from '@/lib/video';
import { absoluteUrl, BRAND } from '@/lib/brand';
import { localize, localizeProduct } from '@/lib/localize';
import { APP_NAME, SERVER_URL, LISTING_TYPE_KEYS, PRICE_FILTER_STEPS, SHOWS_PRICES } from '@/lib/constants';
import { feedCardLabels } from '@/lib/listing-labels';
import { getT } from '@/lib/i18n-server';
import { adminTexts } from '@/lib/marketplace/admin-texts';
import { getMercadilloContactMessage, getPartnerContactMessage } from '@/lib/marketplace/contact-texts';
import { getPartners, partnerPath } from '@/lib/partners';
import { getSignedInPartner } from '@/lib/partner-access';
import { PARTNER_PANEL_PATH } from '@/lib/partner-paths';
import PartnerCard from '@/components/shared/partner-card';
import PartnerHero from '@/components/shared/partner-hero';
import { getMercadillos, mercadilloIdsOf, pickPartnerCardCells, pickRowSpots, spreadRowListings, type Mercadillo } from '@/lib/mercadillos';
import { formatShortDay } from '@/lib/event-date';
import { isInToday, TODAY_ID, TODAY_SLUG, todayListings, todaySelection } from '@/lib/today';
import { getTagOptions } from '@/lib/tags';
import { getVisitorPlaceIds } from '@/lib/places';
import { getScoutChoices } from '@/lib/scout-choices';
import StickyFilterRow from '@/components/shared/sticky-filter-row';
import MercadilloRow, { MercadilloIcon, MercadilloRowItem } from '@/components/shared/mercadillo-row';
import ContactSellerButton from '@/components/shared/product/contact-seller-button';
import PrepareSharePreview from '@/components/shared/product/prepare-share-preview';
import ShareButton from '@/components/shared/product/share-button';
import PullUpHome from '@/components/shared/pull-up-home';
import WhoSentYouLink from '@/components/shared/who-sent-you';
import ExploreScrollKeeper from '@/components/shared/explore-scroll-keeper';
import { metaDescription, pageAlternates } from '@/lib/seo';
import { foldText, mainMatches, queryWords, type SearchableText } from '@/lib/search-text';
import TagBadges from '@/components/shared/product/tag-badges';
import { findTagByParam, tagHref, tagNameIn } from '@/lib/tag-names';
import { chosenTypeFilters, currentExploreLink, inScopeOf, listParam, MERCADILLO_FILTER_PARAM, ofTypes, TYPE_FILTERS } from '@/lib/explore-filters';
import { isInPriceRange, parsePriceRange, priceRanges } from '@/lib/price-ranges';
import { cn, formatNumber, formatPriceTag } from '@/lib/utils';
import { freshMix, MIX_COOKIE, readMixSeed, seededRank } from '@/lib/fresh-mix';

interface ExplorePageProps {
  /** `q` the typed search, `tipo` kinds of listing (comma separated), `precio` a price range, `seleccion` one selección's listings, `etiqueta` one etiqueta's. `categoria`, `c` and `mercadillo` are older links; `desde=admin` sends the way back to the admin.
      `socio` is a partner's mercadillo, set by its own page (/mercadillo/<slug>). */
  searchParams: Promise<{ q?: string; tipo?: string; precio?: string; categoria?: string; seleccion?: string; mercadillo?: string; c?: string; etiqueta?: string; desde?: string; socio?: string }>;
}

type Listing = Awaited<ReturnType<typeof getInStockRings>>[number];

// Each card's picture stays a moment before the next; the cards change at their own times, as they come on screen.
const CARD_TURN_MS = 4000;
// Chosen on the server, per visit, so the list never looks the same and the page's first paint already shows it.
const randomStart = () => Math.floor(Math.random() * 1000);

// A card in a row is narrower than in the grid (mercadillo-row.tsx).
const ROW_CARD_SIZES = '(min-width: 1280px) 20vw, (min-width: 768px) 27vw, 62vw';

// A suggestion only needs the start of a long description.
const SUGGESTION_TEXT_LENGTH = 400;

// Without prices on show there is nothing to filter by.
const PRICE_RANGES = SHOWS_PRICES ? priceRanges(PRICE_FILTER_STEPS) : [];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
// Hoy's picture changes during the day, a "Solo aquí" selección's every day (its newest): each gets its own link, so WhatsApp never shows an old one.
const sharePicturePath = ({ slug, isApart }: Pick<Mercadillo, 'slug' | 'isApart'>) =>
  `/seleccion/${slug}/preview.jpg${slug === TODAY_SLUG ? `?hora=${Math.floor(Date.now() / HOUR_MS)}` : isApart ? `?dia=${Math.floor(Date.now() / DAY_MS)}` : ''}`;

// A "Solo aquí" selección keeps no mix: its newest listing first.
const newestFirst = <T extends { createdAt: Date }>(listings: T[]) => [...listings].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

export async function generateMetadata({ searchParams }: ExplorePageProps): Promise<Metadata> {
  const [{ q, tipo, seleccion, mercadillo, etiqueta, socio }, { t, locale }, mercadillos, tags, partners] = await Promise.all([searchParams, getT(), getMercadillos(), getTagOptions(), getPartners()]);
  // A partner's mercadillo page shows its own name, words and sign when shared.
  const sharedPartner = socio && partners.find((partner) => partner.slug === socio);
  if (sharedPartner) {
    const title = t('PARTNER_NAMED', { name: localize(sharedPartner.name, locale) });
    const description = metaDescription(localize(sharedPartner.text, locale)) || undefined;
    return {
      title,
      description,
      alternates: await pageAlternates(partnerPath(sharedPartner.slug)),
      openGraph: { siteName: BRAND.name, title, description, locale, ...(sharedPartner.icon && { images: [absoluteUrl(sharedPartner.icon, SERVER_URL)] }) },
    };
  }
  // A shared selección shows its own name, words and picture; an old Mercadillo link too.
  const chosenSlug = seleccion ?? mercadillo;
  const isTodayShared = !q && !tipo && chosenSlug === TODAY_SLUG;
  const shared = isTodayShared ? todaySelection(t('TODAY_NAME'), t('TODAY_TEXT'), 0, locale) : !q && !tipo && mercadillos.find((option) => option.slug === chosenSlug);
  if (shared) {
    const title = isTodayShared ? t('TODAY_NAME') : t('MERCADILLO_NAMED', { name: localize(shared.name, locale) });
    const description = metaDescription(localize(shared.text, locale)) || undefined;
    return {
      title,
      description,
      alternates: await pageAlternates(`/explore?seleccion=${shared.slug}`),
      openGraph: {
        siteName: BRAND.name,
        title,
        description,
        locale,
        images: [{ url: absoluteUrl(sharePicturePath(shared), SERVER_URL), width: 800, height: 800, type: 'image/jpeg' }],
      },
    };
  }
  // A shared etiqueta's link shows its name, in the language it is opened in.
  const sharedTag = !q && !tipo && !chosenSlug && findTagByParam(tags, etiqueta);
  if (sharedTag) {
    const title = tagNameIn(sharedTag.names, locale);
    return { title, alternates: await pageAlternates(tagHref(sharedTag.names, locale)), openGraph: { siteName: BRAND.name, title, locale } };
  }
  return {
    title: t('EXPLORE_SEO_TITLE'),
    description: metaDescription(t('EXPLORE_SEO_DESCRIPTION', { shop: APP_NAME })),
    alternates: await pageAlternates('/explore'),
  };
}


/** The whole marketplace as one list: search and filters on one line, then each listing's picture, title and price. */
export default async function ExplorePage({ searchParams }: ExplorePageProps) {
  const [{ q = '', tipo, precio, categoria, seleccion, mercadillo, c, etiqueta, desde, socio }, { t, locale }, storedListings, placeIds, mercadillos, cookieStore, partners] = await Promise.all([
    searchParams,
    getT(),
    getInStockRings(),
    getVisitorPlaceIds(),
    getMercadillos(),
    cookies(),
    getPartners(),
  ]);
  // Not always the newest on top: each visitor's own order, new every few hours.
  const mixSeed = readMixSeed(cookieStore.get(MIX_COOKIE)?.value);
  // A listing is in a selección chosen by hand, or through one of its etiquetas; and in Hoy while it's new or its event is today.
  const allListings = freshMix(storedListings, mixSeed).map((listing) => ({
    ...listing,
    // A partner's listing is in a selección only when the admin put it there by hand, never through the partner's etiquetas.
    mercadilloIds: [
      ...mercadilloIdsOf(listing.mercadilloIds, listing.partnerId ? [] : listing.tags.map((tag) => tag.id), mercadillos),
      ...(isInToday(listing) && !listing.partnerId ? [TODAY_ID] : []),
    ],
  }));
  const currentLink = currentExploreLink({ c, categoria, mercadillo });
  if (currentLink) redirect(currentLink);

  const texts = adminTexts(locale);
  const now = new Date();
  const listings = inPlaces(allListings, placeIds);
  // A "Solo aquí" selección's listings show only in it and in Hoy: never in the grid, the search or another selección.
  const apartIds = new Set(mercadillos.filter((mercadillo) => mercadillo.isApart).map((mercadillo) => mercadillo.id));
  const isApartListing = (listing: { mercadilloIds: string[] }) => listing.mercadilloIds.some((id) => apartIds.has(id));
  // A partner's mercadillo shows its listings on its own page; the plain list has its card instead.
  const feedListings = listings.filter((listing) => !isApartListing(listing) && !listing.partnerId);
  // A search finds the mercadillos' listings too.
  const searchableListings = listings.filter((listing) => !isApartListing(listing));
  const sellerNames = await getSellerNames(listings.map((listing) => listing.id));
  const todayCount = listings.filter((listing) => listing.mercadilloIds.includes(TODAY_ID)).length;
  // Hoy goes first, and only while it has listings.
  const selecciones = todayCount > 0 ? [todaySelection(t('TODAY_NAME'), t('TODAY_TEXT'), todayCount, locale), ...mercadillos] : mercadillos;

  // A listing is found by its names and etiquetas (in every language), and by its description and its kind.
  const searchTextOf = (listing: Listing): SearchableText => {
    const translations = Object.values((listing.translations ?? {}) as Record<string, { name?: string; shortName?: string; description?: string }>);
    return {
      names: [listing.name, listing.shortName, ...translations.flatMap((text) => [text.name, text.shortName]), ...listing.tags.flatMap((tag) => Object.values(tag.names))].filter(Boolean).map((name) => foldText(name!)).join(' | '),
      rest: foldText(
        [
          listing.description,
          ...translations.map((text) => text.description),
          t(LISTING_TYPE_KEYS[listing.type]),
        ]
          .filter(Boolean)
          .join(' ')
      ),
    };
  };

  const words = queryWords(q);
  const chosenMercadillo = selecciones.find((option) => option.slug === seleccion);
  const chosenPartner = !chosenMercadillo ? partners.find((partner) => partner.slug === socio) : undefined;
  // The partner looking at its own page gets its way back into its panel.
  const isOwnMercadillo = Boolean(chosenPartner) && (await getSignedInPartner())?.id === chosenPartner?.id;
  // A chosen etiqueta shows exactly the listings that carry it.
  const chosenTag = findTagByParam(feedListings.flatMap((listing) => listing.tags), etiqueta);
  const inChosen = chosenPartner
    ? listings.filter((listing) => listing.partnerId === chosenPartner.id)
    : inScopeOf(chosenMercadillo ? listings : words.length > 0 ? searchableListings : feedListings, { mercadilloId: chosenMercadillo?.id, tagId: chosenTag?.id });
  // Hoy keeps its own order: today's events first, then the newest.
  const inScope = chosenMercadillo?.id === TODAY_ID ? todayListings(inChosen) : chosenMercadillo?.isApart ? newestFirst(inChosen) : inChosen;
  const found = words.length > 0 ? mainMatches(inScope, searchTextOf, words) : inScope;
  // The partners' mercadillos, each while it has listings to show; a search finds one by its name and words, in any language.
  const allPartnerCards = partners
    .map((partner) => ({ partner, listings: listings.filter((listing) => listing.partnerId === partner.id) }))
    .filter((card) => card.listings.length > 0);
  const partnerTextOf = ({ partner }: (typeof allPartnerCards)[number]): SearchableText => ({
    names: Object.values(partner.name).filter(Boolean).map((name) => foldText(name!)).join(' | '),
    rest: foldText(Object.values(partner.text).filter(Boolean).join(' ')),
  });
  // Choosing "Mercadillo" as the kind shows only their cards; not inside a selección, a mercadillo's page or an etiqueta.
  const canChooseMercadillos = !chosenMercadillo && !chosenPartner && !chosenTag;
  const foundPartnerCards = !canChooseMercadillos ? [] : words.length > 0 ? mainMatches(allPartnerCards, partnerTextOf, words) : allPartnerCards;
  const isMercadilloChosen = canChooseMercadillos && listParam(tipo).includes(MERCADILLO_FILTER_PARAM);
  const chosenFilters = chosenTypeFilters(tipo);
  const types = chosenFilters.flatMap((filter) => filter.types);
  const ofType = isMercadilloChosen ? [] : ofTypes(found, types);
  // Mercadillos have no price: an older price choice in the link is left out.
  const chosenRange = isMercadilloChosen ? undefined : parsePriceRange(PRICE_RANGES, precio);
  const shown = chosenRange ? ofType.filter((listing) => isInPriceRange(listing.price, chosenRange)) : ofType;

  // Only the plain list has rows: a search or filter shows every match in the grid.
  const isPlainList = canChooseMercadillos && words.length === 0 && types.length === 0 && !chosenRange && !isMercadilloChosen;
  const rows = isPlainList
    ? selecciones
        .map((option) => ({ mercadillo: option, listings: listings.filter((listing) => listing.mercadilloIds.includes(option.id)) }))
        .map((row) =>
          row.mercadillo.id === TODAY_ID ? { ...row, listings: todayListings(row.listings) } : row.mercadillo.isApart ? { ...row, listings: newestFirst(row.listings) } : row
        )
        .filter((row) => row.listings.length > 0)
    : [];
  // The plain list has the partners' mercadillos in a row of their own, right under Hoy; a search or the Mercadillo kind
  // shows the ones it finds as cards in the grid.
  const isPlainSearch = words.length > 0 && types.length === 0 && !chosenRange;
  // Which one comes first is mixed per visitor, as their cards in the grid were: a phone shows little more than one.
  const partnerRank = seededRank(mixSeed);
  const rowPartnerCards = isPlainList ? [...allPartnerCards].sort((a, b) => partnerRank(`partner-${a.partner.id}`) - partnerRank(`partner-${b.partner.id}`)) : [];
  const partnerCards = isMercadilloChosen || isPlainSearch ? foundPartnerCards : [];
  const partnerCells = pickPartnerCardCells(shown.length, partnerCards.map((card) => `partner-${card.partner.id}`), seededRank(mixSeed));
  const cellCount = shown.length + partnerCards.length;
  // Hoy's row is always the first thing in the list, then the mercadillos' row; the others keep their random spots.
  const todayRow = rows.find((row) => row.mercadillo.id === TODAY_ID);
  const otherRows = rows.filter((row) => row !== todayRow);
  const otherSpots = pickRowSpots(cellCount, otherRows.length, seededRank(mixSeed), otherRows.map((row) => row.mercadillo.id));
  const rowSpots = rows.map((row) => (row === todayRow ? 0 : otherSpots[otherRows.indexOf(row)]));
  const listingsBefore = (cell: number) => cell - partnerCells.filter((partnerCell) => partnerCell < cell).length;
  // A selección's listings are in the grid too, far from its row, so nobody misses them by not scrolling the row.
  const gridListings = isPlainList ? spreadRowListings(shown, new Map(rows.map((row, index) => [row.mercadillo.id, listingsBefore(rowSpots[index])]))) : shown;
  const nextListings = [...gridListings];
  const gridCells = Array.from({ length: cellCount }, (_, cell) => {
    const partnerCard = partnerCards[partnerCells.indexOf(cell)];
    return partnerCard ? { partnerCard } : { listing: nextListings.shift()! };
  });
  const rowsAt = (spot: number) => otherRows.filter((_, index) => otherSpots[index] === spot);
  const rowsAfterGrid = otherRows.filter((_, index) => otherSpots[index] >= cellCount);

  // A listing's way back returns to these same filters.
  const activeFilters = new URLSearchParams(Object.entries({ q, tipo, precio, seleccion, etiqueta, socio: chosenPartner?.slug }).filter((entry): entry is [string, string] => Boolean(entry[1]))).toString();
  const hrefOf = (listing: Listing) => `/product/${listing.slug}${activeFilters ? `?from=${encodeURIComponent(activeFilters)}` : ''}`;
  // On a partner's page the search stays there and finds its listings; the kinds and etiquetas would lead away.
  const searchListings: SearchListing[] = [
    // A mercadillo is suggested by its name too, and leads straight to its page.
    ...(chosenPartner ? [] : allPartnerCards).map((card) => ({
      href: partnerPath(card.partner.slug),
      name: localize(card.partner.name, locale),
      image: card.partner.icon ?? card.listings[0].image,
      text: partnerTextOf(card),
    })),
    ...(chosenPartner ? inChosen : searchableListings).map((listing) => {
      const text = searchTextOf(listing);
      return {
        href: hrefOf(listing),
        name: localizeProduct(listing, locale).name,
        image: listing.image,
        text: { names: text.names, rest: text.rest.slice(0, SUGGESTION_TEXT_LENGTH) },
      };
    }),
  ];
  const searchChoices: SearchChoice[] = [
    ...TYPE_FILTERS.map((filter) => ({ param: filter.params[0], label: t(filter.labelKey), count: feedListings.filter((listing) => filter.types.includes(listing.type)).length })),
    { param: MERCADILLO_FILTER_PARAM, label: t('PARTNER_BADGE'), count: allPartnerCards.length },
  ]
    .filter(({ count }) => count > 0)
    .map(({ param, label, count }) => ({ href: `/explore?tipo=${param}`, label, count, text: { names: foldText(label), rest: '' } }));
  // Every etiqueta on a listing, once, with how many listings carry it; found by its name in any language.
  const tagCounts = new Map<string, { tag: Listing['tags'][number]; count: number }>();
  for (const tag of feedListings.flatMap((listing) => listing.tags)) tagCounts.set(tag.id, { tag, count: (tagCounts.get(tag.id)?.count ?? 0) + 1 });
  const searchTags: SearchChoice[] = [...tagCounts.values()].map(({ tag, count }) => ({
    href: tagHref(tag.names, locale),
    label: tagNameIn(tag.names, locale),
    count,
    text: { names: Object.values(tag.names).filter(Boolean).map((name) => foldText(name!)).join(' | '), rest: '' },
  }));
  const shownTag = chosenTag ? tagNameIn(chosenTag.names, locale) : '';
  const typeChoice = isMercadilloChosen ? [MERCADILLO_FILTER_PARAM] : chosenFilters.map((filter) => filter.params[0]);
  // Each range with how many of the listings left by the other filters it holds; empty ones hide, the chosen one stays.
  const priceOptions = PRICE_RANGES.map((range) => ({
    value: range.value,
    label:
      range.min === 0
        ? t('PRICE_RANGE_UP_TO', { max: formatPriceTag(range.max!) })
        : range.max === undefined
          ? t('PRICE_RANGE_OVER', { min: formatPriceTag(range.min) })
          : t('PRICE_RANGE_BETWEEN', { min: formatNumber(range.min), max: formatPriceTag(range.max) }),
    // The button has room for "100–250 €" and "+500 €" on a phone.
    shortLabel:
      range.min === 0 ? undefined : range.max === undefined ? `+${formatPriceTag(range.min)}` : `${formatNumber(range.min)}–${formatPriceTag(range.max)}`,
    count: ofType.filter((listing) => isInPriceRange(listing.price, range)).length,
  })).filter((option) => option.count > 0 || option.value === chosenRange?.value);

  const whatsappUrl = BRAND.contact.showPhone ? BRAND.contact.sellWhatsappUrl(t('SELL_WHATSAPP_MESSAGE', { shop: APP_NAME })) : undefined;
  const scouts = whatsappUrl ? await getScoutChoices(t) : [];

  const renderCard = (listing: Listing, sizes = '(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 50vw') => {
    const name = localizeProduct(listing, locale).name;
    const labels = feedCardLabels(listing, t, locale, now);
    const hasNoAmount = (labels.priceLabel || labels.badge) && Number(listing.price) === 0;
    const priceTag = listing.price && !hasNoAmount ? formatPriceTag(Number(listing.price)) : labels.priceText;
    const priceLabel = priceTag && (listing.type === 'WANTED' && labels.priceLabel ? t('PRICE_UP_TO') : labels.priceLabel);
    const sellerName = sellerNames.get(listing.id);
    // Without these the card would mislead: when the event is, that it's taken, that the price is a budget; a "Solo aquí" one's day.
    const pictureLabel = listing.isReserved
      ? t('RESERVE_BADGE')
      : isApartListing(listing)
        ? formatShortDay(listing.createdAt, locale, t('TODAY_NAME'), now)
        : labels.dateBadge ?? (listing.type === 'WANTED' ? labels.badge : undefined);
    return (
      <Link
        href={hrefOf(listing)}
        className='group flex h-full flex-col overflow-hidden rounded-3xl border border-border bg-card transition max-sm:rounded-2xl hover:-translate-y-0.5 hover:shadow-xl hover:shadow-primary/10'
      >
        <div className='relative aspect-[3/4] bg-muted'>
          {/* A video plays instead; photos move from one to the next as the listing chose. */}
          {isVideoUrl(listing.images[0]) ? (
            <ProductMedia src={listing.images[0]} alt={name} fill sizes={sizes} playsWhenVisible />
          ) : (
            <MovingPictures images={listing.images.filter((image) => !isVideoUrl(image))} alt={name} motion={toPictureMotion(listing.pictureMotion)} sizes={sizes} turnMs={CARD_TURN_MS} start={randomStart()} />
          )}
          {pictureLabel && (
            <span className='absolute bottom-2 left-2 max-w-[calc(100%-1rem)] truncate rounded-xl bg-background/90 px-2.5 py-1 text-xs font-medium shadow sm:bottom-3 sm:left-3'>
              {pictureLabel}
            </span>
          )}
        </div>
        <div className='flex flex-1 flex-col gap-1 p-3 sm:p-4'>
          <p className='line-clamp-4 text-sm font-medium leading-5 sm:line-clamp-2 sm:text-base'>{name}</p>
          {/* One line at most, whole badges only: the card stays as tall as its neighbours. */}
          <TagBadges tags={listing.tags} locale={locale} className='max-h-[1.375rem] overflow-hidden' />
          {/* On one line when both fit; a long name moves below the price. */}
          <div className='mt-auto flex flex-wrap items-center justify-between gap-x-2'>
            <div className='flex min-w-0 items-center gap-1.5'>
              <p className='flex min-w-0 items-baseline gap-1 text-primary tabular-nums'>
                {priceLabel && <span className='shrink-0 text-xs font-medium sm:text-sm'>{priceLabel}</span>}
                <span className='truncate text-lg font-bold sm:text-2xl'>{priceTag}</span>
              </p>
              {listing.isIllustrative && <AiPictureMark label={t('PRODUCT_ILLUSTRATIVE')} />}
            </div>
            {sellerName && <p className='min-w-0 max-w-full truncate text-xs text-muted-foreground'>{sellerName}</p>}
          </div>
        </div>
      </Link>
    );
  };

  const renderPartnerCard = ({ partner, listings: partnerListings }: (typeof allPartnerCards)[number], sizes?: string) => (
    <PartnerCard
      href={partnerPath(partner.slug)}
      name={localize(partner.name, locale)}
      text={localize(partner.text, locale)}
      icon={partner.icon}
      pictures={partnerListings.map((listing) => listing.image).filter(Boolean)}
      badge={t('PARTNER_BADGE')}
      countLabel={partnerListings.length === 1 ? t('MERCADILLO_COUNT_ONE') : t('MERCADILLO_COUNT', { count: partnerListings.length })}
      sizes={sizes}
    />
  );

  // Built like Hoy's row, with the shop sign; its heading leads to the Mercadillo kind, all of them in the grid.
  const partnersRow = rowPartnerCards.length > 0 && (
    // One line between it and Hoy's row, not two.
    <li key='mercadillos' data-anchor='mercadillos' className={cn('col-span-full', todayRow && '[&>section]:border-t-0')}>
      <MercadilloRow
        name={t('PARTNERS_ROW_NAME')}
        heading={t('PARTNERS_ROW_NAME')}
        text={t('PARTNERS_ROW_TEXT', { shop: APP_NAME })}
        icon={null}
        href={`/explore?tipo=${MERCADILLO_FILTER_PARAM}`}
        seeAllLabel={t('MERCADILLO_SEE_ALL')}
        pageLabel={t('MERCADILLO_PAGE')}
        backLabel={t('MERCADILLO_SCROLL_BACK')}
        nextLabel={t('MERCADILLO_SCROLL_NEXT')}
      >
        {rowPartnerCards.map((card) => (
          <MercadilloRowItem key={card.partner.id}>{renderPartnerCard(card, ROW_CARD_SIZES)}</MercadilloRowItem>
        ))}
      </MercadilloRow>
    </li>
  );

  const renderRow = (row: (typeof rows)[number]) => {
    const name = localize(row.mercadillo.name, locale);
    return (
      <li key={row.mercadillo.id} data-anchor={`mercadillo-${row.mercadillo.id}`} className='col-span-full'>
        <MercadilloRow
          name={name}
          heading={t('MERCADILLO_NAMED', { name })}
          text={localize(row.mercadillo.text, locale)}
          icon={row.mercadillo.icon}
          isToday={row.mercadillo.id === TODAY_ID}
          href={`/explore?seleccion=${row.mercadillo.slug}`}
          seeAllLabel={t('MERCADILLO_SEE_ALL')}
          pageLabel={t('MERCADILLO_PAGE')}
          backLabel={t('MERCADILLO_SCROLL_BACK')}
          nextLabel={t('MERCADILLO_SCROLL_NEXT')}
        >
          {row.listings.map((listing) => (
            <MercadilloRowItem key={listing.id}>{renderCard(listing, ROW_CARD_SIZES)}</MercadilloRowItem>
          ))}
        </MercadilloRow>
      </li>
    );
  };

  // A selección's page is long on a phone: the way back is at its top and at its end; opened from the admin, it goes back there.
  const backToList = (
    <Link href={desde === 'admin' ? '/admin/selecciones' : '/explore'} aria-label={t('MERCADILLO_SEE_ALL_LISTINGS')} className={cn(productStyles.backButton, productStyles.backButtonInPage)}>
      <ArrowLeft strokeWidth={2.4} aria-hidden />
    </Link>
  );

  // The way back home is the pull up at the top of the page; its arrow is only for screen readers.
  const pullUpHome = <PullUpHome href='/' label={t('PULL_UP_HOME', { shop: APP_NAME })} />;

  return (
    // data-feed-page: the ring's morph waits for this page (use-open-feed.ts). The id lights the listings tab above the parts below.
    <div id={SECTION_IDS.showroom} className='mx-auto w-full max-w-7xl space-y-5 px-1 pb-10 max-sm:-mt-4 sm:space-y-8' data-feed-page=''>
      <h1 className='sr-only'>
        {q.trim() ||
          (chosenMercadillo && localize(chosenMercadillo.name, locale)) ||
          (chosenPartner && localize(chosenPartner.name, locale)) ||
          t('EXPLORE_SEO_TITLE')}
      </h1>
      <div className='sr-only'>{pullUpHome}</div>
      <ExploreScrollKeeper />

      {listings.length === 0 ? (
        <p className='py-16 text-center text-muted-foreground'>{t('STORE_EMPTY')}</p>
      ) : (
        <>
          {/* Its own box, so the search row stops following at the list's end and never covers what comes after. */}
          <div className='space-y-5 sm:space-y-8'>
            {/* Phones: while typing the field takes the whole line, so its suggestions have room. */}
            <StickyFilterRow className='group flex gap-2'>
              <ExploreSearch
                key={q || shownTag}
                listings={searchListings}
                choices={chosenPartner ? [] : searchChoices}
                tags={chosenPartner ? [] : searchTags}
                value={q || shownTag}
                isFiltered={words.length > 0 || Boolean(chosenTag)}
                searchPath={chosenPartner ? partnerPath(chosenPartner.slug) : undefined}
              />
              <div className='flex shrink-0 gap-2 max-sm:group-has-[input:focus]:hidden'>
                <FilterDropdown
                  label={texts.typeFilter}
                  allLabel={texts.all}
                  param='tipo'
                  options={[
                    ...TYPE_FILTERS.map((filter) => ({
                      value: filter.params[0],
                      label: t(filter.labelKey),
                      count: found.filter((listing) => filter.types.includes(listing.type)).length,
                    })),
                    { value: MERCADILLO_FILTER_PARAM, label: t('PARTNER_BADGE'), count: foundPartnerCards.length },
                  ].filter((option) => option.count > 0 || typeChoice.includes(option.value))}
                  selected={typeChoice}
                  isCompact
                  isSingleChoice
                  // "Mercadillo" needs a wider button on phones; the price filter is gone then, so there's room.
                  className={cn(isMercadilloChosen ? 'w-32' : 'w-24', 'sm:w-40 lg:w-44')}
                />
                {priceOptions.length > 0 && (
                  <FilterDropdown
                    label={t('SEARCH_PRICE')}
                    allLabel={texts.all}
                    param='precio'
                    options={priceOptions}
                    selected={chosenRange ? [chosenRange.value] : []}
                    isCompact
                    isSingleChoice
                    className='w-28 sm:w-44 lg:w-48'
                  />
                )}
              </div>
            </StickyFilterRow>

            {chosenMercadillo && (
              <section className='relative overflow-hidden rounded-3xl border border-border bg-card px-5 pb-7 pt-10 text-center sm:px-8 sm:py-8'>
                <PrepareSharePreview src={sharePicturePath(chosenMercadillo)} />
                {/* The same for every selección: an older portada (before the icon) isn't shown, as it can't be changed. */}
                <div aria-hidden className='absolute inset-x-0 top-0 h-56 bg-gradient-to-b from-primary/20 to-transparent' />
                <div className='absolute left-4 top-4 z-10'>{backToList}</div>
                <div className='relative flex flex-col items-center gap-4 sm:gap-5'>
                  <MercadilloIcon
                    src={chosenMercadillo.icon}
                    isToday={chosenMercadillo.id === TODAY_ID}
                    sizes='(min-width: 640px) 11rem, 10rem'
                    className='size-40 shadow-2xl shadow-primary/25 ring-4 ring-background sm:size-44'
                  />
                  <p className='text-balance font-display text-5xl leading-none sm:text-6xl'>{localize(chosenMercadillo.name, locale)}</p>
                  <p className='max-w-xl text-pretty text-base leading-relaxed text-foreground/85 sm:text-lg'>{localize(chosenMercadillo.text, locale)}</p>
                  <p className='rounded-full bg-muted px-3 py-1 text-sm font-medium text-muted-foreground'>
                    {inScope.length === 1 ? t('MERCADILLO_COUNT_ONE') : t('MERCADILLO_COUNT', { count: inScope.length })}
                  </p>
                  {/* Print and share as two round icons, so "Contactar" (only with a phone) keeps the rest of the line. */}
                  <div className='flex w-full max-w-md items-center justify-center gap-3'>
                    {chosenMercadillo.id !== TODAY_ID && (
                      <Button asChild variant='outline' size='icon' className='size-11 shrink-0 rounded-full hover:text-primary' aria-label={t('PRINT_SELECTION')} title={t('PRINT_SELECTION')}>
                        <Link href={`/imprimir/seleccion/${chosenMercadillo.slug}`} prefetch={false}>
                          <Printer />
                        </Link>
                      </Button>
                    )}
                    <ShareButton
                      title={t('MERCADILLO_NAMED', { name: localize(chosenMercadillo.name, locale) })}
                      path={`/explore?seleccion=${chosenMercadillo.slug}`}
                      className='size-11 border border-input bg-background text-foreground'
                    />
                    {chosenMercadillo.contactPhone && (
                      <ContactSellerButton mercadilloId={chosenMercadillo.id} message={getMercadilloContactMessage(chosenMercadillo)} className='min-w-0 flex-1' />
                    )}
                  </div>
                </div>
              </section>
            )}

            {chosenPartner && (
              <PartnerHero
                partnerId={chosenPartner.id}
                name={localize(chosenPartner.name, locale)}
                text={localize(chosenPartner.text, locale)}
                icon={chosenPartner.icon}
                badge={t('PARTNER_BADGE')}
                countLabel={inScope.length === 1 ? t('MERCADILLO_COUNT_ONE') : t('MERCADILLO_COUNT', { count: inScope.length })}
                shareTitle={t('PARTNER_NAMED', { name: localize(chosenPartner.name, locale) })}
                sharePath={partnerPath(chosenPartner.slug)}
                contactMessage={chosenPartner.contactPhone ? getPartnerContactMessage(chosenPartner) : undefined}
                back={backToList}
                panel={isOwnMercadillo ? { href: PARTNER_PANEL_PATH, label: t('PARTNER_MANAGE') } : undefined}
              />
            )}

            {shown.length === 0 && partnerCards.length === 0 && rowPartnerCards.length === 0 ? (
              <p className='rounded-3xl border border-dashed border-border p-12 text-center text-muted-foreground'>
                {words.length > 0 ? t('EXPLORE_SEARCH_NONE', { query: q.trim() }) : texts.empty}
              </p>
            ) : (
              <ul className='grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4'>
                {todayRow && renderRow(todayRow)}
                {partnersRow}
                {gridCells.map(({ listing, partnerCard }, index) => [
                  ...rowsAt(index).map(renderRow),
                  partnerCard ? (
                    <li key={`partner-${partnerCard.partner.id}`} data-anchor={`partner-${partnerCard.partner.id}`}>
                      {renderPartnerCard(partnerCard)}
                    </li>
                  ) : (
                    <li key={listing.id} data-anchor={listing.id}>{renderCard(listing)}</li>
                  ),
                ])}
                {rowsAfterGrid.map(renderRow)}
              </ul>
            )}
            {(chosenMercadillo || chosenPartner) && <div className='flex justify-center'>{backToList}</div>}
          </div>

          {/* A clear end instead of a void, with an invitation to sell or offer something. */}
          <div className='flex flex-col items-center gap-3 py-12 text-center sm:py-16'>
            <span aria-hidden='true' className='h-px w-16 bg-gradient-to-r from-transparent via-primary to-transparent' />
            <p className='text-balance font-display text-2xl sm:text-3xl'>{t('EXPLORE_END_TITLE')}</p>
            <p className='max-w-md text-pretty text-muted-foreground'>{t('EXPLORE_END_TEXT', { shop: APP_NAME })}</p>
            {/* First who told them about the shop, then its WhatsApp from that señalador. */}
            {whatsappUrl && (
              <Button asChild size='lg' className='rounded-full'>
                <WhoSentYouLink href={whatsappUrl} scouts={scouts} shopName={APP_NAME}>
                  {t('HOME_HERO_ORDER_BUTTON')}
                </WhoSentYouLink>
              </Button>
            )}
          </div>
        </>
      )}

      {/* The start page doesn't scroll, so these parts follow the listings. */}
      <WorkshopSection />
      <ContactSection />
    </div>
  );
}
