import { DeviceEventEmitter } from 'react-native';
import { config } from '../config';
import { haversineM, isPlausibleLocation } from '../geo';
import { getNarrationLanguage, t } from '../i18n';
import { getSessionState } from '../preferences';
import type { LocationSample, Poi, TripStatus } from '../types';
import { effectiveSpeedKmh, evaluateMoving } from './motion';
import {
  emptyStatus,
  getLlmCalls,
  getNarratedIds,
  getNarration,
  getNarrationBackend,
  getSpeedThresholdKmh,
  getStatus,
  incrementLlmCalls,
  markNarrated,
  recordVisit,
  resetTripMemory,
  saveNarration,
  setStatus,
} from './store';
import {
  getCurrentLocation,
  getLocationOverride,
  getRealLocation,
  getTripLocation,
  requestLocationPermission,
  setDriveSimActive,
} from './location';
import { generateNarration } from './narration';
import { generateOrientNarration } from './narration/orient';
import {
  resolveOrientSubjects,
  type OrientResolution,
  type OrientResult,
  type OrientSubject,
} from './orient';
import { rankPois } from './poi/discover';
import { selectPoisForNarration } from './poi/rankWithDecision';
import { discoverForNarration } from './prefetch';
import { applyHoursPolicy, lookupOpeningHours } from './places';
import {
  configureDriveQueue,
  onDriveTick,
  resetDriveQueue,
  skipDriveTeaser,
} from './driveQueue';
import {
  runRoadGuideWorkflow,
  SlingshotConfigError,
  slingshotConfigured,
} from './slingshot';
import { speak, stopSpeaking } from './tts';
import { getWeather } from './weather';

export const STATUS_EVENT = 'rtag-status';

configureDriveQueue({
  narrateFull: async (poi: Poi) => {
    await narrateFixedPoi(poi);
  },
});

type BackgroundActionsApi = {
  isRunning: () => boolean;
  start: (
    task: (args?: Record<string, unknown>) => Promise<void>,
    options: Record<string, unknown>,
  ) => Promise<void>;
  stop: () => Promise<void>;
};

/**
 * Resolve the background-actions singleton across Metro CJS/ESM interop.
 * Native start is best-effort — the in-app tick timer still drives narration.
 */
function getBackgroundActions(): BackgroundActionsApi | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('react-native-background-actions') as
      | BackgroundActionsApi
      | { default?: BackgroundActionsApi };
    const svc =
      mod && typeof (mod as BackgroundActionsApi).isRunning === 'function'
        ? (mod as BackgroundActionsApi)
        : (mod as { default?: BackgroundActionsApi }).default;
    if (
      svc &&
      typeof svc.isRunning === 'function' &&
      typeof svc.start === 'function' &&
      typeof svc.stop === 'function'
    ) {
      return svc;
    }
  } catch (error) {
    console.warn('background-actions unavailable', error);
  }
  return null;
}

const motionSamples: LocationSample[] = [];
let cachedSpeedThresholdKmh = config.drivingSpeedThresholdKmh;
let tickTimer: ReturnType<typeof setInterval> | null = null;
let ticking = false;
let narrateTail: Promise<unknown> = Promise.resolve();

function emit(status: TripStatus) {
  DeviceEventEmitter.emit(STATUS_EVENT, status);
}

async function patch(partial: Partial<TripStatus>): Promise<TripStatus> {
  const status = await setStatus(partial);
  emit(status);
  return status;
}

/** Enrich sample with displacement-derived speed; return moving? + sample. */
function pushMotionSample(location: LocationSample): {
  moving: boolean;
  sample: LocationSample;
} {
  const prev = motionSamples[motionSamples.length - 1];
  const sample: LocationSample = {
    ...location,
    speedKmh: effectiveSpeedKmh(prev, location),
  };
  motionSamples.push(sample);
  while (motionSamples.length > config.sustainedSpeedSamples) {
    motionSamples.shift();
  }
  const moving = evaluateMoving({
    speedSamples: motionSamples.map(s => s.speedKmh),
    locations: motionSamples,
    thresholdKmh: cachedSpeedThresholdKmh,
    neededSamples: config.sustainedSpeedSamples,
  });
  return { moving, sample };
}

async function keepAliveTask() {
  const bg = getBackgroundActions();
  await new Promise<void>(resolve => {
    const handle = setInterval(() => {
      if (!bg || !bg.isRunning()) {
        clearInterval(handle);
        resolve();
      }
    }, 5000);
  });
}

