export interface AdAnalysis {
  headline: string;
  sub_headline: string | null;
  cta_text: string;
  offer_type: 'discount' | 'trial' | 'demo' | 'feature' | 'other';
  tone_keywords: string[];
  target_audience_hint: string | null;
  primary_color_hex: string | null;
}

export interface DiffItem {
  zone: string;
  original: string;
  updated: string;
}

export interface GenerateResult {
  ad_analysis: AdAnalysis;
  diff_summary: DiffItem[];
  cro_tags: string[];
  personalized_html: string;
}
