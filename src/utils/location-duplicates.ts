export type LocationCandidate = {
  name: string;
  count: number;
  latitude: number;
  longitude: number;
};

export type LocationDuplicateSuggestion = {
  first: LocationCandidate;
  second: LocationCandidate;
  distanceMeters: number;
  reason: '距离很近' | '名称相似';
};

function normalizedName(value: string) {
  return value.toLocaleLowerCase().replace(/[\s·•,，.。()（）\-_/]/g, '');
}

const NEAR = 120;
const MAX_DISTANCE = 2_000;
const LIMIT = 20;
const METERS_PER_DEGREE = 111_320;

function namesAreSimilar(left: string, right: string) {
  if (!left || !right || left === right) return false;
  if (Math.min(left.length, right.length) >= 2 && (left.includes(right) || right.includes(left))) return true;

  // A length difference and the minimum cost of any completed row are both
  // lower bounds on the final edit distance. Preserve the original 0.66 test.
  const length = Math.max(left.length, right.length);
  if (1 - Math.abs(left.length - right.length) / length < 0.66) return false;
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    let diagonal = row[0];
    row[0] = i;
    let minimum = i;
    for (let j = 1; j <= right.length; j++) {
      const above = row[j];
      row[j] = Math.min(row[j - 1] + 1, above + 1, diagonal + (left[i - 1] === right[j - 1] ? 0 : 1));
      minimum = Math.min(minimum, row[j]);
      diagonal = above;
    }
    if (1 - minimum / length < 0.66) return false;
  }
  return 1 - row[right.length] / length >= 0.66;
}

function distanceMeters(first: LocationCandidate, second: LocationCandidate) {
  const latitude = (first.latitude + second.latitude) / 2;
  const latitudeDistance = (first.latitude - second.latitude) * METERS_PER_DEGREE;
  const longitudeDistance = (first.longitude - second.longitude) * METERS_PER_DEGREE * Math.cos(latitude * Math.PI / 180);
  return Math.hypot(latitudeDistance, longitudeDistance);
}

type Match = { i: number; j: number; distance: number; reason: LocationDuplicateSuggestion['reason'] };

function compare(a: Match, b: Match) {
  return a.distance - b.distance || a.i - b.i || a.j - b.j;
}

// A latitude band and its two neighbors cover the search radius. Use each
// band's most poleward possible midpoint latitude for a conservative width:
// longitude degrees represent fewer meters at higher latitudes.
function findWithin(locations: LocationCandidate[], radius: number, matches: Match[]) {
  // One extra meter avoids excluding points exactly on a boundary by rounding.
  const span = (radius + 1) / METERS_PER_DEGREE;
  const bands = new Map<number, { width: number; columns: Map<number, number[]> }>();
  const names: string[] = [];
  const name = (i: number) => names[i] ??= normalizedName(locations[i].name);

  for (let j = 0; j < locations.length; j++) {
    const { latitude, longitude } = locations[j];
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
    const index = Math.floor(latitude / span);
    let band = bands.get(index);
    if (!band) {
      const edge = Math.min(90, (Math.abs(index + 0.5) + 1) * span);
      band = { width: span / Math.cos(edge * Math.PI / 180), columns: new Map() };
      bands.set(index, band);
    }
    const column = Math.floor(longitude / band.width);
    const items = band.columns.get(column);
    if (items) items.push(j);
    else band.columns.set(column, [j]);
  }

  for (let i = 0; i < locations.length; i++) {
    // Further rows cannot outrank any of the first twenty zero-distance pairs.
    if (matches[LIMIT - 1]?.distance === 0) break;
    const first = locations[i];
    if (!Number.isFinite(first.latitude) || !Number.isFinite(first.longitude)) continue;
    const index = Math.floor(first.latitude / span);
    for (let dy = -1; dy <= 1; dy++) {
      const band = bands.get(index + dy);
      if (!band) continue;
      const column = Math.floor(first.longitude / band.width);
      for (let dx = -1; dx <= 1; dx++) {
        const items = band.columns.get(column + dx);
        if (!items) continue;
        for (const j of items) {
          if (j <= i) continue;
          const last = matches[LIMIT - 1];
          if (last?.distance === 0 && last.i === i && j >= last.j) break;
          const meters = distanceMeters(first, locations[j]);
          if (meters > radius || (radius > NEAR && meters <= NEAR)) continue;
          const distance = Math.round(meters);
          if (last && distance > last.distance) continue;
          const match: Match = { i, j, distance, reason: meters <= NEAR ? '距离很近' : '名称相似' };
          if (last && compare(match, last) >= 0) continue;
          if (meters > NEAR && !namesAreSimilar(name(i), name(j))) continue;
          const position = matches.findIndex(item => compare(match, item) < 0);
          matches.splice(position < 0 ? matches.length : position, 0, match);
          if (matches.length > LIMIT) matches.pop();
        }
      }
    }
  }
}

export function findLocationDuplicates(locations: LocationCandidate[]): LocationDuplicateSuggestion[] {
  const matches: Match[] = [];
  findWithin(locations, NEAR, matches);
  // A 120.1 m name match can tie a nearby pair rounded to 120 m.
  if (matches.length < LIMIT || matches[LIMIT - 1].distance >= NEAR) {
    findWithin(locations, MAX_DISTANCE, matches);
  }
  return matches.map(({ i, j, distance, reason }) => ({
    first: locations[i], second: locations[j], distanceMeters: distance, reason,
  }));
}
