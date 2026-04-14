import express from 'express';
import cors from 'cors';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { z } from 'zod';
import { CohereClient } from 'cohere-ai';
import multer from 'multer';
import dotenv from 'dotenv';
import FormData from 'form-data';

dotenv.config();

const app = express();
const port = process.env.PORT || 3001;
const isProd = process.env.NODE_ENV === 'production';

const cohere = new CohereClient({ token: process.env.COHERE_API_KEY });

if (!process.env.COHERE_API_KEY) {
  console.warn('[startup] COHERE_API_KEY is missing. Ad analysis and personalization will fail.');
}

const upload = multer({ storage: multer.memoryStorage() });

app.use(cors());
app.use(express.json({ limit: '10mb' }));

app.use((req, _res, next) => {
  req._requestStartTime = Date.now();
  next();
});

app.use((req, res, next) => {
  res.on('finish', () => {
    const start = req._requestStartTime || Date.now();
    const durationMs = Date.now() - start;
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${durationMs}ms)`);
  });
  next();
});

const adAnalysisSchema = z.object({
  headline: z.string(),
  sub_headline: z.string().nullable(),
  cta_text: z.string(),
  offer_type: z.enum(['discount', 'trial', 'demo', 'feature', 'other']),
  tone_keywords: z.array(z.string()).min(2).max(3),
  target_audience_hint: z.string().nullable(),
  primary_color_hex: z.string().nullable(),
});

const MAX_BASE64_CHARS_FOR_PROMPT = 16000;

function sanitizeJsonResponse(text) {
  return String(text || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

function extractFirstJsonObject(text) {
  const source = sanitizeJsonResponse(text);
  const start = source.indexOf('{');
  if (start === -1) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];

    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      depth += 1;
    }

    if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }

  return null;
}

function parseJsonSafe(text) {
  const sanitized = sanitizeJsonResponse(text);
  try {
    return JSON.parse(sanitized);
  } catch (_error) {
    const extracted = extractFirstJsonObject(sanitized);
    if (!extracted) {
      throw new Error('No JSON object found in model output');
    }
    return JSON.parse(extracted);
  }
}

function normalizeAdAnalysisShape(input) {
  if (!input || typeof input !== 'object') {
    return input;
  }

  const asObj = input;
  const allowedOfferTypes = new Set(['discount', 'trial', 'demo', 'feature', 'other']);

  const offerRaw = typeof asObj.offer_type === 'string' ? asObj.offer_type.toLowerCase().trim() : 'other';
  const normalizedOffer = allowedOfferTypes.has(offerRaw) ? offerRaw : 'other';

  const toneKeywords = Array.isArray(asObj.tone_keywords)
    ? asObj.tone_keywords
        .filter((v) => typeof v === 'string')
        .map((v) => v.trim())
        .filter(Boolean)
        .slice(0, 3)
    : [];

  const toNullableString = (v) => {
    if (v == null) {
      return null;
    }
    if (typeof v !== 'string') {
      return null;
    }
    const t = v.trim();
    if (!t || t.toLowerCase() === 'null' || t.toLowerCase() === 'unknown') {
      return null;
    }
    return t;
  };

  return {
    headline: typeof asObj.headline === 'string' ? asObj.headline.trim() : asObj.headline,
    sub_headline: toNullableString(asObj.sub_headline),
    cta_text: typeof asObj.cta_text === 'string' ? asObj.cta_text.trim() : asObj.cta_text,
    offer_type: normalizedOffer,
    tone_keywords: toneKeywords,
    target_audience_hint: toNullableString(asObj.target_audience_hint),
    primary_color_hex: toNullableString(asObj.primary_color_hex),
  };
}

function normalizeWords(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\.[a-zA-Z0-9]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleCase(value) {
  return String(value || '')
    .split(' ')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ')
    .trim();
}

function inferHeadlineFromInput(file, adUrl) {
  const fromFile = file?.originalname ? normalizeWords(file.originalname) : '';
  const genericNames = new Set(['image', 'img', 'photo', 'screenshot', 'ad', 'banner', 'creative', 'file']);
  if (fromFile && !genericNames.has(fromFile.toLowerCase())) {
    return titleCase(fromFile);
  }

  if (adUrl) {
    try {
      const pathname = new URL(adUrl).pathname;
      const name = pathname.split('/').pop() || '';
      const fromUrl = normalizeWords(name);
      if (fromUrl && !genericNames.has(fromUrl.toLowerCase())) {
        return titleCase(fromUrl);
      }
    } catch (_error) {
      // Ignore URL parse issues and use generic fallback.
    }
  }

  return 'Ad Creative Unclear';
}

function inferCtaFromHeadline(headline) {
  const h = String(headline || '').toLowerCase();
  if (h.includes('free') || h.includes('trial')) {
    return 'Start Free';
  }
  if (h.includes('buy') || h.includes('sale') || h.includes('discount')) {
    return 'Buy Now';
  }
  if (h.includes('demo')) {
    return 'Book Demo';
  }
  return 'Learn More';
}

function buildFallbackAdAnalysis(file, adUrl) {
  const headline = inferHeadlineFromInput(file, adUrl);
  return {
    headline,
    sub_headline: null,
    cta_text: inferCtaFromHeadline(headline),
    offer_type: 'other',
    tone_keywords: ['clear', 'direct'],
    target_audience_hint: null,
    primary_color_hex: null,
  };
}

function isLowConfidenceAdAnalysis(adAnalysis) {
  if (!adAnalysis) {
    return true;
  }

  const headline = String(adAnalysis.headline || '').trim().toLowerCase();
  const cta = String(adAnalysis.cta_text || '').trim().toLowerCase();
  const tones = Array.isArray(adAnalysis.tone_keywords)
    ? adAnalysis.tone_keywords.map((v) => String(v).toLowerCase())
    : [];

  const genericHeadline = new Set(['ad creative unclear', 'image', 'ad', 'creative']);
  const genericCta = new Set(['learn more']);
  const genericTones = tones.length === 2 && tones.includes('clear') && tones.includes('direct');

  return genericHeadline.has(headline) || (genericCta.has(cta) && genericTones);
}

function buildPromptSafeBase64(base64) {
  if (!base64 || typeof base64 !== 'string') {
    return '';
  }
  if (base64.length <= MAX_BASE64_CHARS_FOR_PROMPT) {
    return base64;
  }

  const head = base64.slice(0, Math.floor(MAX_BASE64_CHARS_FOR_PROMPT * 0.7));
  const tail = base64.slice(-Math.floor(MAX_BASE64_CHARS_FOR_PROMPT * 0.3));
  return `${head}...[truncated for token safety]...${tail}`;
}

function getCohereText(response) {
  if (typeof response?.text === 'string') {
    return response.text;
  }

  const maybeMessageText = response?.message?.content?.[0]?.text;
  if (typeof maybeMessageText === 'string') {
    return maybeMessageText;
  }

  throw new Error('Cohere response did not include text');
}

async function getBase64FromInput(file, adUrl) {
  if (file?.buffer) {
    return file.buffer.toString('base64');
  }

  if (adUrl) {
    const imageResponse = await axios.get(adUrl, {
      responseType: 'arraybuffer',
      timeout: 15000,
      validateStatus: () => true,
    });

    if (imageResponse.status !== 200) {
      throw new Error('Ad image URL could not be fetched');
    }

    return Buffer.from(imageResponse.data).toString('base64');
  }

  throw new Error('Provide either ad_image (file) or ad_url (string)');
}

async function analyzeAdCreative(file, adUrl, adDescription) {
  const descriptionText = adDescription?.trim()
    ? adDescription.trim()
    : `Image filename: ${file?.originalname || adUrl || 'unknown'}`;

  const response = await cohere.chat({
    model: 'command-a-03-2025',
    message: `You are an ad creative analyst. A user described their ad creative as follows:

"${descriptionText}"

Based on this description, return ONLY valid JSON with no extra text, no markdown:
{
  "headline": string,
  "sub_headline": string or null,
  "cta_text": string,
  "offer_type": "discount" or "trial" or "demo" or "feature" or "other",
  "tone_keywords": ["word1", "word2"],
  "target_audience_hint": string or null,
  "primary_color_hex": null
}

Rules:
- Extract headline from whatever the user described
- Never return "Ad Creative Unclear" or "Learn More" unless the description truly has zero information
- If CTA is not mentioned, infer it from the product type`
  });

  const parsed = parseJsonSafe(getCohereText(response));
  const normalized = normalizeAdAnalysisShape(parsed);
  return adAnalysisSchema.parse(normalized);
}

function textOf($el) {
  return $el.text().replace(/\s+/g, ' ').trim();
}

function findSubtitleElement($) {
  let el = $('h2').first();
  if (el.length) {
    return el;
  }

  el = $('[class*="subtitle" i], [class*="tagline" i]').first();
  return el;
}

function findCtaElement($) {
  const ctaRegex = /(get|start|try|book|buy|sign|free)/i;
  const candidates = $('a, button').toArray();
  const match = candidates.find((node) => {
    const value = textOf($(node));
    return ctaRegex.test(value);
  });
  return match ? $(match) : null;
}

function extractPageZonesAndHtml(rawHtml, baseUrl) {
  const $ = cheerio.load(rawHtml);

  const heroH1El = $('h1').first();
  const subtitleEl = findSubtitleElement($);
  const ctaEl = findCtaElement($);
  const socialProofEl = $('[class*="testimonial" i], [class*="review" i], [class*="trust" i]').first();

  const benefitItems = [];
  $('[class*="benefit" i], [class*="feature" i], [class*="why" i]').each((_, section) => {
    $(section)
      .find('li')
      .each((__, li) => {
        const t = textOf($(li));
        if (t) {
          benefitItems.push(t);
        }
      });
  });

  const pageZones = {
    hero_h1: heroH1El.length ? textOf(heroH1El) || null : null,
    hero_subtitle: subtitleEl.length ? textOf(subtitleEl) || null : null,
    cta_button: ctaEl?.length ? textOf(ctaEl) || null : null,
    benefits: benefitItems,
    social_proof: socialProofEl.length ? textOf(socialProofEl) || null : null,
    meta_title: $('title').first().length ? textOf($('title').first()) || null : null,
    meta_description: $('meta[name="description"]').attr('content') || null,
  };

  return {
    page_zones: pageZones,
    raw_html: rawHtml,
    base_url: baseUrl,
  };
}

async function scrapePage(url) {
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch (_error) {
    throw new Error('URL format is invalid');
  }

  const response = await axios.get(parsedUrl.toString(), {
    timeout: 15000,
    validateStatus: () => true,
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
    },
  });

  if (response.status !== 200) {
    throw new Error(`Page request returned status ${response.status}`);
  }

  return extractPageZonesAndHtml(response.data, parsedUrl.origin);
}

async function personalizeZones(adAnalysis, pageZones) {
  const message = `You are a CRO copywriter. Rewrite each landing page zone to match the ad's message.

Ad analysis: ${JSON.stringify(adAnalysis)}
Current page zones: ${JSON.stringify(pageZones)}

Rules:
1. Hero h1 must mirror the ad headline in meaning
2. Keep each field's character count within 20% of the original
3. CTA text must use the same action verb as the ad cta_text
4. Only add urgency language if offer_type is discount
5. Benefits must lead with outcomes not features
6. Never introduce claims, numbers, or product names not present in ad_analysis or page_zones
7. Preserve the brand name exactly as it appears

Return ONLY valid JSON with exactly the same keys as the page_zones object, replacing text values only. No extra keys, no markdown.`;

  const response = await cohere.chat({
    model: 'command-a-03-2025',
    message,
  });

  const text = getCohereText(response);
  const parsed = parseJsonSafe(text);

  const inputKeys = Object.keys(pageZones).sort();
  const outputKeys = Object.keys(parsed || {}).sort();

  if (JSON.stringify(inputKeys) !== JSON.stringify(outputKeys)) {
    throw new Error('Model output keys do not match page zones');
  }

  return parsed;
}

function absolutizeResourceLinks($, baseUrl) {
  const attrs = ['src', 'href'];
  attrs.forEach((attr) => {
    $(`[${attr}]`).each((_, el) => {
      const currentVal = $(el).attr(attr);
      if (!currentVal) {
        return;
      }

      try {
        const absolute = new URL(currentVal, baseUrl).toString();
        $(el).attr(attr, absolute);
      } catch (_error) {
        // Skip malformed URLs while preserving original attribute.
      }
    });
  });
}

function patchHtml(rawHtml, baseUrl, originalZones, newZones) {
  const $ = cheerio.load(rawHtml);
  const beforeCount = $('*').length;

  const changes = [];

  const setTextPreserveDom = ($el, updatedText) => {
    if (!$el.children().length) {
      $el.text(updatedText);
      return true;
    }

    const textNodes = $el
      .contents()
      .filter((_, node) => node.type === 'text');

    if (!textNodes.length) {
      return false;
    }

    textNodes.each((idx, node) => {
      node.data = idx === 0 ? ` ${updatedText} ` : '';
    });
    return true;
  };

  const updateTextIfChanged = (zone, $el, updatedValue) => {
    if (!$el || !$el.length || updatedValue == null) {
      return;
    }

    const originalText = textOf($el);
    const updatedText = String(updatedValue);
    if (originalText !== updatedText) {
      const didUpdate = setTextPreserveDom($el, updatedText);
      if (!didUpdate) {
        return;
      }
      changes.push({ zone, original: originalText, updated: updatedText });
    }
  };

  updateTextIfChanged('hero_h1', $('h1').first(), newZones.hero_h1);

  const subtitleEl = findSubtitleElement($);
  updateTextIfChanged('hero_subtitle', subtitleEl, newZones.hero_subtitle);

  const ctaEl = findCtaElement($);
  updateTextIfChanged('cta_button', ctaEl, newZones.cta_button);

  const titleEl = $('title').first();
  if (titleEl.length && newZones.meta_title != null) {
    const original = textOf(titleEl);
    const updated = String(newZones.meta_title);
    if (original !== updated) {
      titleEl.text(updated);
      changes.push({ zone: 'meta_title', original, updated });
    }
  }

  const metaDescEl = $('meta[name="description"]').first();
  if (metaDescEl.length && newZones.meta_description != null) {
    const original = metaDescEl.attr('content') || '';
    const updated = String(newZones.meta_description);
    if (original !== updated) {
      metaDescEl.attr('content', updated);
      changes.push({ zone: 'meta_description', original, updated });
    }
  }

  absolutizeResourceLinks($, baseUrl);

  const afterCount = $('*').length;
  if (beforeCount !== afterCount) {
    throw new Error('DOM integrity check failed');
  }

  const croTags = [];
  if (changes.some((item) => item.zone === 'hero_h1')) {
    croTags.push('message_match');
  }
  if (changes.some((item) => item.zone === 'cta_button')) {
    croTags.push('cta_aligned');
  }

  const updatedTexts = changes.map((item) => item.updated.toLowerCase()).join(' ');
  const hasUrgency = /(limited|today|now|hurry|ends soon|deadline|last chance)/i.test(updatedTexts);
  if (hasUrgency) {
    croTags.push('urgency_added');
  }

  return {
    patchedHtml: $.html(),
    diffSummary: changes,
    cro_tags: croTags,
  };
}

async function runPersonalization(adAnalysis, pageZones, rawHtml, baseUrl) {
  const newZones = await personalizeZones(adAnalysis, pageZones);
  return patchHtml(rawHtml, baseUrl, pageZones, newZones);
}

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'ad-lp-personalizer-backend', timestamp: new Date().toISOString() });
});

app.post('/api/analyze-ad', upload.single('ad_image'), async (req, res) => {
  try {
    const adUrl = req.body?.ad_url;
    const adAnalysis = await analyzeAdCreative(req.file, adUrl);
    res.json(adAnalysis);
  } catch (error) {
    console.error('[analyze-ad] failed:', error?.message || error);
    res.status(400).json({
      message: error?.message || 'Unable to analyze ad',
      ...(isProd ? {} : { debug: String(error?.stack || error) }),
    });
  }
});

app.post('/api/scrape-page', async (req, res) => {
  try {
    const { url } = req.body || {};
    if (!url || typeof url !== 'string') {
      return res.status(400).json({ message: 'Provide a valid page URL in JSON body' });
    }

    const scraped = await scrapePage(url);
    return res.json(scraped);
  } catch (error) {
    return res.status(400).json({
      message: `Could not fetch that page in a usable way: ${error.message || 'unknown reason'}`,
    });
  }
});

app.post('/api/personalize', async (req, res) => {
  try {
    const { ad_analysis: adAnalysis, page_zones: pageZones, raw_html: rawHtml, base_url: baseUrl } = req.body || {};

    if (!adAnalysis || !pageZones || !rawHtml || !baseUrl) {
      return res.status(400).json({
        message: 'ad_analysis, page_zones, raw_html, and base_url are required',
      });
    }

    const result = await runPersonalization(adAnalysis, pageZones, rawHtml, baseUrl);
    return res.json(result);
  } catch (error) {
    return res.status(400).json({ message: error.message || 'Unable to personalize page' });
  }
});

app.post('/api/generate', upload.single('ad_image'), async (req, res) => {
  const adUrl = req.body?.ad_url;
  const landingPageUrl = req.body?.landing_page_url;

  const stepDurations = {
    analyze_ad_ms: 0,
    scrape_page_ms: 0,
    personalize_ms: 0,
  };

  if (!landingPageUrl || typeof landingPageUrl !== 'string') {
    return res.status(400).json({ message: 'landing_page_url is required' });
  }

  let adAnalysis;
  try {
    const stepStart = Date.now();
    adAnalysis = await analyzeAdCreative(req.file, adUrl, req.body?.ad_description);
    stepDurations.analyze_ad_ms = Date.now() - stepStart;
    console.log(`[generate] Step 1 analyze-ad completed in ${stepDurations.analyze_ad_ms}ms`);
  } catch (error) {
    console.error('[generate] Step 1 analyze-ad failed:', error?.message || error);
    return res.status(400).json({
      message: 'Ad could not be analyzed — try a clearer image',
      ...(isProd ? {} : { debug: String(error?.message || error) }),
    });
  }

  let scraped;
  try {
    const stepStart = Date.now();
    scraped = await scrapePage(landingPageUrl);
    stepDurations.scrape_page_ms = Date.now() - stepStart;
    console.log(`[generate] Step 2 scrape-page completed in ${stepDurations.scrape_page_ms}ms`);
  } catch (error) {
    console.error('[generate] Step 2 scrape-page failed:', error?.message || error);
    return res.status(400).json({
      message: 'Landing page could not be scraped — check the URL is publicly accessible',
      ...(isProd ? {} : { debug: String(error?.message || error) }),
    });
  }

  try {
    const { page_zones: pageZones, raw_html: rawHtml, base_url: baseUrl } = scraped;

    if (isLowConfidenceAdAnalysis(adAnalysis)) {
      console.warn('[generate] low-confidence ad analysis detected; returning original copy without aggressive rewrites.');
      const safePatch = patchHtml(rawHtml, baseUrl, pageZones, pageZones);
      return res.json({
        ad_analysis: adAnalysis,
        diff_summary: safePatch.diffSummary,
        cro_tags: ['low_confidence_ad_analysis'],
        personalized_html: safePatch.patchedHtml,
        step_timings: stepDurations,
      });
    }

    const stepStart = Date.now();
    const { patchedHtml, diffSummary, cro_tags: croTags } = await runPersonalization(
      adAnalysis,
      pageZones,
      rawHtml,
      baseUrl,
    );
    stepDurations.personalize_ms = Date.now() - stepStart;
    console.log(`[generate] Step 3 personalize completed in ${stepDurations.personalize_ms}ms`);

    return res.json({
      ad_analysis: adAnalysis,
      diff_summary: diffSummary,
      cro_tags: croTags,
      personalized_html: patchedHtml,
      step_timings: stepDurations,
    });
  } catch (error) {
    console.error('[generate] Step 3 personalize failed:', error?.message || error);
    return res.json({
      ad_analysis: adAnalysis,
      diff_summary: [],
      cro_tags: [],
      personalized_html: scraped.raw_html,
      message: 'Personalization failed — original page returned unchanged',
      ...(isProd ? {} : { debug: String(error?.message || error) }),
      step_timings: stepDurations,
    });
  }
});

app.listen(port, () => {
  console.log(`Backend running at http://localhost:${port}`);
});

export { patchHtml };
