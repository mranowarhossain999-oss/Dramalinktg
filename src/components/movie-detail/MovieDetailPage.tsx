// File: src/components/movie-detail/MovieDetailPage.tsx

import { DescriptionBox } from "./DescriptionBox";
import { fetchPlayerSandbox } from "@/lib/notices";
import { useParams, useRouter, useLoaderData } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Star, Play, Download, ArrowLeft, Smartphone, Minimize, Volume2, Clock, Layers, ChevronDown } from "lucide-react";
import { Header } from "@/components/Header";
import { MovieCard } from "@/components/MovieCard";
import { fetchMovie, fetchMovies, incrementMovieView, subscribeToMovie } from "@/lib/movies";
import { fetchMovieBoxDetail, fetchMovieBoxStreamsAndSubs } from "@/lib/movieboxApi";
import { addToContinueWatching, CONTINUE_WATCHING_DELAY_MS } from "@/lib/continueWatching";
import type { Movie } from "@/lib/movies";
import { db } from "@/lib/firebase";
import { getDirectLinkUrls, runGatedClick, DEFAULT_DIRECT_LINK_PLAYER, DEFAULT_DIRECT_LINK_DOWNLOAD } from "@/lib/adGate";
import { 
  doc, 
  setDoc, 
  getDoc,
  serverTimestamp
} from "firebase/firestore";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export const movieLoader = async ({ params }: { params: { id: string } }) => {
  try {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500));
    const fetcher = params.id.startsWith("mb_")
      ? fetchMovieBoxDetail(params.id)
      : fetchMovie(params.id);
    const movie = await Promise.race([fetcher, timeout]);
    return { movie };
  } catch {
    return { movie: null };
  }
};

export const movieHead = ({ params, loaderData }: { params: { id: string }; loaderData?: { movie: any } }) => {
    const url = `https://anivoflix.com/${encodeURIComponent(params.id)}`;
    const movie = loaderData?.movie;
    if (!movie) {
      return {
        meta: [
          { title: "Watch — AnivoFlix" },
          { name: "description", content: "Watch movies and series on AnivoFlix with resume playback across every device." },
          { property: "og:title", content: "Watch — AnivoFlix" },
          { property: "og:description", content: "Watch movies and series on AnivoFlix with resume playback across every device." },
          { property: "og:url", content: url },
        ],
        links: [{ rel: "canonical", href: url }],
      };
    }
    const rawDesc = (movie.description ?? "").trim();
    const desc = rawDesc.length >= 50
      ? rawDesc.slice(0, 160)
      : `Watch ${movie.title}${movie.year ? ` (${movie.year})` : ""} on AnivoFlix — a ${movie.genre} title with resume playback across every device. ${rawDesc}`.trim().slice(0, 160);
    const title = `${movie.title}${movie.year ? ` (${movie.year})` : ""} — AnivoFlix`;
    const image = movie.backdrop_url ?? movie.poster_url ?? undefined;
    return {
      meta: [
        { title },
        { name: "description", content: desc },
        { property: "og:title", content: title },
        { property: "og:description", content: desc },
        { property: "og:type", content: "video.movie" },
        { property: "og:url", content: url },
        ...(image ? [{ property: "og:image", content: image }, { name: "twitter:image", content: image }] : []),
      ],
      links: [{ rel: "canonical", href: url }],
      scripts: [
        {
          type: "application/ld+json",
          children: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "Movie",
            name: movie.title,
            description: rawDesc || undefined,
            image: image || undefined,
            genre: movie.genre,
            datePublished: movie.year ? String(movie.year) : undefined,
            aggregateRating: movie.rating
              ? { "@type": "AggregateRating", ratingValue: movie.rating, bestRating: 10, ratingCount: 1 }
              : undefined,
            url,
          }),
        },
      ],
    };
  };

export const MovieDetailErrorComponent = ({ error }: { error: Error }) => (
  <div className="min-h-screen bg-[#0a0a0a] text-white p-10 text-center">Error: {error.message}</div>
);

export const MovieDetailNotFoundComponent = () => (
  <div className="min-h-screen bg-[#0a0a0a] text-white p-10 text-center">Movie not found</div>
);