async function startForegroundKeepAlive(): Promise<void> {
  const bg = getBackgroundActions();
  if (!bg || bg.isRunning()) {
    return;
  }
  await bg.start(keepAliveTask, {
    taskName: 'Trip',
    taskTitle: t('tripActive'),
    taskDesc: t('appName'),
    taskIcon: { name: 'ic_launcher', type: 'mipmap' },
      color: '#ff7a59',
    linkingURI: 'roadtripaudioguide://trip',
    foregroundServiceType: ['location'],
  });
}

async function stopForegroundKeepAlive(): Promise<void> {
  const bg = getBackgroundActions();
  if (!bg || !bg.isRunning()) {
    return;
  }
  await bg.stop();
}

export async function startTrip(): Promise<TripStatus> {
  const allowed = await requestLocationPermission();
  if (!allowed) {
    return patch({ tripActive: false, message: t('permissionNeeded') });
  }
  await resetTripMemory();
  resetDriveQueue();
  motionSamples.length = 0;
  cachedSpeedThresholdKmh = await getSpeedThresholdKmh();
  // Motion sim runs only during the trip, starting at the fake pin.
  setDriveSimActive(true);
  const startPin = await getTripLocation().catch(() => null);
  // Wipe Around / prior-trip story so Drive never inherits “Latest place”.
  await patch({
    ...emptyStatus(),
    tripActive: true,
    llmCalls: 0,
    drivePhase: 'idle',
    lastLocation: startPin ?? undefined,
    lastNarration: undefined,
    lastPoiTitle: undefined,
    lastPoiIds: undefined,
    lastPoiMarkers: undefined,
    lastExposureId: undefined,
    upcomingPoi: undefined,
    teaserText: undefined,
    message: t('tripActive'),
  });

  try {
    await startForegroundKeepAlive();
  } catch (error) {
    console.warn('foreground keep-alive failed; trip continues in-app', error);
  }

  if (!tickTimer) {
    tickTimer = setInterval(() => {
      void drivingTick().catch(error =>
        console.warn('drivingTick failed', error),
      );
    }, config.locationTickMs);
  }
  void drivingTick().catch(error => console.warn('drivingTick failed', error));
  return getStatus();
}

export async function endTrip(): Promise<TripStatus> {
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
  try {
    await stopForegroundKeepAlive();
  } catch {
    // ignore
  }
  resetDriveQueue();
  await stopSpeaking();
  setDriveSimActive(false);
  // Snap status pin back to the static fake location (or drop the moving fix).
  const override = getLocationOverride();
  const parked = override
    ? {
        latitude: override.latitude,
        longitude: override.longitude,
        speedKmh: 0,
        timestamp: Date.now(),
        accuracyM: 5,
      }
    : undefined;
  return patch({
    tripActive: false,
    moving: false,
    drivePhase: 'idle',
    lastLocation: parked,
    upcomingPoi: undefined,
    teaserText: undefined,
    lastNarration: undefined,
    lastPoiTitle: undefined,
    lastPoiIds: undefined,
    lastPoiMarkers: undefined,
    lastExposureId: undefined,
    message: t('tripIdle'),
  });
}

export async function skipUpcomingTeaser(): Promise<TripStatus> {
  await skipDriveTeaser();
  return getStatus();
}

export async function drivingTick(): Promise<void> {
  if (ticking) {
    return;
  }
  ticking = true;
  try {
    const status = await getStatus();
    if (!status.tripActive) {
      return;
    }
    let location: LocationSample;
    try {
      location = await getTripLocation();
    } catch (error) {
      console.warn('location failed', error);
      await patch({ message: t('locationFailed') });
      return;
    }
    const { moving, sample } = pushMotionSample(location);
    // Motion state is shown on Drive UI — do not put it in `message`
    // (that feeds the global toast and flashes on Plan).
    await patch({
      lastLocation: sample,
      moving,
    });
    if (!moving) {
      return;
    }
    await onDriveTick(sample, [...motionSamples]);
    await patch({ lastTriggerAt: Date.now() });
  } finally {
    ticking = false;
  }
}

export async function walkingNow(): Promise<TripStatus> {
  const allowed = await requestLocationPermission();
  if (!allowed) {
    return patch({ message: t('permissionNeeded') });
  }
  await patch({ message: t('walkingBusy') });
  let location: LocationSample;
  try {
    location = await getCurrentLocation();
  } catch (error) {
    console.warn('location failed', error);
    return patch({ message: t('locationFailed') });
  }
  await patch({ lastLocation: location });
  // Same as Next: do not re-tell a place heard recently at this stop.
  await maybeNarrate(location, 'walking', { skipHeard: true });
  return setStatus({});
}

