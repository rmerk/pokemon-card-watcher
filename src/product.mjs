// What a retailer will actually let you do, as one closed set.
// A boolean "in stock" cannot express the difference between a page that says
// InStock while the item is in-store-only and one you can buy online, and that
// difference is the whole point of the watcher.
export const AVAILABILITY = Object.freeze({
  IN_STOCK: 'IN_STOCK',
  IN_STORE_ONLY: 'IN_STORE_ONLY',
  QUEUED: 'QUEUED',
  OUT_OF_STOCK: 'OUT_OF_STOCK',
  UNAVAILABLE: 'UNAVAILABLE',
  CHALLENGE: 'CHALLENGE',
  UNKNOWN: 'UNKNOWN',
  ERROR: 'ERROR',
});

const KNOWN = new Set(Object.values(AVAILABILITY));

export function parseObservation(value, { id }) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Observation for ${id} is not an object`);
  }
  if (value.id !== id) {
    throw new Error(`Observation for ${id} carries id ${JSON.stringify(value.id)}`);
  }
  if (!KNOWN.has(value.availability)) {
    throw new Error(
      `Observation for ${id} has unknown availability ${JSON.stringify(value.availability)}`,
    );
  }
  const price = value.price ?? null;
  if (price !== null && !(typeof price === 'number' && Number.isFinite(price))) {
    throw new Error(`Observation for ${id} has a price that is not null or a finite number`);
  }
  return {
    id,
    label: typeof value.label === 'string' ? value.label : null,
    retailer: typeof value.retailer === 'string' ? value.retailer : null,
    url: typeof value.url === 'string' ? value.url : null,
    availability: value.availability,
    display: typeof value.display === 'string' ? value.display : null,
    evidence: typeof value.evidence === 'string' ? value.evidence : null,
    price,
    name: typeof value.name === 'string' ? value.name : null,
    seller: typeof value.seller === 'string' ? value.seller : null,
    maxPrice: typeof value.maxPrice === 'number' ? value.maxPrice : null,
    checkedAt: typeof value.checkedAt === 'string' ? value.checkedAt : null,
    latencyMs: typeof value.latencyMs === 'number' ? value.latencyMs : null,
    cached: value.cached === true,
  };
}

// Buyable means the retailer offers online checkout right now, the offer is
// first-party, and its price is known, positive, and inside the ceiling. A null
// price means no first-party offer was found, which is how a marketplace-only
// page presents itself. Treating that as buyable would buy from a reseller.
export function isBuyable(observation) {
  if (observation === null || typeof observation !== 'object') return false;
  if (observation.availability !== AVAILABILITY.IN_STOCK) return false;
  if (typeof observation.price !== 'number' || !(observation.price > 0)) return false;
  if (observation.maxPrice !== null && observation.price > observation.maxPrice) return false;
  return true;
}

// Blind means the watcher could not see the page at all, so a quiet state is
// not evidence that the item is out of stock.
export function isBlind(observation) {
  return (
    observation.availability === AVAILABILITY.CHALLENGE ||
    observation.availability === AVAILABILITY.ERROR ||
    observation.availability === AVAILABILITY.UNKNOWN
  );
}

// Classify what changed between two observations of the same watch.
export function transition(previous, next) {
  if (previous === undefined || previous === null) return 'seeded';
  if (isBuyable(next) && !isBuyable(previous)) return 'became_buyable';
  if (!isBuyable(next) && isBuyable(previous)) return 'stopped_being_buyable';
  if (previous.availability !== next.availability) return 'availability_changed';
  if (previous.price !== next.price) return 'price_changed';
  return 'unchanged';
}
