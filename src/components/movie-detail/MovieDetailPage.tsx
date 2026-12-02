import { DescriptionBox } from "./DescriptionBox";
import { CommentsSection } from "./CommentsSection";
import { fetchPlayerSandbox } from "@/lib/notices";
import { useParams, useRouter, useLoaderData } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Star, Play, Download, ArrowLeft, Smartphone, Minimize, Volume2, Clock, Layers, ChevronDown } from "lucide-react";
import { Header } from "@/components/Header";
import { MovieCard } from "@/components/MovieCard";
import { fetchMovie, fetchMovies, incrementMovieView, subscribeToMovie } from "@/lib/movies";
import { addToContinueWatching, CONTINUE_WATCHING_DELAY_MS } from "@/lib/continueWatching";
import type { Movie } from "@/lib/movies";
import { db } from "@/lib/firebase";
import { getCommentsServices, isCommentsConfigured } from "@/lib/commentsFirebase";
import { getDirectLinkUrls, runGatedClick, DEFAULT_DIRECT_LINK_PLAYER, DEFAULT_DIRECT_LINK_DOWNLOAD } from "@/lib/adGate";
import { 
  collection, 
  getDocs, 
  doc, 
  setDoc, 
  getDoc,
  query,
  where,
  orderBy,
  getCountFromServer,
  serverTimestamp
} from "firebase/firestore";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

// This page is shared by the legacy /movie/$id route and the single
// dynamic /$id route used by admin share links.

export const movieLoader = async ({ params }: { params: { id: string } }) => {
  try {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200));
    const movie = await Promise.race([fetchMovie(params.id), timeout]);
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

// Pull a playable URL out of whatever the admin pasted: a plain link, or a full
// <iframe ...></iframe> embed code. Returns "" when nothing usable is found.
function extractEmbedSrc(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  const m = /<iframe[^>]*\ssrc=["']([^"']+)["']/i.exec(text);
  const candidate = (m ? m[1] : text).trim();
  return /^(https?:)?\/\/\S+$/i.test(candidate) ? candidate : "";
}

function formatTime(s: number) {
  if (!s || !isFinite(s)) return "0:00";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return h > 0
    ? `${h}:${m.toString().padStart(2, "0")}:${sec.toString().padStart(2, "0")}`
    : `${m}:${sec.toString().padStart(2, "0")}`;
}

