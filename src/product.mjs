export function parseOffer(value, index) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Fetcher returned offers[${index}] that is not an object`);
  }
  if (value.sku !== null && typeof value.sku !== 'string') {
    throw new Error(`Fetcher returned offers[${index}].sku that is not null or a string`);
  }
  if (value.price !== null && !(typeof value.price === 'number' && Number.isFinite(value.price))) {
    throw new Error(`Fetcher returned offers[${index}].price that is not null or a finite number`);
  }
  if (value.availability !== null && typeof value.availability !== 'string') {
    throw new Error(`Fetcher returned offers[${index}].availability that is not null or a string`);
  }
  if (value.seller !== null && typeof value.seller !== 'string') {
    throw new Error(`Fetcher returned offers[${index}].seller that is not null or a string`);
  }

  return {
    sku: value.sku,
    price: value.price,
    availability: value.availability,
    seller: value.seller,
  };
}

export function parseSnapshot(payload, { url, now }) {
  if (payload?.ok !== true) {
    throw new Error(`Fetcher reported failure: ${payload?.error ?? 'unknown error'}`);
  }
  if (typeof payload.name !== 'string') {
    throw new Error('Fetcher returned a name that is not a string');
  }
  if (!Array.isArray(payload.offers)) {
    throw new Error('Fetcher returned offers that are not an array');
  }

  return {
    name: payload.name,
    url,
    checkedAt: now.toISOString(),
    offers: payload.offers.map((offer, index) => parseOffer(offer, index)),
  };
}

export function isInStock(offer) {
  if (offer === null || typeof offer !== 'object') return false;
  if (typeof offer.availability !== 'string') return false;
  const segment = offer.availability.split('/').at(-1);
  return segment.toLowerCase() === 'instock';
}

export function selectOffer(offers, { seller, maxPrice = null }) {
  const wanted = seller.toLowerCase();
  const hasMaxPrice = maxPrice !== null && maxPrice !== undefined;

  for (const offer of offers) {
    if (typeof offer.seller !== 'string' || offer.seller.toLowerCase() !== wanted) continue;
    if (
      hasMaxPrice &&
      (typeof offer.price !== 'number' || !Number.isFinite(offer.price) || offer.price > maxPrice)
    ) {
      continue;
    }
    return offer;
  }

  return null;
}
