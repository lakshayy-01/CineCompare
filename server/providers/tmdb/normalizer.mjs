const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

export function normalizeTmdbMovie(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('TMDB movie payload must be an object.');
  }
  const id = Number(raw.id);
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (!Number.isSafeInteger(id) || id <= 0) throw new TypeError('TMDB movie id is invalid.');
  if (!title) throw new TypeError('TMDB movie title is missing.');

  const releaseDate = isRealIsoDate(raw.release_date) ? raw.release_date : null;
  const genres = Array.isArray(raw.genres)
    ? raw.genres.filter((g) => g && Number.isSafeInteger(Number(g.id)) && typeof g.name === 'string' && g.name.trim())
        .map((g) => ({ id: Number(g.id), name: g.name.trim() }))
    : [];

  const safePath = (value) => {
    if (typeof value !== 'string' || !/^\/[A-Za-z0-9_./-]+$/.test(value)) return null;
    if (value.split('/').some((part) => part === '.' || part === '..')) return null;
    return value;
  };

  return Object.freeze({
    externalId: String(id),
    title,
    overview: typeof raw.overview === 'string' && raw.overview.trim() ? raw.overview.trim() : null,
    releaseDate,
    originalLanguage: typeof raw.original_language === 'string' && /^[a-z]{2,3}$/i.test(raw.original_language)
      ? raw.original_language.toLowerCase() : null,
    genres,
    posterPath: safePath(raw.poster_path),
    backdropPath: safePath(raw.backdrop_path),
  });
}