async function deliverOrient(
  subject: OrientSubject,
  resolution: OrientResolution,
  location?: LocationSample,
): Promise<OrientResult> {
  const calls = await getLlmCalls();
  if (calls >= config.maxLlmCallsPerTrip) {
    return {
      resolution,
      narration: '',
      message: t('llmCap'),
      location,
      historySaved: false,
    };
  }
  let narration: string;
  try {
    narration = await generateOrientNarration(subject);
    await incrementLlmCalls();
  } catch (error) {
    console.warn('orient failed', error);
    return {
      resolution,
      narration: '',
      message: t('llmFailed'),
      location,
      historySaved: false,
    };
  }
  const spoken = await speak(narration);
  return {
    resolution: { default: subject, alternates: resolution.alternates },
    narration,
    message: spoken ? subject.title : t('ttsMissing'),
    location,
    historySaved: false,
  };
}

export async function confirmOrientVisit(
  result: OrientResult,
): Promise<OrientResult> {
  if (result.historySaved || !result.location || !result.narration.trim()) {
    return result;
  }
  const subject = result.resolution.default;
  const slug = subject.title.trim().toLowerCase().replace(/\s+/g, '_');
  const poiId = subject.poi?.id ?? `orient:${subject.kind}:${slug}`;
  await recordVisit({
    poiId,
    title: subject.title,
    summary: subject.summary || subject.formattedAddress,
    source: subject.poi?.source ?? 'wikipedia',
    latitude: result.location.latitude,
    longitude: result.location.longitude,
    mode: 'walking',
    narrationExcerpt: result.narration.slice(0, 280),
    category:
      subject.kind === 'settlement'
        ? 'orient_settlement'
        : subject.poi?.category,
  });
  return { ...result, historySaved: true };
}

export async function whereAmINow(): Promise<OrientResult> {
  await stopSpeaking();
  const allowed = await requestLocationPermission();
  if (!allowed) {
    return {
      resolution: {
        default: { kind: 'settlement', title: '', summary: '' },
        alternates: [],
      },
      narration: '',
      message: t('permissionNeeded'),
    };
  }
  let location: LocationSample;
  try {
    location = await getCurrentLocation();
  } catch (error) {
    console.warn('location failed', error);
    return {
      resolution: {
        default: { kind: 'settlement', title: '', summary: '' },
        alternates: [],
      },
      narration: '',
      message: t('locationFailed'),
    };
  }
  await patch({ lastLocation: location, message: t('orientBusy') });

  let resolution: OrientResolution;
  try {
    resolution = await resolveOrientSubjects(location);
  } catch (error) {
    console.warn('orient resolve failed', error);
    return {
      resolution: {
        default: { kind: 'settlement', title: '', summary: '' },
        alternates: [],
      },
      narration: '',
      message: `${t('offlineSkip')} (${String(error).slice(0, 80)})`,
    };
  }

  const result = await deliverOrient(resolution.default, resolution, location);
  await patch({ message: result.message });
  return result;
}

export async function orientForSubject(
  subject: OrientSubject,
  resolution: OrientResolution,
  location?: LocationSample,
): Promise<OrientResult> {
  await stopSpeaking();
  const result = await deliverOrient(subject, resolution, location);
  await patch({ message: result.message });
  return result;
}

export async function narrateNext(): Promise<TripStatus> {
  await stopSpeaking();
  const allowed = await requestLocationPermission();
  if (!allowed) {
    return patch({ message: t('permissionNeeded') });
  }
  await patch({ message: t('nextBusy') });
  let location: LocationSample;
  try {
    location = (await getStatus()).lastLocation ?? (await getCurrentLocation());
  } catch (error) {
    console.warn('location failed', error);
    return patch({ message: t('locationFailed') });
  }
  await patch({ lastLocation: location });
  const mode = (await getStatus()).tripActive ? 'driving' : 'walking';
  await maybeNarrate(location, mode, { skipHeard: true });
  return setStatus({});
}

async function maybeNarrate(
  location: LocationSample,
  mode: 'driving' | 'walking',
  opts?: { skipHeard?: boolean },
): Promise<void> {
  const run = () => narrateOnce(location, mode, opts);
  const next = narrateTail.then(run, run);
  narrateTail = next;
  await next;
}

/** Full narration for a POI already chosen by the Drive v2 queue. */
async function narrateFixedPoi(poi: Poi): Promise<void> {
  const run = () =>
    deliverNarration([poi], 'driving', {
      extras: [],
      skipNewExposure: true,
    });
  const next = narrateTail.then(run, run);
  narrateTail = next;
  await next;
}

function slingshotMoodLabel(mood: string | null | undefined): string {
  if (mood === 'history' || mood === 'nature' || mood === 'surprise') {
    return mood;
  }
  return 'curious';
}