function formatRuntime(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function MoviePage() {
  // `strict: false` lets this component work with both the public /$id
  // route and the legacy /movie/$id route.
  const { id } = useParams({ strict: false }) as { id: string };
  const router = useRouter();
  // AUTH-TODO: Replace hardcoded 'guest' with actual Firebase Auth UID.
  const user = { id: "guest" }; 
  const userId = user?.id;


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

  // Floating download button: "Download Now" is shown for 2 seconds when the
  // page opens, then the button shrinks back to just the icon. The label comes
  // back for 2 seconds every 5 minutes.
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
  // The visitor's own Play/Download choice. When it is null the page picks one
  // itself (Play when there is something to play, otherwise Download).
  const [actionOverride, setActionOverride] = useState<"play" | "download" | null>(initialViewState.episodeAction);
  const setEpisodeAction = setActionOverride;
  // When true, the episode buttons are hidden and the comment section is shown.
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

  // Keep the current episode/server view saved so that returning via the
  // browser's Back button after a Direct Link ad redirect (a full page
  // navigation) lands back on the same download/player view instead of
  // resetting to the top of the page.
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(
        viewStateKey,
        JSON.stringify({ episodeAction: actionOverride, serverChoice, selectedEpisode })
      );
    } catch {
      // Ignore storage failures (e.g. private browsing quota) — this is a
      // convenience restore, not required for the ad gate itself to work.
    }
  }, [actionOverride, serverChoice, selectedEpisode, viewStateKey]);

  const playerRef = useRef<HTMLDivElement>(null);

  // The route loader already fetched this movie on the server (for SEO
  // meta tags) — reuse that as the query's initial data instead of
  // fetching it again from Firestore on the client. Removes a full
  // fetch + the loading skeleton flash on every movie page open.
  const loaderData = useLoaderData({ strict: false }) as { movie?: any } | undefined;
  const queryClient = useQueryClient();
  const { data: movie, isLoading } = useQuery({
    queryKey: ["movie", id],
    queryFn: () => fetchMovie(id),
    initialData: loaderData?.movie ?? undefined,
    staleTime: 0,
  });

  // Keep episodes/seasons in sync in real time. Admin deletions therefore
  // disappear from the public page immediately instead of waiting for the
  // old five-minute cache to expire.
  useEffect(() => {
    if (!id) return;
    return subscribeToMovie(id, (liveMovie) => {
      queryClient.setQueryData(["movie", id], liveMovie);
    });
  }, [id, queryClient]);

  const { data: progress } = useQuery({
    queryKey: ["progress", id, user?.id],
    queryFn: async () => {
      if (!user) return null;
      const snap = await getDoc(doc(db, `users/${user.id}/watch_progress`, id));
      return snap.exists() ? snap.data() : null;
    },
    enabled: !!user,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 300_000,
    gcTime: 600_000,
  });

  // Number of top-level comments, shown on the Comments tab.
  const { data: commentCount } = useQuery({
    queryKey: ["comment-count", id],
    enabled: Boolean(id) && isCommentsConfigured,
    queryFn: async () => {
      const services = getCommentsServices();
      if (!services) return 0;
      const snap = await getCountFromServer(collection(services.db, `posts/${id}/comments`));
      return snap.data().count;
    },
    staleTime: 60_000,
    refetchOnWindowFocus: false,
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
  // Hide empty seasons from visitors. A season is visible only when it has at least
  // one episode with a playable or downloadable link.
  const seasons = (((movie as any)?.seasons || []) as any[])
    .filter((season: any) => Array.isArray(season.episodes) && season.episodes.some((episode: any) =>
      Boolean(episode.url || episode.video_url || episode.download_url || episode.download)
    ))
    .slice()
    .sort((a: any, b: any) => (Number(a.season_number) || 0) - (Number(b.season_number) || 0));
  // Series-like types always use seasons/episodes. A plain "Movie" post also
  // gets the Season/Episode buttons as soon as the admin has added at least one
  // season with a link; a Movie without seasons keeps the normal single player.
  const isEpisodeContent =
    ["Series", "Mini Drama", "Web Series", "Anime", "Serial", "TV Show", "18+"].includes(movie?.type) ||
    seasons.length > 0;
  // On a Movie post the "episode" buttons are quality options (480p, 720p, 1080p...),
  // so the wording says "Quality" instead of "Episode".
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

  // Whether there's actually something to play. If an admin hasn't added an
  // episode/server/video link for this post yet, we shouldn't show a Play
  // button that leads nowhere — only Download (if that link exists).
  const hasEpisodeVideo = isEpisodeContent && episodeList.some((ep: any) => !!extractEmbedSrc(ep.url));
  const hasEpisodeDownloadLink = isEpisodeContent && episodeList.some((ep: any) => !!ep.download_url);
  const hasDirectVideo = !isEpisodeContent && (
    Boolean(extractEmbedSrc((movie as any)?.video_url)) ||
    (Array.isArray((movie as any)?.movie_servers) && (movie as any).movie_servers.some((s: any) => !!extractEmbedSrc(s.url)))
  );
  // The Play button should appear whenever there's a direct/episode link.
  const canPlay = hasDirectVideo || hasEpisodeVideo;
  // Same idea for Download: only show the button when a download link
  // actually exists, per episode/movie.
  const canDownload = Boolean((movie as any)?.download_url) || (isEpisodeContent && hasEpisodeDownloadLink);

  // Which list the episode buttons show: Play (default) or Download. With no
  // playable link the page opens straight in Download mode.
  const defaultAction: "play" | "download" | null = canPlay ? "play" : canDownload ? "download" : null;
  const overrideValid = actionOverride === "play" ? canPlay : actionOverride === "download" ? canDownload : false;
  const episodeAction: "play" | "download" | null = overrideValid ? actionOverride : defaultAction;

  // The floating download button:
  //  "toggle" -> episode posts with both Play and Download links: switches the
  //              list between Play and Download.
  //  "direct" -> opens the download link (through the ad step) right away.
  //  null     -> hidden (no download link, or the page is already in Download mode).
  const hasMovieDownload = Boolean((movie as any)?.download_url);
  const fabMode: "toggle" | "direct" | null =
    isEpisodeContent && hasEpisodeDownloadLink ? (canPlay ? "toggle" : null) : hasMovieDownload ? "direct" : null;

  const savedPos = progress?.position_seconds ?? 0;
  const savedDur = progress?.duration_seconds ?? 0;
  const hasResume = savedPos > 5 && (savedDur === 0 || savedPos < savedDur - 15);

  // Reset play state when switching movies. Player pages no longer use the
  // Smart-Link / one-hour unlock flow; the two global popunders are handled by
  // the root route instead.
  useEffect(() => {
    setPlaying(false);
    setEpisodeAction(null);
    setServerChoice(null);
    setSelectedEpisode(0);
    setSelectedSeasonId(null);
    setEpPage(0);
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, [id]);

  useEffect(() => {
    setSelectedEpisode(0);
    setEpPage(0);
    setPlaying(false);
    setServerChoice(null);
  }, [selectedSeasonId]);

  // Count a view once per visitor per post per day (guarded via
  // sessionStorage so refreshes/re-renders in the same tab don't inflate
  // the number). This only runs on the public movie page, never in the
  // admin panel.
  useEffect(() => {
    if (typeof window === "undefined" || !id) return;
    try {
      const storageKey = `viewed:${id}:${new Date().toDateString()}`;
      if (sessionStorage.getItem(storageKey)) return;
      sessionStorage.setItem(storageKey, "1");
      incrementMovieView(id);
    } catch {
      // sessionStorage unavailable (e.g. private mode edge cases) — still
      // count the view, just without the same-session dedupe.
      incrementMovieView(id);
    }
  }, [id]);

  // Continue Watching: if the visitor stays on this post for 2 minutes,
  // save it to their list. Leaving earlier cancels the timer.
  useEffect(() => {
    if (typeof window === "undefined" || !movie?.id) return;
    const timer = window.setTimeout(() => {
      addToContinueWatching(movie as any);
    }, CONTINUE_WATCHING_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [movie?.id]);

  const startPlaying = (episodeIndex = selectedEpisode) => {
    setSelectedEpisode(episodeIndex);
    setPlaying(true);
    setEpisodeAction("play");
  };

  // Switch the episode list between Play and Download. No scrolling, so the
  // visitor stays where the episode buttons are.
  const switchMode = (action: "play" | "download") => {
    setPlaying(false);
    setActionOverride(action);
    setServerChoice(null);
    setSelectedEpisode(0);
    setEpPage(0);
  };

  // Which server option(s) actually have a usable link for the action the
  // visitor picked. Used to hide "Main Server" when that path has no link at
  // all, instead of showing a button that does nothing.
  const canUseMainServer = isEpisodeContent
    ? (episodeAction === "download" ? hasEpisodeDownloadLink : hasEpisodeVideo)
    : (episodeAction === "download" ? Boolean((movie as any)?.download_url) : hasDirectVideo);

  // The episode numbers shown for the current Play/Download selection: only
  // episodes that actually have a link for it, so a missing Player/Download
  // link on one episode hides just that episode's button.
  const displayEpisodeList = episodeAction === "download"
    ? episodeList.filter((ep: any) => !!ep.download_url)
    : episodeList.filter((ep: any) => !!extractEmbedSrc(ep.url));

  const EP_PAGE_SIZE = 25;
  const epPageCount = Math.max(1, Math.ceil(displayEpisodeList.length / EP_PAGE_SIZE));
  const safeEpPage = Math.min(epPage, epPageCount - 1);
  const epPageStart = safeEpPage * EP_PAGE_SIZE;
  const pageEpisodes = displayEpisodeList.slice(epPageStart, epPageStart + EP_PAGE_SIZE);

  // Auto-pick the main server as soon as a Play/Download action is chosen.
  useEffect(() => {
    if (!episodeAction || serverChoice) return;
    if (canUseMainServer) setServerChoice("main");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episodeAction, serverChoice, canUseMainServer]);

  const handleServerChoice = (server: "main") => {
    if (!episodeAction) return;
    setServerChoice(server);
    setSelectedEpisode(0);
    if (server === "main" && !isEpisodeContent) {
      if (episodeAction === "play") {
        runGatedClick(`player-${id}`, directLinks.player, () => startPlaying(0));
      } else if ((movie as any)?.download_url) {
        const downloadUrl = (movie as any).download_url;
        runGatedClick(`download-${id}`, directLinks.download, () =>
          window.open(downloadUrl, "_blank", "noopener,noreferrer")
        );
      }
    }
  };

  // Starts one episode for real (this is where the Direct Link ad gate sits).
  const playEpisodeAt = (originalIndex: number) => {
    const ep = episodeList[originalIndex];
    if (!ep || !extractEmbedSrc(ep.url)) return;
    setSelectedEpisode(originalIndex);
    runGatedClick(`player-${id}-${ep.id || originalIndex}`, directLinks.player, () => startPlaying(originalIndex));
  };

  const handleEpisodeClick = (episodeIndex: number) => {
    const ep = displayEpisodeList[episodeIndex];
    if (!ep || !episodeAction) return;
    const url = episodeAction === "download" ? ep.download_url : extractEmbedSrc(ep.url);
    if (!url) return;

    const originalIndex = episodeList.findIndex((item: any) => item.id === ep.id);
    const buttonKeySuffix = ep.id || `${episodeIndex}`;
    const targetIndex = originalIndex >= 0 ? originalIndex : episodeIndex;

    if (episodeAction === "play") {
      // Tapping the episode that is already playing changes nothing.
      if (playing && targetIndex === selectedEpisode) return;
      // Every episode opens with the same thumbnail + big Play button. The
      // video only starts when that Play button is tapped.
      setSelectedEpisode(targetIndex);
      setPlaying(false);
    } else {
      setSelectedEpisode(targetIndex);
      runGatedClick(`download-${id}-${buttonKeySuffix}`, directLinks.download, () =>
        window.open(url, "_blank", "noopener,noreferrer")
      );
    }
  };

  // Big Play button on the thumbnail.
  const handleBigPlay = () => {
    if (isEpisodeContent && episodeList.length > 0) {
      // Play the selected episode; if it has no play link, the first one that does.
      let idx = selectedEpisode;
      if (!extractEmbedSrc(episodeList[idx]?.url)) {
        idx = episodeList.findIndex((ep: any) => !!extractEmbedSrc(ep.url));
      }
      if (idx >= 0) playEpisodeAt(idx);
      return;
    }
    runGatedClick(`player-${id}`, directLinks.player, () => startPlaying(0));
  };

  // Floating download button.
  const handleFabClick = () => {
    if (fabMode === "toggle") {
      switchMode(episodeAction === "download" ? "play" : "download");
      return;
    }
    if (fabMode === "direct") {
      const downloadUrl = (movie as any).download_url;
      runGatedClick(`download-${id}`, directLinks.download, () =>
        window.open(downloadUrl, "_blank", "noopener,noreferrer")
      );
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#0a0a0a] text-white">
        <Header />
        <div className="w-full aspect-video max-h-[80vh] bg-white/5 flex flex-col items-center justify-center gap-3">
          <div className="relative h-12 w-12" role="status" aria-label="Loading">
            <span className="absolute inset-0 rounded-full border-[3px] border-white/10" />
            <span className="absolute inset-0 rounded-full border-[3px] border-transparent border-t-red-500 border-r-red-400 animate-spin" />
          </div>
          <div className="text-center">
            <p
              style={{ fontFamily: "'Hind Siliguri', 'Noto Sans Bengali', sans-serif" }}
              className="text-[16px] font-bold text-white"
            >
              লোডিং হচ্ছে
            </p>
            <p className="mt-0.5 text-[12px] font-medium tracking-wide text-white/55 animate-pulse">Loading...</p>
          </div>
        </div>
      </div>
    );
  }
  if (!movie) {
    return (
      <div className="min-h-screen bg-[#0a0a0a] text-white">
        <Header />
        <div className="p-10 text-center text-white/70">Movie not found.</div>
      </div>
    );
  }

  const bg = movie.backdrop_url ?? movie.poster_url ?? "";
  const seasonCount = seasons.length;
  const chipBase = "inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-950/50 px-2.5 py-0.5 text-[11px] font-medium text-red-50/90";

  // Play page = red theme, Download page = green theme (episode list + floating button).
  const isDl = episodeAction === "download";
  const episodesHeading = isMovieQuality
    ? (isDl ? "Download Quality" : "Quality")
    : (isDl ? "Download Episodes" : "Episodes");
  const seasonLabel = (season: any, index: number) =>
    isDl
      ? `S${season.season_number ?? index + 1}`
      : season.title || `Season ${season.season_number ?? index + 1}`;
  const seasonBoxClass =
    "inline-flex items-center rounded-lg border border-white/15 bg-[#14141b] px-3 py-1.5 text-[12px] font-bold text-white";
  const pillActive = isDl
    ? "border-transparent bg-gradient-to-r from-emerald-500 to-emerald-400 text-white shadow-[0_6px_16px_-6px_rgba(16,185,129,0.8)]"
    : "border-transparent bg-gradient-to-r from-red-500 to-red-600 text-white shadow-[0_6px_16px_-6px_rgba(239,68,68,0.8)]";
  const pillIdle = isDl
    ? "border-emerald-500/25 bg-emerald-950/50 text-emerald-100 hover:bg-emerald-900/50"
    : "border-red-500/25 bg-red-950/50 text-red-50 hover:bg-red-900/50";
  const epActive = isDl
    ? "border-transparent bg-gradient-to-br from-emerald-500 to-emerald-400 text-white shadow-[0_6px_18px_-6px_rgba(16,185,129,0.85)]"
    : "border-transparent bg-gradient-to-br from-red-500 to-red-600 text-white shadow-[0_6px_18px_-6px_rgba(239,68,68,0.85)]";
  const epIdle = isDl
    ? "border-emerald-500/25 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/50 hover:border-emerald-400/50"
    : "border-red-500/20 bg-red-950/50 text-white hover:bg-red-900/50 hover:border-red-400/40";

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white pb-4">
      <Header />

      {/* TOP: thumbnail with the big Play button, replaced by the player once playing */}
      <div ref={playerRef} className="w-full max-w-5xl mx-auto bg-black">
        {playing ? (
          <div className="w-full overflow-hidden bg-black">
            <Player
              key={`${id}-${selectedSeasonId || "main"}-${selectedEpisode}`}
              movieId={id}
              movieData={movie}
              episodeList={episodeList}
              userId={user?.id}
              startAt={hasResume && selectedEpisode === 0 ? savedPos : 0}
              posterUrl={movie.backdrop_url ?? movie.poster_url ?? undefined}
              initialEpisode={selectedEpisode}
            />
          </div>
        ) : (
          <div className="relative w-full aspect-video overflow-hidden bg-black">
            {bg && <img src={bg} alt={movie.title} className="absolute inset-0 w-full h-full object-cover opacity-60" />}
            <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-black/30" />
            <button
              type="button"
              onClick={() => router.history.back()}
              aria-label="Back"
              className="absolute top-3 left-3 z-10 w-9 h-9 rounded-full bg-black/50 border border-white/15 flex items-center justify-center active:scale-95 transition"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            {canPlay && !isDl && (
              <button
                type="button"
                onClick={handleBigPlay}
                aria-label="Play"
                className="absolute inset-0 flex items-center justify-center"
              >
                <span className="w-16 h-16 rounded-full bg-gradient-to-br from-red-500 to-red-600 text-white flex items-center justify-center shadow-[0_8px_30px_-6px_rgba(239,68,68,0.75)] ring-2 ring-white/25 active:scale-95 transition">
                  <Play className="w-7 h-7 fill-current" />
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      <div className="max-w-5xl mx-auto px-4 sm:px-6">
        {/* Tabs */}
        <div className="flex gap-6 border-b border-white/10">
          <button
            type="button"
            onClick={() => setShowComments(false)}
            className={cn(
              "pt-3 pb-2.5 text-sm font-semibold border-b-2 transition",
              !showComments ? "text-red-400 border-red-500" : "text-white/45 border-transparent hover:text-white/70"
            )}
          >
            Video
          </button>
          <button
            type="button"
            onClick={() => setShowComments(true)}
            className={cn(
              "pt-3 pb-2.5 text-sm font-semibold border-b-2 transition",
              showComments ? "text-red-400 border-red-500" : "text-white/45 border-transparent hover:text-white/70"
            )}
          >
            Comments{commentCount != null && <span className="ml-1.5 text-red-400">{commentCount}</span>}
          </button>
        </div>

        {showComments ? (
          <div className="mt-4">
            <CommentsSection movieId={id} onClose={() => setShowComments(false)} />
          </div>
        ) : (
          <>
            {/* Details card */}
            <section className="mt-3">
              <div className="flex gap-3">
                <div className="w-[84px] sm:w-28 shrink-0 aspect-[2/3] rounded-xl overflow-hidden bg-white/5 ring-1 ring-red-500/30">
                  {movie.poster_url ? (
                    <img src={movie.poster_url} alt={movie.title} className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[10px] text-white/40">No poster</div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h1 className="text-base sm:text-xl font-bold leading-tight break-words">{movie.title}</h1>
                  {(movie.rating != null || movie.year) && (
                    <div className="mt-1.5 flex items-center gap-2 text-[13px]">
                      {movie.rating != null && (
                        <span className="inline-flex items-center gap-1 font-bold text-yellow-400">
                          <Star className="w-3.5 h-3.5 fill-current" /> {movie.rating.toFixed(1)}
                        </span>
                      )}
                      {movie.rating != null && movie.year && <span className="text-white/30">|</span>}
                      {movie.year && <span className="text-white/60">{movie.year}</span>}
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {movie.languages && movie.languages.map((lang: string) => (
                      <span
                        key={lang}
                        className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-950/50 px-2.5 py-0.5 text-[11px] font-medium text-red-50/90"
                      >
                        <Volume2 className="w-3 h-3" /> {lang}
                      </span>
                    ))}
                    {movie.duration_minutes && (
                      <span className={chipBase}><Clock className="w-3 h-3" /> {formatRuntime(movie.duration_minutes)}</span>
                    )}
                    {(movie as any).season ? (
                      <span className={chipBase}><Layers className="w-3 h-3" /> {(movie as any).season}</span>
                    ) : seasonCount > 0 ? (
                      <span className={chipBase}><Layers className="w-3 h-3" /> {seasonCount} Season(s)</span>
                    ) : null}
                  </div>
                </div>
              </div>
              <DescriptionBox inline text={movie.description ?? ""} />
            </section>

            {/* Episodes / Download episodes (no box, full width) */}
            {isEpisodeContent && episodeAction && (
              <section className="mt-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <h2 className="truncate text-[15px] font-bold text-white">{episodesHeading}</h2>
                    {isDl && (
                      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-500/10 px-3 py-1 text-[11px] font-extrabold uppercase tracking-wide text-emerald-300">
                        <Download className="h-3.5 w-3.5" /> Download
                      </span>
                    )}
                  </div>
                  {seasons.length > 1 ? (
                    <div className="relative shrink-0">
                      <select
                        value={selectedSeason?.id ?? ""}
                        onChange={(e) => setSelectedSeasonId(e.target.value)}
                        aria-label="Season"
                        className={cn(seasonBoxClass, "appearance-none pr-7 outline-none")}
                      >
                        {seasons.map((season: any, index: number) => (
                          <option key={season.id || index} value={season.id}>
                            {seasonLabel(season, index)}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/80" />
                    </div>
                  ) : seasons.length === 1 ? (
                    <span className={cn(seasonBoxClass, "shrink-0")}>{seasonLabel(seasons[0], 0)}</span>
                  ) : null}
                </div>

                <div className="mt-3 flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
                  {epPageCount > 1 && Array.from({ length: epPageCount }).map((_, i) => {
                    const from = i * EP_PAGE_SIZE + 1;
                    const to = Math.min((i + 1) * EP_PAGE_SIZE, displayEpisodeList.length);
                    return (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setEpPage(i)}
                        className={cn(
                          "shrink-0 inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full border text-[12px] font-bold transition-all active:scale-95",
                          i === safeEpPage ? pillActive : pillIdle
                        )}
                      >
                        {from}-{to}
                      </button>
                    );
                  })}
                </div>

                {serverChoice && displayEpisodeList.length > 0 && (
                  <div className="mt-2 grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 lg:grid-cols-12 gap-2">
                    {pageEpisodes.map((ep: any, pIdx: number) => {
                      const idx = epPageStart + pIdx;
                      const label = String(ep.episode_number ?? idx + 1);
                      const active = episodeList.findIndex((item: any) => item.id === ep.id) === selectedEpisode;
                      return (
                        <button
                          key={ep.id || idx}
                          type="button"
                          data-anivoflix-episode-button="true"
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => { event.stopPropagation(); handleEpisodeClick(idx); }}
                          className={cn(
                            "h-11 rounded-xl border text-[15px] font-bold transition-all duration-200 active:scale-95",
                            isDl && "flex flex-col items-center justify-center gap-0.5 leading-none",
                            active ? epActive : epIdle
                          )}
                          title={ep.title || `${isMovieQuality ? "Quality" : "Episode"} ${label}`}
                        >
                          {isDl && <Download className="h-3.5 w-3.5" />}
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </div>

      {/* Related posts */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 pb-8">
        {related.length > 0 && (
          <YouMayLike
            movies={related}
            title={relatedType === "Series" ? "Related Series" : relatedType === "Mini Drama" ? "Related Mini Drama" : `Related ${relatedType}`}
          />
        )}
      </div>

      {/* Floating download button */}
      {fabMode && !showComments && (() => {
        const showsPlayIcon = fabMode === "toggle" && episodeAction === "download";
        const expanded = fabLabelOn && !showsPlayIcon;
        return (
          <div className="fixed right-4 bottom-[84px] md:bottom-6 z-30">
            {expanded && (
              <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-2xl bg-emerald-400/40 animate-ping" />
            )}
            <button
              type="button"
              onClick={handleFabClick}
              aria-label={showsPlayIcon ? "Back to Play" : "Download"}
              className={cn(
                "relative h-[52px] rounded-2xl overflow-hidden flex items-center justify-center ring-1 ring-white/25 active:scale-95 transition-[width,transform] duration-500 ease-out",
                showsPlayIcon
                  ? "bg-gradient-to-br from-red-500 to-red-600 text-white shadow-[0_10px_30px_-8px_rgba(239,68,68,0.75)]"
                  : "bg-gradient-to-br from-emerald-500 to-emerald-400 text-[#04130d] shadow-[0_10px_30px_-8px_rgba(16,185,129,0.75)]",
                expanded ? "w-[160px]" : "w-[52px]"
              )}
            >
              {showsPlayIcon ? (
                <Play className="w-6 h-6 fill-current" />
              ) : (
                <>
                  <Download className={cn("w-6 h-6 shrink-0 transition-transform duration-500", expanded && "scale-110")} />
                  <span
                    className={cn(
                      "overflow-hidden whitespace-nowrap text-[14px] font-bold transition-all duration-500 ease-out",
                      expanded ? "ml-2 max-w-[110px] translate-x-0 opacity-100" : "ml-0 max-w-0 translate-x-3 opacity-0"
                    )}
                  >
                    Download Now
                  </span>
                </>
              )}
            </button>
          </div>
        );
      })()}
    </div>
  );
}

function YouMayLike({ movies, title = "Related Posts" }: { movies: Movie[]; title?: string }) {
  // The Popunder does NOT run on post pages at all: not on page open, and
  // not from this Related Posts section either.

  return (
    <section className="mt-8">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
          <span className="w-1 h-6 rounded-full bg-gradient-to-b from-red-500 to-red-600" />
          {title}
        </h3>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-2 sm:gap-3">
        {movies.map((m) => <MovieCard key={m.id} movie={m} />)}
      </div>
    </section>
  );
}

function Player({
  movieId,
  movieData,
  episodeList,
  userId,
  startAt,
  posterUrl,
  initialEpisode = 0,
}: {
  movieId: string;
  movieData: any;
  episodeList: any[];
  userId: string | undefined;
  startAt: number;
  posterUrl?: string;
  initialEpisode?: number;
}) {
  const movie = movieData;
  const episodes = Array.isArray(episodeList) ? episodeList : [];
  const [currentEpisode, setCurrentEpisode] = useState(initialEpisode);

  const ref = useRef<HTMLVideoElement>(null);
  const lastSaved = useRef(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [isFs, setIsFs] = useState(false);
  // Admin switch (Settings > Popup Block): load the embed in a sandboxed iframe
  // so it can't open pop-ups or new tabs. Scripts, storage, forms and
  // fullscreen stay allowed so normal players keep working.
  const { data: sandboxOn = false } = useQuery({
    queryKey: ["site", "player-sandbox"],
    queryFn: fetchPlayerSandbox,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  // Keep the button label in sync, and release the landscape lock whenever
  // fullscreen ends (including via the phone's back button).
  useEffect(() => {
    const onChange = () => {
      const d = document as any;
      const active = Boolean(d.fullscreenElement || d.webkitFullscreenElement);
      setIsFs(active);
      if (!active) {
        try { (screen.orientation as any)?.unlock?.(); } catch { /* not supported */ }
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  // Fullscreen the whole player box and ask the phone to turn sideways.
  // The landscape lock works on Android Chrome; iPhone Safari ignores it
  // (the player still goes fullscreen there).
  const toggleRotateFullscreen = async () => {
    const el = wrapRef.current as any;
    const d = document as any;
    if (!el) return;
    try {
      if (d.fullscreenElement || d.webkitFullscreenElement) {
        try { (screen.orientation as any)?.unlock?.(); } catch { /* not supported */ }
        if (d.exitFullscreen) await d.exitFullscreen();
        else if (d.webkitExitFullscreen) d.webkitExitFullscreen();
        return;
      }
      if (el.requestFullscreen) await el.requestFullscreen();
      else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
      else {
        toast.error("এই ব্রাউজারে ফুলস্ক্রিন সাপোর্ট নেই");
        return;
      }
      try { await (screen.orientation as any)?.lock?.("landscape"); } catch { /* not supported, stays as is */ }
    } catch (e) {
      console.error("Fullscreen failed:", e);
    }
  };
  const [currentServer, setCurrentServer] = useState(0);

  const servers = (movie as any)?.movie_servers || [];
  
  // Use episode URL if it's a series type and we have episodes
  const isSeries = episodes.length > 0 || Boolean(
    movie?.type && ["Series", "Mini Drama", "Web Series", "Anime", "Serial", "TV Show", "18+"].includes(movie.type)
  );
  const episode = episodes[currentEpisode];
  const rawSrc = isSeries
    ? (episode?.url || "")
    : (servers[currentServer] as any)?.url || (movie as any)?.video_url || "";

  // Admins sometimes paste the whole <iframe ...></iframe> embed code
  // (copied straight from the video host) into the URL field instead of
  // just the link. If that happens, pull the real URL out of src="..."
  // so it still plays instead of silently breaking.
  // Anything that is not a real link (empty, plain text, broken code) counts
  // as "no video" and shows "Video Not Found".
  const src = extractEmbedSrc(rawSrc);

  const isYT = /youtube\.com|youtu\.be/.test(src);
  const isVimeo = /vimeo\.com/.test(src);
  // A "direct" file is one the <video> tag can actually decode itself
  // (a raw .mp4/.m3u8/etc. link). Anything else pasted into the admin
  // panel's "Embed link" field is assumed to be a 3rd-party player page
  // (e.g. streamtape/dood/mixdrop/google-drive-preview/etc.) which must
  // be loaded inside an <iframe>, not a <video> tag — a <video src="...">
  // pointed at a non-file page simply fails silently, which is why
  // episodes with those links were not playing.
  const isDirectFile = /\.(mp4|m3u8|webm|ogv|mov|mkv)(\?[^#]*)?(#.*)?$/i.test(src);

  const saveProgress = async (position: number, duration: number) => {
    if (!userId || !position || isNaN(position)) return;
    try {
      await setDoc(doc(db, `users/${userId}/watch_progress`, movieId), {
        position_seconds: position,
        duration_seconds: duration || 0,
        updated_at: serverTimestamp()
      }, { merge: true });
    } catch (e) {
      console.error("Failed to save progress:", e);
    }
  };

  useEffect(() => {
    const v = ref.current;
    if (!v) return;

    const onLoaded = () => {
      if (startAt > 0 && startAt < (v.duration || Infinity) - 5) {
        v.currentTime = startAt;
      }
      v.play().catch(() => {});
    };
    const onTime = () => {
      if (!userId) return;
      const now = v.currentTime;
      if (now - lastSaved.current >= 5) {
        lastSaved.current = now;
        saveProgress(now, v.duration || 0);
      }
    };
    const onPause = () => saveProgress(v.currentTime, v.duration || 0);
    const onEnded = () => saveProgress(v.duration || 0, v.duration || 0);

    v.addEventListener("loadedmetadata", onLoaded);
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("pause", onPause);
    v.addEventListener("ended", onEnded);

    const flushOnHide = () => {
      if (document.visibilityState === "hidden") saveProgress(v.currentTime, v.duration || 0);
    };
    document.addEventListener("visibilitychange", flushOnHide);

    return () => {
      saveProgress(v.currentTime, v.duration || 0);
      v.removeEventListener("loadedmetadata", onLoaded);
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("ended", onEnded);
      document.removeEventListener("visibilitychange", flushOnHide);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, movieId, startAt]);

  const embed = isYT
    ? `${src.replace("watch?v=", "embed/").replace("youtu.be/", "youtube.com/embed/")}?autoplay=1${startAt ? `&start=${Math.floor(startAt)}` : ""}`
    : isVimeo
    ? `${src.replace("vimeo.com/", "player.vimeo.com/video/")}?autoplay=1${startAt ? `#t=${Math.floor(startAt)}s` : ""}`
    : (src && !isDirectFile)
    ? src // generic 3rd-party embed link pasted in the admin panel
    : null;

  return (
    <div ref={wrapRef} className="relative w-full aspect-video bg-black overflow-hidden group">
      {!src ? (
        <div className="absolute inset-0 flex items-center justify-center text-white/50 text-sm px-6 text-center">
          Video Not Found
        </div>
      ) : embed ? (
        <iframe
          key={embed}
          src={embed}
          className="absolute inset-0 w-full h-full"
          allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
          allowFullScreen
          referrerPolicy="no-referrer"
          // Popup Block ON  : sandboxed, ads cannot open anything.
          // Popup Block OFF : no sandbox at all, because some hosts refuse to
          //                   play inside a sandboxed iframe.
          {...(sandboxOn
            ? { sandbox: "allow-scripts allow-same-origin allow-forms allow-presentation allow-pointer-lock allow-orientation-lock" }
            : {})}
        />
      ) : (
        <video
          key={src}
          ref={ref}
          src={src}
          poster={posterUrl}
          controls
          autoPlay
          playsInline
          className="absolute inset-0 w-full h-full object-contain bg-black"
        />
      )}
      


      {/* Fullscreen + rotate button for embedded (iframe) players. Sits in the player's bottom control row, exactly over the host's own fullscreen icon. */}
      {embed && src && (
        <button
          type="button"
          onClick={toggleRotateFullscreen}
          aria-label={isFs ? "ছোট করো" : "ঘোরাও"}
          className="absolute right-[11px] bottom-[6px] z-20 w-8 h-8 rounded-full bg-gradient-to-br from-red-500 to-red-600 text-white flex items-center justify-center border border-white/20 active:scale-90 transition"
        >
          {isFs ? <Minimize className="w-4 h-4" /> : <Smartphone className="w-4 h-4 -rotate-90" />}
        </button>
      )}

      {/* Server Switcher */}
      {servers.length > 1 && !isSeries && (
        <div className="absolute top-4 right-4 flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity z-30">
          {servers.map((s: any, idx: number) => (
            <button
              key={s.id}
              onClick={() => setCurrentServer(idx)}
              className={cn(
                "px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider border backdrop-blur-none transition-all",
                currentServer === idx 
                  ? "bg-gradient-to-r from-red-500 to-red-600 border-transparent text-white shadow-[0_0_15px_rgba(239,68,68,0.5)]" 
                  : "bg-black/40 border-white/10 text-white/70 hover:bg-black/60 hover:text-white"
              )}
            >
              Server {idx + 1}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
