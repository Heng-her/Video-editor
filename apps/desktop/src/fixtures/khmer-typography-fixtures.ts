export type KhmerTextAlignment = 'top' | 'center' | 'bottom';

export interface KhmerTypographyFixture {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly text: string;
  readonly fontSize: number;
  readonly bold: boolean;
  readonly textColorHex: string;
  readonly boxBackground: boolean;
  readonly alignment: KhmerTextAlignment;
  readonly marginV: number;
  readonly fadeInMs: number;
  readonly fadeOutMs: number;
}

/** Real Khmer Unicode test sentences covering subscript stacking, diacritics, mixed script, and multiline spacing. */
export const KHMER_TYPOGRAPHY_FIXTURES: readonly KhmerTypographyFixture[] = [
  {
    id: 'khmer_subscripts_combining',
    label: 'ជើងព្យញ្ជនៈ & ស្រៈផ្សំ',
    description: 'Tests stacked subscripts (្ក, ្ត, ្រ, ្ន) and combining vowel/diacritic marks.',
    text: 'សួស្តីកម្ពុជា — ស្ថានភាពប្រវត្តិសាស្ត្រ និងការអភិវឌ្ឍន៍បច្ចេកវិទ្យា\nសាកល្បងសញ្ញាវណ្ណយុត្តិ៖ ខ្ញុំ ចាំ ផ្តាំ ប៉ុន្តែ ប្រព័ន្ធ ត្រឹមត្រូវ',
    fontSize: 44,
    bold: false,
    textColorHex: '#FFFFFF',
    boxBackground: true,
    alignment: 'bottom',
    marginV: 48,
    fadeInMs: 0,
    fadeOutMs: 0,
  },
  {
    id: 'khmer_english_mixed',
    label: 'ខ្មែរ + English លាយគ្នា',
    description: 'Tests mixed Latin and Khmer baseline alignment, digits, and bold weight.',
    text: 'កម្មវិធី VideoForge AI (Desktop v1.0)\nនាំចេញវីដេអូ 1080p / 4K ជាមួយ H.264 និងលេខខ្មែរ ២០២៦',
    fontSize: 48,
    bold: true,
    textColorHex: '#FACC15',
    boxBackground: true,
    alignment: 'center',
    marginV: 40,
    fadeInMs: 300,
    fadeOutMs: 300,
  },
  {
    id: 'khmer_multiline_spacing',
    label: 'បន្ទាត់ច្រើន & Line Spacing',
    description: 'Verifies tall ascenders and subscripts do not collide across stacked subtitle lines.',
    text: 'បន្ទាត់ទី១៖ ព្រះរាជាណាចក្រកម្ពុជា មានអរិយធម៌ដ៏រុងរឿង\nបន្ទាត់ទី២៖ ប្រព័ន្ធរៀបចំអក្សរខ្មែរ HarfBuzz + FreeType + libass\nបន្ទាត់ទី៣៖ ពិនិត្យគម្លាតបន្ទាត់ ជើងអក្សរ និងស្រៈខាងលើ ខាងក្រោម',
    fontSize: 38,
    bold: false,
    textColorHex: '#E0F2FE',
    boxBackground: false,
    alignment: 'center',
    marginV: 36,
    fadeInMs: 250,
    fadeOutMs: 250,
  },
];

