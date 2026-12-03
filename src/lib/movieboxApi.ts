// File: src/lib/movieboxApi.ts

export const MOVIEBOX_API_BASE = "https://moviebox-api-main-omega.vercel.app";

export interface MovieBoxStream {
  source: string;
  format: string;
  quality: string;
  quality_value: number;
  url: string;
  size_mb: number;
  codec?: string;
  headers?: Record<string, string>;
}

export interface MovieBoxCaption {
  id: string;
  language: string;
  code: string;
  url: string;
}

// ১. MovieBox থেকে সার্চ রেজাল্ট আনা
export async function searchMovieBox(query: string, page = 1) {
  if (!query.trim()) return [];
  try {
    const res = await fetch(
      `${MOVIEBOX_API_BASE}/search?q=${encodeURIComponent(query)}&page=${page}`
    );
    if (!res.ok) return [];
    const data = await res.json();
    return (data.results || []).map((item: any) => ({
      id: `mb_${item.subject_id}`,
      subject_id: item.subject_id,
      title: item.title,
      type: item.type === "Movie" ? "Movie" : "Series",
      year: item.release_date ? Number(item.release_date.slice(0, 4)) : undefined,
      rating: item.imdb_rating ? Number(item.imdb_rating) : undefined,
      genre: item.genre || "Drama",
      poster_url: item.cover,
      backdrop_url: item.cover,
      is_moviebox: true,
    }));
  } catch (err) {
    console.error("MovieBox search error:", err);
    return [];
  }
}

// ২. মুভি বা সিরিজের বিস্তারিত তথ্য এবং সিজন/এপিসোড তালিকা আনা
export async function fetchMovieBoxDetail(subjectId: string) {
  const cleanId = subjectId.replace(/^mb_/, "");
  const res = await fetch(`${MOVIEBOX_API_BASE}/detail/${cleanId}`);
  if (!res.ok) throw new Error("Failed to fetch MovieBox detail");
  const data = await res.json();

  let seasons: any[] = [];
  if (data.type !== "Movie") {
    const epRes = await fetch(`${MOVIEBOX_API_BASE}/episodes/${cleanId}`);
    if (epRes.ok) {
      const epData = await epRes.json();
      seasons = (epData.seasons || []).map((s: any) => ({
        id: `s_${s.season}`,
        season_number: s.season,
        title: `Season ${s.season}`,
        episodes: Array.from({ length: s.episode_count || 1 }, (_, i) => ({
          id: `s${s.season}_e${i + 1}`,
          episode_number: i + 1,
          title: `Episode ${i + 1}`,
          url: `moviebox://${cleanId}?se=${s.season}&ep=${i + 1}`,
          download_url: `moviebox://${cleanId}?se=${s.season}&ep=${i + 1}&dl=1`,
        })),
      }));
    }
  }

  return {
    id: `mb_${data.subject_id}`,
    subject_id: data.subject_id,
    title: data.title,
    type: data.type === "Movie" ? "Movie" : "Series",
    description: data.description || "",
    year: data.release_date ? Number(data.release_date.slice(0, 4)) : undefined,
    rating: data.imdb_rating ? Number(data.imdb_rating) : undefined,
    genre: data.genre || "Drama",
    poster_url: data.cover,
    backdrop_url: data.cover,
    languages: data.language ? [data.language] : [],
    video_url: data.type === "Movie" ? `moviebox://${cleanId}?se=0&ep=0` : "",
    download_url: data.type === "Movie" ? `moviebox://${cleanId}?se=0&ep=0&dl=1` : "",
    seasons,
    is_moviebox: true,
  };
}

// ৩. 1080p/720p/480p স্ট্রিম লিংক এবং সাবটাইটেল আনা
export async function fetchMovieBoxStreamsAndSubs(
  subjectId: string,
  se = 0,
  ep = 0
): Promise<{ streams: MovieBoxStream[]; captions: MovieBoxCaption[] }> {
  const cleanId = subjectId.replace(/^mb_/, "");
  const [streamRes, capRes] = await Promise.all([
    fetch(`${MOVIEBOX_API_BASE}/api/stream/${cleanId}?se=${se}&ep=${ep}`),
    fetch(`${MOVIEBOX_API_BASE}/api/stream/${cleanId}/captions?se=${se}&ep=${ep}`),
  ]);

  const streamData = streamRes.ok ? await streamRes.json() : { streams: [] };
  const capData = capRes.ok ? await capRes.json() : { captions: [] };

  return {
    streams: streamData.streams || [],
    captions: capData.captions || [],
  };
}