async function narrateViaSlingshot(location: LocationSample): Promise<void> {
  if (!slingshotConfigured()) {
    await patch({ message: t('slingshotMisconfigured') });
    return;
  }
  const calls = await getLlmCalls();
  if (calls >= config.maxLlmCallsPerTrip) {
    await patch({ message: t('llmCap') });
    return;
  }

  // Use trip location (honors debug fake pin). Slingshot picks place + weather
  // from the same coords — do not swap in real GPS here.
  await patch({ message: t('slingshotBusy') });
  const session = await getSessionState();
  try {
    const packaged = await runRoadGuideWorkflow({
      latitude: location.latitude,
      longitude: location.longitude,
      language: getNarrationLanguage(),
      mood: slingshotMoodLabel(session.mood),
      mode: 'walk',
      radiusMeters: config.walkingPoiRadiusM,
    });
    await incrementLlmCalls();
    const place = packaged.place;
    const placePoint = {
      latitude: place.lat,
      longitude: place.lon,
    };
    const distM =
      Number.isFinite(place.lat) && Number.isFinite(place.lon)
        ? haversineM(location, placePoint)
        : Infinity;
    // Guard against workflow returning a far-away landmark (e.g. NYC from London).
    const maxDistM = Math.max(config.walkingPoiRadiusM * 5, 4_000);
    if (!isPlausibleLocation(placePoint) || distM > maxDistM) {
      console.warn(
        'slingshot place too far; falling back to local',
        place.title,
        distM,
      );
      await narrateOnce(location, 'walking', {
        skipHeard: true,
        forceLocal: true,
      });
      return;
    }
    const poi: Poi = {
      id: `wiki:${place.pageid}`,
      title: place.title,
      summary: place.why || packaged.narration.script.slice(0, 280),
      location: placePoint,
      source: 'wikipedia',
      extractLength: packaged.narration.script.length,
      isOutdoor: true,
      isIndoorVenue: false,
      distanceM: place.distMeters ?? distM,
      weatherCaveat: packaged.weather.caution || undefined,
    };
    const extras: string[] = [];
    if (packaged.weather.caution) {
      extras.push(packaged.weather.caution);
    } else if (
      packaged.weather.rainingNow ||
      packaged.weather.rainRisk === 'medium' ||
      packaged.weather.rainRisk === 'high'
    ) {
      extras.push(packaged.weather.summary);
    }
    await deliverNarration([poi], 'walking', {
      extras,
      preparedText: packaged.narration.script,
    });
  } catch (error) {
    console.warn('slingshot narration failed', error);
    if (error instanceof SlingshotConfigError) {
      await patch({ message: t('slingshotMisconfigured') });
      return;
    }
    await patch({ message: t('slingshotFailed') });
  }
}

async function narrateOnce(
  location: LocationSample,
  mode: 'driving' | 'walking',
  opts?: { skipHeard?: boolean; forceLocal?: boolean },
): Promise<void> {
  const narrationBackend = await getNarrationBackend();
  if (
    mode === 'walking' &&
    narrationBackend === 'slingshot' &&
    !opts?.forceLocal
  ) {
    await narrateViaSlingshot(location);
    return;
  }

  const skipHeard = mode === 'driving' || Boolean(opts?.skipHeard);
  const radius =
    mode === 'walking' ? config.walkingPoiRadiusM : config.drivingPoiRadiusM;
  let pois: Poi[] = [];
  try {
    pois = await discoverForNarration(location, radius, mode);
    if (mode === 'walking' && pois.length === 0) {
      pois = await discoverForNarration(
        location,
        Math.max(radius, 3000),
        mode,
      );
    }
  } catch (error) {
    console.warn('poi discovery failed', error);
    await patch({
      message: `${t('offlineSkip')} (${String(error).slice(0, 80)})`,
    });
    return;
  }
  const narrated = new Set(await getNarratedIds());
  const pickCandidates = (list: Poi[]) =>
    rankPois(skipHeard ? list.filter(poi => !narrated.has(poi.id)) : list);
  let candidates = pickCandidates(pois);
  if (mode === 'walking' && candidates.length === 0 && skipHeard) {
    pois = await discoverForNarration(
      location,
      Math.max(radius, 3000),
      mode,
    );
    candidates = pickCandidates(pois);
  }
  if (candidates.length === 0) {
    await patch({ message: skipHeard ? t('noMorePoi') : t('noPoi') });
    return;
  }

  const extras: string[] = [];
  if (mode === 'walking') {
    // Weather must reflect where the user actually is, even if POIs use a debug location.
    let weatherLat = location.latitude;
    let weatherLon = location.longitude;
    try {
      const real = await getRealLocation();
      weatherLat = real.latitude;
      weatherLon = real.longitude;
    } catch {
      // Keep POI coordinates if real GPS is unavailable.
    }
    const weather = await getWeather(weatherLat, weatherLon);
    if (weather?.caveat) {
      extras.push(weather.caveat);
    }
    candidates = candidates.map(poi => ({
      ...poi,
      weatherCaveat:
        poi.isOutdoor && weather?.caveat ? weather.caveat : poi.weatherCaveat,
    }));
  }

  // Hours for both walk & drive — skip closed indoor (museum at night).
  {
    const withHours: Poi[] = [];
    for (const poi of candidates.slice(0, 8)) {
      const hours = await lookupOpeningHours(poi);
      let primary;
      try {
        const { getOrClassifyPoi } = await import('../preferences');
        primary = (await getOrClassifyPoi(poi)).primaryCategory;
      } catch {
        primary = undefined;
      }
      const next = applyHoursPolicy(
        {
          ...poi,
          hours: hours ?? poi.hours,
        },
        { primaryCategory: primary },
      );
      if (next) {
        withHours.push(next);
      }
    }
    candidates = rankPois(withHours);
    if (candidates.length === 0) {
      await patch({ message: skipHeard ? t('noMorePoi') : t('noPoi') });
      return;
    }
  }

  // Heuristic shortlist first; Clef (when enabled) re-ranks before Gemini writes.
  const selected = await selectPoisForNarration(candidates, mode);
  await deliverNarration(selected, mode, { extras });
}

