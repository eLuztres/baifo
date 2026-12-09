import { publishPageTexts } from '@/lib/marketplace/page-texts';

type Locale = Parameters<typeof publishPageTexts>[0];
const LOCALES = ['es', 'en', 'it', 'fr', 'de'] as Locale[];

// The form splits the notice at {phone} to put the number link in: none or two would break the sentence.
describe('publish page number notice', () => {
  it.each(LOCALES)('%s has exactly one {phone} in the notice and the title in the removal message', (locale) => {
    const texts = publishPageTexts(locale);
    expect(texts.consentNotice.split('{phone}')).toHaveLength(2);
    expect(texts.removeNumberMessage).toContain('{title}');
  });
});
