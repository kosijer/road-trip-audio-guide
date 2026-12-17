import { config } from '../../config';
import { getNarrationLanguage } from '../../i18n';
import type { AppLanguage } from '../../i18n/types';
import type { OrientSubject } from '../orient/types';
import { generateOrientWithGemini } from './gemini';

function languageInstructions(language: AppLanguage): string {
  if (language === 'sr') {
    return 'Speak to the listener in Serbian (Latin script preferred). No English in the spoken script.';
  }
  return 'Speak to the listener in clear natural English.';
}

function buildOrientPrompt(subject: OrientSubject, language: AppLanguage): string {
  const facts = subject.poi?.wikidataFacts
    ? Object.entries(subject.poi.wikidataFacts)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ')
    : '';

  const context = [
    `Subject kind: ${subject.kind}`,
    `Name: ${subject.title}`,
    subject.formattedAddress && `Address context: ${subject.formattedAddress}`,
    facts && `Facts: ${facts}`,
    subject.summary && `Source text: ${subject.summary.slice(0, 1200)}`,
  ]
    .filter(Boolean)
    .join('\n');

  return `You are a mobile audio travel guide. The listener tapped "Where am I?" for a short orientation — not a tour of nearby sights.
${languageInstructions(language)}
Speak for about 20–40 seconds (roughly 50–110 words).
Cover only this subject: what kind of place it is, where it roughly sits in the wider area (one sentence), and two or three concrete facts from the source.
Do not suggest other attractions, walking tours, or "also nearby".
No markdown, no bullet points, no title.
Do not invent precise dates or facts that are not in the source text.
If the source text describes a closed or former venue, do not present it as the listener's current location — orient them to the neighbourhood / town instead.
If source text is empty, give a cautious general orientation from the place name and address only.

${context}`;
}

function localOrientFallback(subject: OrientSubject, language: AppLanguage): string {
  const name = subject.title;
  if (language === 'sr') {
    if (subject.summary.trim()) {
      return `Trenutno si u blizini mesta ${name}. ${subject.summary.slice(0, 400)}`;
    }
    return `Trenutno si na lokaciji ${name}.`;
  }
  if (subject.summary.trim()) {
    return `You are around ${name}. ${subject.summary.slice(0, 400)}`;
  }
  return `You are at ${name}.`;
}

export async function generateOrientNarration(
  subject: OrientSubject,
): Promise<string> {
  const language = getNarrationLanguage();
  if (!config.geminiApiKey) {
    return localOrientFallback(subject, language);
  }
  const prompt = buildOrientPrompt(subject, language);
  try {
    return await generateOrientWithGemini(prompt);
  } catch (error) {
    console.warn('orient narration fallback', error);
    return localOrientFallback(subject, language);
  }
}