async function deliverNarration(
  selected: Poi[],
  mode: 'driving' | 'walking',
  opts: { extras: string[]; skipNewExposure?: boolean; preparedText?: string },
): Promise<void> {
  const extras = opts.extras;
  // v2: bust scripts that hallucinated weather before the rain-prompt fix.
  const cacheKey = `v2|${selected.map(p => p.id).join('|')}`;
  let text = opts.preparedText?.trim() || (await getNarration(cacheKey));
  if (!text) {
    const calls = await getLlmCalls();
    if (calls >= config.maxLlmCallsPerTrip) {
      await patch({ message: t('llmCap') });
      return;
    }
    try {
      text = await generateNarration(selected, mode, extras);
      await incrementLlmCalls();
      await saveNarration(cacheKey, text);
    } catch (error) {
      console.warn('narration failed', error);
      await patch({ message: t('llmFailed') });
      return;
    }
  } else if (opts.preparedText) {
    await saveNarration(cacheKey, text);
  }
  for (const poi of selected) {
    await markNarrated(poi.id);
  }
  // One history entry per story — primary place only (avoids near-duplicate rows).
  const primary = selected[0];
  let lastExposureId: string | undefined = (await getStatus()).lastExposureId;
  if (primary) {
    await recordVisit({
      poiId: primary.id,
      title: primary.title,
      category: primary.category,
      summary: primary.summary,
      source: primary.source,
      latitude: primary.location.latitude,
      longitude: primary.location.longitude,
      mode,
      narrationExcerpt: text.slice(0, 280),
    });
    if (!opts.skipNewExposure) {
      try {
        const {
          buildExposureContext,
          getOrClassifyPoi,
          recordExposure,
        } = await import('../preferences');
        const classification = await getOrClassifyPoi(primary);
        const weatherOk = extras.length > 0 ? false : null;
        const exposure = await recordExposure({
          poiId: primary.id,
          categories: classification.categories,
          primaryCategory: classification.primaryCategory,
          context: buildExposureContext(mode, { weatherOk }),
          viable: true,
        });
        lastExposureId = exposure.id;
      } catch (error) {
        console.warn('exposure record failed', error);
      }
    }
  }
  const spoken = await speak(text);
  const llmCalls = await getLlmCalls();
  // Map shows only the focal place (Gemini may still weave nearby context into the script).
  const focus = selected[0];
  const focusOk = focus && isPlausibleLocation(focus.location);
  await patch({
    lastNarration: text,
    lastPoiTitle: focus?.title,
    lastPoiIds: selected.map(poi => poi.id),
    lastExposureId,
    lastPoiMarkers: focusOk
      ? [
          {
            id: focus.id,
            title: focus.title,
            latitude: focus.location.latitude,
            longitude: focus.location.longitude,
          },
        ]
      : [],
    llmCalls,
    upcomingPoi: undefined,
    teaserText: undefined,
    message: spoken ? focus?.title ?? t('appName') : t('ttsMissing'),
  });
}

export async function headlessTripTask() {
  await keepAliveTask();
}
