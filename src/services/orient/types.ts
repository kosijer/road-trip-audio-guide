import type { LocationSample, Poi } from '../../types';

export type OrientSubjectKind = 'venue' | 'settlement';

export type OrientSubject = {
  kind: OrientSubjectKind;
  title: string;
  summary: string;
  /** Present when kind === venue (Wikipedia / OSM POI). */
  poi?: Poi;
  formattedAddress?: string;
};

export type OrientResolution = {
  default: OrientSubject;
  alternates: OrientSubject[];
};

export type OrientResult = {
  resolution: OrientResolution;
  narration: string;
  message: string;
  location?: LocationSample;
  historySaved?: boolean;
};