function extractEmbedSrc(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  if (text.startsWith("moviebox://")) return text;
  const m = /<iframe[^>]*\ssrc=["']([^"']+)["']/i.exec(text);
  const candidate = (m ? m[1] : text).trim();
  return /^(https?:)?\/\/\S+$/i.test(candidate) ? candidate : "";
}

function formatRuntime(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

async function openResolvedDownload(rawUrl: string) {
  if (!rawUrl.startsWith("moviebox://")) {
    window.open(rawUrl, "_blank", "noopener,noreferrer");
    return;
  }
  const toastId = toast.loading("ডাউনলোড লিংক তৈরি হচ্ছে...");
  try {
    const urlObj = new URL(rawUrl.replace("moviebox://", "https://dummy/"));
    const subjectId = urlObj.hostname;
    const se = Number(urlObj.searchParams.get("se") || 0);
    const ep = Number(urlObj.searchParams.get("ep") || 0);
    const { streams } = await fetchMovieBoxStreamsAndSubs(subjectId, se, ep);
    toast.dismiss(toastId);
    const bestStream = streams.find((s) => s.format !== "DASH") || streams[0];
    if (bestStream?.url) {
      window.open(bestStream.url, "_blank", "noopener,noreferrer");
    } else {
      toast.error("কোনো ডাউনলোড লিংক পাওয়া যায়নি");
    }
  } catch {
    toast.dismiss(toastId);
    toast.error("ডাউনলোড লিংক আনতে সমস্যা হয়েছে");
  }
}

export function MoviePage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const router = useRouter();
  const user = { id: "guest" }; 
  const isMovieBoxPost = id.startsWith("mb_");

  const viewStateKey = `anivoflix_viewstate_${id}`;
  const readViewState = (): { episodeAction: "play" | "download" | null; serverChoice: "main" | null; selectedEpisode: number } => {
    if (typeof window === "undefined") return { episodeAction: null, serverChoice: null, selectedEpisode: 0 };
    try {
      const raw = window.sessionStorage.getItem(viewStateKey);
      if (!raw) return { episodeAction: null, serverChoice: null, selectedEpisode: 0 };
      const parsed = JSON.parse(raw);
      return {
        episodeAction: parsed.episodeAction === "play" || parsed.episodeAction === "download" ? parsed.episodeAction : null,
        serverChoice: parsed.serverChoice === "main" ? "main" : null,
        selectedEpisode: typeof parsed.selectedEpisode === "number" ? parsed.selectedEpisode : 0,
      };
    } catch {
      return { episodeAction: null, serverChoice: null, selectedEpisode: 0 };
    }
  };
  const initialViewState = readViewState();

  const [playing, setPlaying] = useState(false);
  const [fabLabelOn, setFabLabelOn] = useState(true);
  useEffect(() => {
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const flash = () => {
      setFabLabelOn(true);
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => setFabLabelOn(false), 2000);
    };
    flash();
    const interval = setInterval(flash, 5 * 60 * 1000);
    return () => {
      clearInterval(interval);
      if (hideTimer) clearTimeout(hideTimer);
    };
  }, []);

  const [actionOverride, setActionOverride] = useState<"play" | "download" | null>(initialViewState.episodeAction);
  const setEpisodeAction = setActionOverride;
  const [showComments, setShowComments] = useState(false);
  useEffect(() => { setShowComments(false); }, [actionOverride]);
  const [serverChoice, setServerChoice] = useState<"main" | null>(initialViewState.serverChoice);
  const [directLinks, setDirectLinks] = useState<{ player: string | null; download: string | null }>({
    player: DEFAULT_DIRECT_LINK_PLAYER,
    download: DEFAULT_DIRECT_LINK_DOWNLOAD,
  });

  useEffect(() => {
    let cancelled = false;
    getDirectLinkUrls().then((urls) => {
      if (!cancelled) setDirectLinks(urls);
    });
    return () => { cancelled = true; };
  }, []);
  const [selectedEpisode, setSelectedEpisode] = useState(initialViewState.selectedEpisode);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(
        viewStateKey,
        JSON.stringify({ episodeAction: actionOverride, serverChoice, selectedEpisode })
      );
    } catch {}
  }, [actionOverride, serverChoice, selectedEpisode, viewStateKey]);

  const playerRef = useRef<HTMLDivElement>(null);
  const loaderData = useLoaderData({ strict: false }) as { movie?: any } | undefined;
  const queryClient = useQueryClient();

  const { data: movie, isLoading } = useQuery({
    queryKey: ["movie", id],
    queryFn: () => (isMovieBoxPost ? fetchMovieBoxDetail(id) : fetchMovie(id)),
    initialData: loaderData?.movie ?? undefined,
    staleTime: isMovieBoxPost ? 300_000 : 0,
  });

  useEffect(() => {
    if (!id || isMovieBoxPost) return;
    return subscribeToMovie(id, (liveMovie) => {
      queryClient.setQueryData(["movie", id], liveMovie);
    });
  }, [id, isMovieBoxPost, queryClient]);

  const { data: progress } = useQuery({
    queryKey: ["progress", id, user?.id],
    queryFn: async () => {
      if (!user) return null;
      const snap = await getDoc(doc(db, `users/${user.id}/watch_progress`, id));
      return snap.exists() ? snap.data() : null;
    },
    enabled: !!user && !isMovieBoxPost,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 300_000,
    gcTime: 600_000,
  });

  const relatedType = movie?.type || "Movie";

  const { data: related = [] } = useQuery({
    queryKey: ["related", relatedType],
    enabled: !!movie?.type,
    queryFn: async () => {
      const items = await fetchMovies({
        type: relatedType as any,
        onlyPublished: true,
        limitCount: 12,
      });
      return items.filter((item: any) => item.id !== id).slice(0, 12);
    },
    staleTime: 600_000,
    gcTime: 1_200_000,
    refetchOnWindowFocus: false,
  });

  const seasons = (((movie as any)?.seasons || []) as any[])
    .filter((season: any) => Array.isArray(season.episodes) && season.episodes.some((episode: any) =>
      Boolean(episode.url || episode.video_url || episode.download_url || episode.download)
    ))
    .slice()
    .sort((a: any, b: any) => (Number(a.season_number) || 0) - (Number(b.season_number) || 0));

  const isEpisodeContent =
    ["Series", "Mini Drama", "Web Series", "Anime", "Serial", "TV Show", "18+"].includes(movie?.type) ||
    seasons.length > 0;
  const isMovieQuality = movie?.type === "Movie";
  const [selectedSeasonId, setSelectedSeasonId] = useState<string | null>(null);
  const [epPage, setEpPage] = useState(0);

  useEffect(() => {
    if (!isEpisodeContent) { setSelectedSeasonId(null); return; }
    const first = seasons[0];
    if (first && (!selectedSeasonId || !seasons.some((s: any) => s.id === selectedSeasonId))) {
      setSelectedSeasonId(first.id);
    }
  }, [isEpisodeContent, seasons, selectedSeasonId]);

  const selectedSeason = seasons.find((s: any) => s.id === selectedSeasonId) || seasons[0];
  const episodeStartNumber = (value: unknown, fallback: number) => {
    const match = String(value ?? "").match(/\d+/);
    return match ? Number(match[0]) || fallback : fallback;
  };
  const episodeList = ((selectedSeason?.episodes || []) as any[])
    .slice()
    .sort((a: any, b: any) => episodeStartNumber(a.episode_number, 0) - episodeStartNumber(b.episode_number, 0));

  const hasEpisodeVideo = isEpisodeContent && episodeList.some((ep: any) => !!extractEmbedSrc(ep.url));
  const hasEpisodeDownloadLink = isEpisodeContent && episodeList.some((ep: any) => !!ep.download_url);
  const hasDirectVideo = !isEpisodeContent && (
    Boolean(extractEmbedSrc((movie as any)?.video_url)) ||
    (Array.isArray((movie as any)?.movie_servers) && (movie as any).movie_servers.some((s: any) => !!extractEmbedSrc(s.url)))
  );
  const canPlay = hasDirectVideo || hasEpisodeVideo;
  const canDownload = Boolean((movie as any)?.download_url) || (isEpisodeContent && hasEpisodeDownloadLink);

  const defaultAction: "play" | "download" | null = canPlay ? "play" : canDownload ? "download" : null;
  const overrideValid = actionOverride === "play" ? canPlay : actionOverride === "download" ? canDownload : false;
  const episodeAction: "play" | "download" | null = overrideValid ? actionOverride : defaultAction;

  const hasMovieDownload = Boolean((movie as any)?.download_url);
  const fabMode: "toggle" | "direct" | null =
    isEpisode
